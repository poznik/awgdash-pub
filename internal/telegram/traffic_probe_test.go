package telegram

// Регрессионные проверки учёта трафика и оповещений.

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/poznik/awgdash-pub/internal/store"
)

// Единственная ошибка на первом getMe. Дальше локальный API исправен.
func TestTrafficProbeTelegram(t *testing.T) {
	bot, st := newTestBot(t, newFakeAPI(t), stubReporter{})
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if err := st.AddEvent(ctx, store.Event{Kind: "traffic_spike", Severity: "warn", TS: time.Now().Add(-time.Hour), Message: "synthetic"}); err != nil {
		t.Fatal(err)
	}
	var tries, sends, polls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "getMe"):
			if tries.Add(1) == 1 {
				w.WriteHeader(503)
				w.Write([]byte(`{"ok":false,"error_code":503,"description":"offline"}`))
				return
			}
			w.Write([]byte(`{"ok":true,"result":{"id":1,"username":"test"}}`))
		case strings.HasSuffix(r.URL.Path, "getUpdates"):
			polls.Add(1)
			select {
			case <-ctx.Done():
				return
			case <-time.After(100 * time.Millisecond):
			}
			w.Write([]byte(`{"ok":true,"result":[]}`))
		default:
			if strings.HasSuffix(r.URL.Path, "sendMessage") {
				sends.Add(1)
			}
			w.Write([]byte(`{"ok":true,"result":true}`))
		}
	}))
	defer srv.Close()
	defer cancel()
	bot.Client.API = srv.URL
	bot.Client.HTTP = srv.Client()
	bot.Run(ctx)
	bot.Run(ctx) // повторный вызов не должен завести второго опрашивающего
	q, err := st.PendingEvents(ctx, 10)
	if err != nil {
		t.Fatal(err)
	}
	if tries.Load() != 2 || sends.Load() != 1 || len(q) != 0 {
		t.Fatalf("getMe %d, sendMessage %d, в очереди %d", tries.Load(), sends.Load(), len(q))
	}
	for polls.Load() == 0 && ctx.Err() == nil {
		time.Sleep(5 * time.Millisecond)
	}
	if polls.Load() == 0 {
		t.Fatal("приём команд не восстановился")
	}
}
