package telegram

import (
	"context"
	"errors"
	"fmt"
	"math/rand/v2"
	"sync"
	"time"
)

// Run допускает один запуск на экземпляр. Хаб вызывает его в своей горутине.
func (b *Bot) Run(ctx context.Context) {
	b.start.Do(func() {
		if !b.connect(ctx, "api", func(c context.Context) error {
			_, err := b.Client.GetMe(c)
			return err
		}) {
			return
		}
		b.Log.Info("telegram: бот на связи", "админов", len(b.Admins))
		b.restoreOffset(ctx)
		go b.pollLoop(ctx)
		if err := b.Store.ReconcileDelivery(ctx, b.recipients(), b.now()); err != nil && ctx.Err() == nil {
			b.Log.Warn("telegram: ошибка сверки очереди")
		}
		b.flushOnce(ctx)
		go b.notifyLoop(ctx)
	})
}

func (b *Bot) connect(ctx context.Context, stage string, fn func(context.Context) error) bool {
	for n := 0; ctx.Err() == nil; n++ {
		c, cancel := context.WithTimeout(ctx, 10*time.Second)
		err := fn(c)
		cancel()
		if ctx.Err() != nil {
			return false
		}
		if err == nil {
			if stage == "api" {
				b.success(stage)
			}
			return true
		}
		if !sleepContext(ctx, b.retry(stage, err, n)) {
			return false
		}
	}
	return false
}

func sleepContext(ctx context.Context, d time.Duration) bool {
	select {
	case <-ctx.Done():
		return false
	case <-time.After(d):
		return true
	}
}

func errorCode(err error) (int, time.Duration) {
	var e *Error
	if errors.As(err, &e) {
		return e.Code, e.RetryAfter
	}
	return 0, 0
}

func retryDelay(err error, n int) time.Duration {
	code, after := errorCode(err)
	delay := min(time.Minute, (time.Second<<min(n, 6))+rand.N(250*time.Millisecond))
	switch code {
	case 401, 404:
		delay = 5 * time.Minute
	case 409:
		delay = time.Minute
	case 429:
		if after <= 0 {
			delay = time.Minute
		}
	}
	return max(delay, after)
}

type botStatus struct {
	mu              sync.Mutex
	api, poll, send stageStatus
}

type stageStatus struct {
	OK, Next time.Time
	Problem  string
}

func (s *botStatus) stage(name string) *stageStatus {
	switch name {
	case "api":
		return &s.api
	case "poll":
		return &s.poll
	default:
		return &s.send
	}
}

func (b *Bot) success(stage string) {
	b.status.mu.Lock()
	defer b.status.mu.Unlock()
	*b.status.stage(stage) = stageStatus{OK: b.now()}
}

func (b *Bot) retry(stage string, err error, n int) time.Duration {
	delay := retryDelay(err, n)
	code, _ := errorCode(err)
	problem := "нет ответа API"
	switch code {
	case 401, 404:
		problem = "проверьте токен"
	case 409:
		problem = "конфликт опроса команд"
	case 429:
		problem = "Telegram ограничил частоту запросов"
	case 0:
	default:
		problem = fmt.Sprintf("ошибка Telegram %d", code)
	}
	b.problem(stage, problem, b.now().Add(delay))
	return delay
}

func (b *Bot) problem(stage, problem string, next time.Time) {
	b.status.mu.Lock()
	s := b.status.stage(stage)
	s.Problem, s.Next = problem, next
	b.status.mu.Unlock()
	b.Log.Warn("telegram", "этап", stage, "причина", problem, "следующая попытка", next)
}

// Health доступен только администратору. Не отдаём тексты ответов, адреса и номера чатов.
type Health struct {
	Ready                    bool
	Label, Problem           string
	LastPoll, LastSend, Next time.Time
}

func (b *Bot) Health() Health {
	b.status.mu.Lock()
	defer b.status.mu.Unlock()
	s := &b.status
	h := Health{Label: "подключение", LastPoll: s.poll.OK, LastSend: s.send.OK}
	for _, x := range []stageStatus{s.api, s.send, s.poll} {
		if x.Problem != "" {
			h.Label, h.Problem, h.Next = "есть ошибки", x.Problem, x.Next
			return h
		}
	}
	if len(b.Admins) == 0 {
		h.Label = "нет получателей"
		return h
	}
	if !s.api.OK.IsZero() {
		h.Ready = true
		h.Label = "бот на связи"
	}
	return h
}
