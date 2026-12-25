package web

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/poznik/awgdash-pub/internal/store"
	"github.com/poznik/awgdash-pub/internal/telegram"
)

func TestSettingsBotIsNotOnlineJustBecauseConfigured(t *testing.T) {
	e := newEnv(t)
	e.login(t)
	e.hub.Cfg.TelegramToken = "synthetic"
	e.hub.Bot = telegram.New(nil, e.store, e.hub.Log, e.hub, time.UTC, []int64{42})
	if err := e.store.AddEvent(context.Background(), store.Event{Kind: "traffic_spike", Message: "test"}); err != nil {
		t.Fatal(err)
	}
	resp, body := e.get(t, "/settings")
	if resp.StatusCode != http.StatusOK || !strings.Contains(body, "подключение") || strings.Contains(body, "бот на связи") || !strings.Contains(body, "старейшее ждёт") || strings.Contains(body, "synthetic") {
		t.Fatal("состояние Telegram в настройках не соответствует фактическому")
	}
}
