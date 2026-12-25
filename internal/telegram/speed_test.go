package telegram

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/poznik/awgdash-pub/internal/store"
	"github.com/poznik/awgdash-pub/internal/traffic"
)

func TestSpeedNotifications(t *testing.T) {
	f := newFakeAPI(t)
	b, s := newTestBot(t, f, stubReporter{})
	ctx := t.Context()
	start := time.Date(2026, 12, 25, 3, 47, 0, 0, time.UTC)
	now := start
	b.now = func() time.Time { return now }
	b.TZ = time.FixedZone("UTC+4", 4*3600)
	target := store.SpeedTarget{ID: 5, Owner: 2, Group: "short", Down: 10, Up: 2, Until: start.Unix() + 75,
		Notice: store.SpeedNotice{UserName: "Тест & тест", DeviceName: "Ноутбук <1>", Cause: traffic.SpeedCause{
			Minutes: 60, Bytes: 15016456679, Until: start.Add(time.Hour).Unix()}}}
	record := func(at time.Time, ok bool, rules ...store.SpeedTarget) {
		t.Helper()
		if err := s.RecordSpeed(ctx, 1, store.SpeedSnapshot{At: at.UnixNano(), Rules: rules}, ok); err != nil {
			t.Fatal(err)
		}
	}
	flush := func(at time.Time, n int, parts ...string) {
		t.Helper()
		now = at
		if err := b.Flush(ctx); err != nil {
			t.Fatal(err)
		}
		got := f.texts()
		if len(got) != n {
			t.Fatalf("expected %d, got %q", n, got)
		}
		if n == 0 {
			return
		}
		text := got[n-1]
		for _, p := range parts {
			if !strings.Contains(text, p) {
				t.Fatalf("no %q in %q", p, text)
			}
		}
		t.Log(text)
	}
	record(start, true, target)
	target.Notice.Cause.Bytes += 1000
	record(start.Add(15*time.Second), true, target)
	flush(start.Add(59*time.Second), 0)
	flush(start.Add(time.Minute), 1, "🐢 <b>Ограничение скорости</b>", "Тест &amp; тест · Ноутбук &lt;1&gt;", "Расход — 15,02 ГБ за час", "↓ 10 / ↑ 2 Мбит/с", "До 08:47 UTC+4")
	// Смена ступени и повтор установки до истечения часового антифлуда.
	short := target
	target.Down, target.Up, target.Group = 5, 1, "long"
	target.Notice.Cause = traffic.SpeedCause{Bytes: 40101673196, Minutes: 1440, Exit: 35000000000}
	record(start.Add(2*time.Minute), true, target)
	flush(start.Add(3*time.Minute), 2, "Ограничение скорости изменено", "40,10 ГБ за 24 часа", "↓ 5 / ↑ 1", "ниже 35 ГБ")
	if strings.Contains(f.texts()[1], "восстановлена") || strings.Contains(f.texts()[1], "До 08:47") {
		t.Fatal("ложное снятие")
	}
	record(start.Add(time.Hour), true)
	flush(start.Add(61*time.Minute), 3, "🟢 <b>Ограничение снято</b>", "Продолжительность — 1 час", "Скорость восстановлена", "Ноутбук &lt;1&gt;")
	short.Notice.Cause.Until = start.Add(122 * time.Minute).Unix()
	record(start.Add(62*time.Minute), true, short)
	record(start.Add(62*time.Minute+15*time.Second), true)
	flush(start.Add(64*time.Minute), 4, "До 09:49 UTC+4", "Продолжительность — 15 с", "Скорость восстановлена")
	if text := f.texts()[3]; strings.Index(text, "🐢") < 0 || strings.Index(text, "🐢") > strings.Index(text, "🟢") {
		t.Fatal(text)
	}
	record(start.Add(65*time.Minute), false, short)
	flush(start.Add(66*time.Minute), 5, "Нет подтверждения ограничений скорости")
	if text := f.texts()[4]; strings.Contains(text, "🐢") || strings.Contains(text, "🟢") {
		t.Fatal(text)
	}
}

func TestSpeedQuietAndDisabled(t *testing.T) {
	f := newFakeAPI(t)
	b, s := newTestBot(t, f, stubReporter{})
	ctx := t.Context()
	now := time.Date(2026, 12, 24, 23, 59, 0, 0, time.UTC)
	b.now = func() time.Time { return now }
	cfg := store.DefaultNotify()
	cfg.QuietEnabled = true
	cfg.Off = []string{"speed_removed"}
	if err := s.SetNotify(ctx, cfg); err != nil {
		t.Fatal(err)
	}
	notice := store.SpeedNotice{UserName: "Аня", DeviceName: "Тест", Cause: traffic.SpeedCause{Bytes: 5100000000, Minutes: 15, Budget: true, Until: now.Add(30 * time.Minute).Unix()}}
	rules := []store.SpeedTarget{{Owner: 1, ID: 2, Group: "short", Down: 10, Up: 2, Notice: notice}}
	for i := 0; i < 2; i++ {
		if err := s.RecordSpeed(ctx, 1, store.SpeedSnapshot{At: now.Add(-time.Duration(2-i) * time.Minute).UnixNano(), Rules: rules}, true); err != nil {
			t.Fatal(err)
		}
		rules = nil
	}
	if err := b.Flush(ctx); err != nil || len(f.sent) != 0 {
		t.Fatal(err, f.sent)
	}
	now = now.Add(9 * time.Hour)
	if err := b.Flush(ctx); err != nil {
		t.Fatal(err)
	}
	if got := f.texts(); len(got) != 1 || !strings.Contains(got[0], "Общий расход пользователя — 5,10 ГБ за 15 минут") || !strings.Contains(got[0], "До 25.12 00:29") || strings.Contains(got[0], "восстановлена") {
		t.Fatal(got)
	}
}

func TestSpeedMessageLength(t *testing.T) {
	b := Bot{TZ: time.UTC}
	p, _ := json.Marshal(speedPayload{Down: 10, Up: 2, Notice: store.SpeedNotice{UserName: strings.Repeat("&", 200), DeviceName: strings.Repeat("&", 200), Cause: traffic.SpeedCause{Bytes: 30000000000, Minutes: 120, Until: 123456789}}})
	e := store.Event{Kind: "speed_set", Payload: p}
	text := b.format([]store.Event{e, e, e})
	if len(text) > MaxMessage || !strings.Contains(text, "30 ГБ за 2 часа") {
		t.Fatal(len(text), text)
	}
}
