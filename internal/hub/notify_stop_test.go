package hub

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/poznik/awgdash-pub/internal/store"
	"github.com/poznik/awgdash-pub/internal/telegram"
)

func TestStopOnlyAcknowledgesOwnMessage(t *testing.T) {
	for _, offline := range []bool{true, false} {
		t.Run(fmt.Sprintf("offline=%v", offline), func(t *testing.T) {
			h, _, _ := testHub(t)
			ctx := context.Background()
			var sent atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				sent.Add(1)
				if offline {
					fmt.Fprint(w, `{"ok":false,"error_code":503}`)
					return
				}
				fmt.Fprint(w, `{"ok":true,"result":true}`)
			}))
			defer srv.Close()
			c := telegram.NewClient("test")
			c.API, c.HTTP = srv.URL, srv.Client()
			h.Bot = telegram.New(c, h.Store, h.Log, h, time.UTC, []int64{42})
			if err := h.Store.AddEvent(ctx, store.Event{Kind: "traffic_spike", Message: "предыдущее", TS: time.Now().Add(-time.Hour)}); err != nil {
				t.Fatal(err)
			}
			h.NotifyStopped(h.Log)
			q, err := h.Store.PendingEvents(ctx, 10)
			want := 1
			if offline {
				want = 2
			}
			if err != nil || len(q) != want || q[0].Kind != "traffic_spike" || sent.Load() != 1 {
				t.Fatalf("очередь после остановки %+v, ошибка %v", q, err)
			}
		})
	}
}
