package telegram

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/poznik/awgdash-pub/internal/store"
)

func recipient(id int64) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(strconv.FormatInt(id, 10))))
}

func (b *Bot) recipients() []string {
	var out []string
	seen := map[int64]bool{}
	for _, id := range b.Admins {
		if !seen[id] {
			out = append(out, recipient(id))
			seen[id] = true
		}
	}
	return out
}

func (b *Bot) flushOnce(ctx context.Context) {
	if err := b.Flush(ctx); err != nil && ctx.Err() == nil {
		b.Log.Warn("telegram: остались неотправленные сообщения")
	}
}

// Flush не считает отсутствие ответа подтверждением. Состояние одного чата не
// ограничивает отправку остальным. Отложенные записи проверяются следующим тиком.
func (b *Bot) Flush(ctx context.Context) error {
	return b.dispatchEvents(ctx, 0)
}

// SendStopped пытается отправить только что записанное событие вне окна дайджеста.
// Если время на остановку истекло, следующий запуск увидит его в обычной очереди.
func (b *Bot) SendStopped(ctx context.Context, id int64) error {
	if id <= 0 {
		return errors.New("нет номера события остановки")
	}
	return b.dispatchEvents(ctx, id)
}

func (b *Bot) dispatchEvents(ctx context.Context, onlyID int64) error {
	b.dispatch.Lock()
	defer b.dispatch.Unlock()
	cfg, err := b.Store.Notify(ctx)
	if err != nil {
		return err
	}
	now := b.now()
	quiet := cfg.Enabled && cfg.Quiet(now.In(b.TZ))
	if quiet && onlyID != 0 {
		return nil // прощание дождётся окончания тихих часов в общей очереди
	}
	recipients := b.recipients()
	var firstErr error
	var sent time.Time
	for _, id := range b.Admins {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		target := recipient(id)
		due, err := b.Store.DeliveryDue(ctx, target, now, now.Add(-DigestWindow), quiet, onlyID)
		if err != nil {
			return err
		}
		if len(due) == 0 {
			continue
		}
		groups := map[string][]store.Event{}
		var order []string
		var off, repeated []int64
		speedCount := 0
		for _, e := range due {
			key := target + stateKey(e)
			switch {
			case !cfg.Enabled || cfg.IsOff(e.Kind) || journalOnly[e.Kind] ||
				(e.Kind == "speed_removed" && speedDetails(e).Notice.Replaced):
				off = append(off, e.ID)
				continue
			case onlyID == 0 && !speedEvent(e.Kind) && now.Sub(b.lastSent[key]) < RepeatWindow:
				repeated = append(repeated, e.ID)
				continue
			}
			group := e.Kind
			// Свежая авария уходит отдельно даже при большом накопленном хвосте.
			if speedEvent(e.Kind) {
				// Сохраняем хронологию установки и снятия в одной очереди.
				// Три полных блока с экранированными именами помещаются в сообщение.
				group = fmt.Sprintf("speed/%d", speedCount/3)
				speedCount++
			} else if now.Sub(e.TS) >= 10*time.Minute {
				group = ""
			} else if e.Severity == "crit" {
				group = "crit/" + e.Kind
			}
			if _, exists := groups[group]; !exists {
				order = append(order, group)
			}
			groups[group] = append(groups[group], e)
		}
		for reason, list := range map[string][]int64{"disabled": off, "repeat": repeated} {
			if err := b.Store.RecordDelivery(ctx, list, recipients, store.Delivery{Recipient: target, Outcome: reason, At: now}); err != nil {
				return err
			}
		}
		for _, key := range order {
			group := groups[key]
			text := b.format(group)
			if key == "" {
				text = b.summary(group)
			}
			c, cancel := context.WithTimeout(ctx, 15*time.Second)
			sendErr := b.Client.SendMessage(c, id, text)
			cancel()
			d := store.Delivery{Recipient: target, At: b.now(), Outcome: "sent"}
			if sendErr != nil {
				if ctx.Err() != nil {
					return ctx.Err()
				}
				d.Code, _ = errorCode(sendErr)
				switch d.Code {
				case 400, 403, 410:
					d.Outcome = "rejected"
					b.problem("send", fmt.Sprintf("сообщение отклонено, код %d", d.Code), time.Time{})
				default:
					d.Outcome = "retry"
					delay := max(notifyEvery, retryDelay(sendErr, 0))
					d.Next = d.At.Add(delay)
					problem := "нет ответа при отправке"
					if d.Code != 0 {
						problem = fmt.Sprintf("ошибка отправки, код %d", d.Code)
					}
					b.problem("send", problem, d.Next)
				}
				if firstErr == nil {
					firstErr = sendErr
				}
			}
			// Между успешным ответом API и записью результата мог прийти SIGTERM.
			save, cancelSave := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
			err = b.Store.RecordDelivery(save, ids(group), recipients, d)
			cancelSave()
			if err != nil {
				return err
			}
			if d.Outcome == "retry" {
				break
			}
			if d.Outcome == "sent" {
				sent = d.At
				for _, e := range group {
					b.lastSent[target+stateKey(e)] = d.At
				}
			}
		}
	}
	if !sent.IsZero() {
		b.status.mu.Lock()
		if firstErr == nil {
			b.status.send = stageStatus{}
		}
		b.status.send.OK = sent
		b.status.mu.Unlock()
	}
	return firstErr
}

// summary оставляет полный список в журнале панели. Сводка ограничена по размеру,
// в том числе когда один и тот же профиль превышал порог сотни раз.
func (b *Bot) summary(events []store.Event) string {
	sort.SliceStable(events, func(i, j int) bool { return events[i].TS.Before(events[j].TS) })
	counts := make(map[string]int)
	var kinds []string
	for _, e := range events {
		if counts[e.Kind] == 0 {
			kinds = append(kinds, e.Kind)
		}
		counts[e.Kind]++
	}
	var sb strings.Builder
	fmt.Fprintf(&sb, "<b>События за время ожидания — %d</b>\n", len(events))
	fmt.Fprintf(&sb, "<i>%s – %s</i>\n", events[0].TS.In(b.TZ).Format("02.01 15:04"), events[len(events)-1].TS.In(b.TZ).Format("02.01 15:04"))
	for i, k := range kinds {
		if i >= 10 {
			fmt.Fprintf(&sb, "Ещё видов событий — %d\n", len(kinds)-i)
			break
		}
		fmt.Fprintf(&sb, "• %s — %d\n", Esc(trim(kindTitle(k), 80)), counts[k])
	}
	for i := len(events) - 1; i >= 0 && i >= len(events)-maxDigestLines; i-- {
		fmt.Fprintf(&sb, "%s %s\n", icon(events[i].Severity), Esc(trim(events[i].Message, 240)))
	}
	sb.WriteString("Все события доступны в журнале панели.")
	return sb.String()
}
