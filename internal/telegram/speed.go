package telegram

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/poznik/awgdash-pub/internal/humanize"
	"github.com/poznik/awgdash-pub/internal/store"
)

func speedEvent(kind string) bool { return kind == "speed_set" || kind == "speed_removed" }

type speedPayload struct {
	Notice store.SpeedNotice `json:"notice"`
	Down   int               `json:"down"`
	Up     int               `json:"up"`
}

func speedDetails(e store.Event) speedPayload {
	var p speedPayload
	if err := json.Unmarshal(e.Payload, &p); err != nil {
		return speedPayload{}
	}
	return p
}

func speedDuration(seconds int64) string {
	if seconds < 60 {
		return fmt.Sprintf("%d с", seconds)
	}
	minutes := (seconds + 30) / 60
	hours, mins := minutes/60, minutes%60
	if hours == 0 {
		return fmt.Sprintf("%d мин", mins)
	}
	if mins != 0 {
		return fmt.Sprintf("%d ч %d мин", hours, mins)
	}
	word := "часов"
	if hours%100 < 11 || hours%100 > 14 {
		switch hours % 10 {
		case 1:
			word = "час"
		case 2, 3, 4:
			word = "часа"
		}
	}
	return fmt.Sprintf("%d %s", hours, word)
}

func speedVolume(n uint64) string {
	return strings.ReplaceAll(strings.Replace(humanize.Bytes(n), ".", ",", 1), ",00 ", " ")
}

func speedName(name, kind string, id int64) string {
	name = strings.Join(strings.Fields(name), " ")
	if name == "" {
		return fmt.Sprintf("%s №%d", kind, id)
	}
	return Esc(trim(name, 88))
}

func (b *Bot) speedText(e store.Event) string {
	p := speedDetails(e)
	n := p.Notice
	who := speedName(n.UserName, "Пользователь", e.UserID) + " · " + speedName(n.DeviceName, "Устройство", e.DeviceID)
	at := e.TS.In(b.TZ)
	stamp := "<i>" + at.Format("02.01 15:04") + "</i>"
	var lines []string
	if e.Kind == "speed_removed" {
		lines = []string{"🟢 <b>Ограничение снято</b>", who}
		if n.Started > 0 && n.Started <= e.TS.Unix() {
			lines = append(lines, "Продолжительность — "+speedDuration(e.TS.Unix()-n.Started))
		}
		lines = append(lines, "Скорость восстановлена")
	} else {
		title := "🐢 <b>Ограничение скорости</b>"
		if n.Changed {
			title = "🐢 <b>Ограничение скорости изменено</b>"
		}
		lines = []string{title, who}
		cause := n.Cause
		window := map[int]string{15: "за 15 минут", 60: "за час", 120: "за 2 часа", 1440: "за 24 часа"}[cause.Minutes]
		if cause.Bytes > 0 && window != "" {
			label := "Расход"
			if cause.Budget {
				label = "Общий расход пользователя"
			}
			lines = append(lines, label+" — "+speedVolume(cause.Bytes)+" "+window)
		}
		if p.Down > 0 && p.Up > 0 {
			lines = append(lines, fmt.Sprintf("Скорость — ↓ %d / ↑ %d Мбит/с", p.Down, p.Up))
		} else if e.Message != "" {
			lines = append(lines, Esc(trim(e.Message, 120)))
		}
		if cause.Exit != 0 {
			lines = append(lines, "До снижения расхода за 24 часа ниже "+speedVolume(cause.Exit))
		} else if cause.Until > 0 {
			end := time.Unix(cause.Until, 0).In(b.TZ)
			layout := "15:04"
			if end.Format(time.DateOnly) != at.Format(time.DateOnly) {
				layout = "02.01 15:04"
			}
			lines = append(lines, "До "+end.Format(layout+" MST"))
		}
	}
	return strings.Join(append(lines, stamp), "\n")
}
