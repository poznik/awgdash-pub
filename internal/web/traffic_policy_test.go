package web

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/poznik/awgdash-pub/internal/store"
	"github.com/poznik/awgdash-pub/internal/traffic"
)

func TestTrafficPolicyGuardPreviewAndVersion(t *testing.T) {
	e := newEnv(t)
	path := "/settings/traffic"
	if res, _ := e.get(t, path); res.StatusCode != http.StatusSeeOther {
		t.Fatalf("anonymous=%d", res.StatusCode)
	}
	csrf := e.login(t)
	res, body := e.get(t, path)
	if res.StatusCode != http.StatusOK || !strings.Contains(body, "Наблюдение") {
		t.Fatalf("status=%d %.300s", res.StatusCode, body)
	}
	cfg, err := e.store.TrafficConfig(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	form := url.Values{"mode": {"observe"}, "csrf": {"wrong"}, "intent": {"preview"}, "version": {fmt.Sprint(cfg.Version)}}
	for k, v := range trafficPolicyStrings(cfg.Global) {
		form.Set(k, string(v))
	}
	if res, _ = e.post(t, path, form); res.StatusCode != http.StatusForbidden {
		t.Fatalf("CSRF=%d", res.StatusCode)
	}
	form.Set("csrf", csrf)
	if res, body = e.post(t, path, form); res.StatusCode != http.StatusOK || !strings.Contains(body, "Перед сохранением") {
		t.Fatalf("preview=%d %.300s", res.StatusCode, body)
	}
	before, _ := e.store.TrafficConfig(context.Background())
	if before.Mode != "off" {
		t.Fatalf("preview wrote: %+v", before)
	}
	form.Set("intent", "save")
	if res, body = e.post(t, path, form); res.StatusCode != http.StatusSeeOther {
		t.Fatalf("save=%d %.300s", res.StatusCode, body)
	}
	if res, _ = e.post(t, path, form); res.StatusCode != http.StatusConflict {
		t.Fatalf("stale=%d", res.StatusCode)
	}
}
func TestTrafficPortalSelectsOnlyOwnDevices(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	cfg, err := e.store.TrafficConfig(ctx)
	if err != nil {
		t.Fatal(err)
	}
	mode := "observe"
	if err = e.store.UpdateTrafficRules(ctx, cfg.Version, store.TrafficRuleChange{Mode: &mode}, "test"); err != nil {
		t.Fatal(err)
	}
	d := traffic.Decision{Action: traffic.Action{Pause: true}, Reasons: []string{traffic.ReasonStale}}
	rows := []store.TrafficObservation{{Scope: "device", ID: 1, UserID: 10, At: time.Now(), Decision: d}, {Scope: "device", ID: 2, UserID: 20, At: time.Now(), Decision: d}, {Scope: "budget", ID: 10, UserID: 10, At: time.Now(), Decision: d}}
	if err = e.store.SaveTrafficObservations(ctx, cfg.Version+1, rows); err != nil {
		t.Fatal(err)
	}
	got := e.web.portalTraffic(ctx, 10)
	if len(got) != 1 || got[1].Action == "" || got[1].Reason != "" || got[1].Subject != "" {
		t.Fatalf("portal data: %+v", got)
	}
}
