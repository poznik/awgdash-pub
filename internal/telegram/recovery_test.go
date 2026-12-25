package telegram

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/poznik/awgdash-pub/internal/store"
)

func TestPartialDeliveryAndRetryAfterSurviveRestart(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "bot.db")
	now := time.Now().Truncate(time.Second)
	var mu sync.Mutex
	sends := map[int64]int{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Chat int64 `json:"chat_id"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
			return
		}
		mu.Lock()
		defer mu.Unlock()
		sends[req.Chat]++
		switch {
		case req.Chat == 11 && sends[req.Chat] == 1:
			fmt.Fprint(w, `{"ok":false,"error_code":429,"parameters":{"retry_after":90}}`)
		case req.Chat == 33:
			fmt.Fprint(w, `{"ok":false,"error_code":403}`)
		default:
			fmt.Fprint(w, `{"ok":true,"result":true}`)
		}
	}))
	defer srv.Close()
	open := func() *Bot {
		st, err := store.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		c := NewClient("synthetic")
		c.HTTP, c.API = srv.Client(), srv.URL
		b := New(c, st, slog.New(slog.DiscardHandler), stubReporter{}, time.UTC, []int64{11, 22, 33})
		b.now = func() time.Time { return now }
		return b
	}
	b := open()
	if err := b.Store.AddEvent(ctx, store.Event{Kind: "node_down", Severity: "crit", TS: now, Message: "тест"}); err != nil {
		t.Fatal(err)
	}
	if err := b.Flush(ctx); err == nil {
		t.Fatal("недоступность одного из адресатов не замечена")
	}
	if q, err := b.Store.PendingEvents(ctx, 10); err != nil || len(q) != 1 {
		t.Fatal("частичная доставка закрыла очередь")
	}
	if err := b.Store.Close(); err != nil {
		t.Fatal(err)
	}
	b = open()
	defer b.Store.Close()
	now = now.Add(89 * time.Second)
	if err := b.Store.AddEvent(ctx, store.Event{Kind: "guard", Severity: "crit", TS: now, Message: "новое"}); err != nil {
		t.Fatal(err)
	}
	if due, err := b.Store.DeliveryDue(ctx, recipient(11), now, now, false, 0); err != nil || len(due) != 0 {
		t.Fatalf("новая отправка обходит retry_after: %v %v", due, err)
	}
	if due, err := b.Store.DeliveryDue(ctx, recipient(22), now, now, false, 0); err != nil || len(due) != 1 || due[0].Kind != "guard" {
		t.Fatalf("другому получателю повторно поставлено подтверждённое событие: %v %v", due, err)
	}
	now = now.Add(time.Second)
	if err := b.Flush(ctx); err != nil {
		if code, _ := errorCode(err); code != 403 {
			t.Fatal(err)
		}
	}
	if q, err := b.Store.PendingEvents(ctx, 10); err != nil || len(q) != 0 {
		t.Fatal("нет подтверждения после повтора")
	}
	mu.Lock()
	defer mu.Unlock()
	if sends[11] != 3 || sends[22] != 2 || sends[33] != 2 {
		t.Fatalf("неверные повторы %v", sends)
	}
}

func TestOfflineSummaryAndQuietQueue(t *testing.T) {
	f := newFakeAPI(t)
	b, s := newTestBot(t, f, stubReporter{})
	ctx := context.Background()
	now := time.Date(2026, 12, 17, 1, 0, 0, 0, time.UTC)
	b.now = func() time.Time { return now }
	cfg := store.DefaultNotify()
	cfg.QuietEnabled = true
	if err := s.SetNotify(ctx, cfg); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 407; i++ {
		kind := "other"
		if i < 84 {
			kind = "traffic_spike"
		}
		if err := s.AddEvent(ctx, store.Event{TS: now.Add(-time.Hour), Kind: kind, Message: "старое событие"}); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.AddEvent(ctx, store.Event{TS: now, Kind: "node_down", Severity: "crit", Message: "Срочно"}); err != nil {
		t.Fatal(err)
	}
	if err := b.Flush(ctx); err != nil {
		t.Fatal(err)
	}
	if v := f.texts(); len(v) != 1 || !strings.Contains(v[0], "Срочно") {
		t.Fatalf("срочное за очередью %v", v)
	}
	now = now.Add(8 * time.Hour)
	f.fail = 503
	if err := b.Flush(ctx); err == nil {
		t.Fatal("нет ошибки при 503")
	}
	if n, _, err := s.PendingSummary(ctx); err != nil || n != 407 {
		t.Fatalf("очередь после 503 %d: %v", n, err)
	}
	f.fail = 0
	now = now.Add(time.Minute)
	b = New(b.Client, s, b.Log, b.Report, time.UTC, b.Admins)
	b.now = func() time.Time { return now }
	if err := b.Flush(ctx); err != nil {
		t.Fatal(err)
	}
	if n, _, err := s.PendingSummary(ctx); err != nil || n != 0 {
		t.Fatalf("остаток очереди %d: %v", n, err)
	}
	if v := f.texts(); len(v) != 3 || !strings.Contains(v[2], "407") || !strings.Contains(v[2], "всплеск трафика — 84") {
		t.Fatalf("нет общей сводки %v", v)
	}
}

func TestFailedStartupCancellationAndPollConflict(t *testing.T) {
	for _, code := range []int{401, 409} {
		t.Run(itoa(code), func(t *testing.T) {
			b, st := newTestBot(t, newFakeAPI(t), stubReporter{})
			ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
			var sends atomic.Int32
			var attempts atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case strings.HasSuffix(r.URL.Path, "getMe"):
					attempts.Add(1)
					if code == 401 {
						fmt.Fprint(w, `{"ok":false,"error_code":401}`)
						return
					}
				case strings.HasSuffix(r.URL.Path, "getUpdates"):
					fmt.Fprint(w, `{"ok":false,"error_code":409}`)
					return
				case strings.HasSuffix(r.URL.Path, "sendMessage"):
					sends.Add(1)
				}
				fmt.Fprint(w, `{"ok":true,"result":{}}`)
			}))
			defer srv.Close()
			defer cancel()
			b.Client.API, b.Client.HTTP = srv.URL, srv.Client()
			if err := st.AddEvent(ctx, store.Event{Kind: "traffic_spike", Severity: "crit", Message: "test"}); err != nil {
				t.Fatal(err)
			}
			done := make(chan struct{})
			go func() { defer close(done); b.Run(ctx) }()
			for ctx.Err() == nil && (b.Health().Problem == "" || code == 409 && sends.Load() == 0) {
				time.Sleep(time.Millisecond)
			}
			if ctx.Err() != nil || attempts.Load() != 1 || code == 401 && sends.Load() != 0 || code == 409 && sends.Load() != 1 {
				t.Fatalf("состояние %v, отправки %d", b.Health(), sends.Load())
			}
			cancel()
			select {
			case <-done:
			case <-time.After(time.Second):
				t.Fatal("ожидание не прервано")
			}
		})
	}
}
