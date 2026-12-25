package web

import (
	"context"
	"fmt"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/poznik/awgdash-pub/internal/store"
	"github.com/poznik/awgdash-pub/internal/traffic"
)

func TestReviewPostedForms(t *testing.T) {
	e := newEnv(t)
	e.login(t)
	u, _ := e.portalUser(t, "Sample", true, 1)
	ds, err := e.store.DevicesByUser(context.Background(), u.ID)
	if err != nil || len(ds) != 1 {
		t.Fatal(err)
	}
	for _, path := range []string{"/settings/traffic", fmt.Sprintf("/users/%d/traffic-policy", u.ID), fmt.Sprintf("/users/%d/traffic-budget", u.ID), fmt.Sprintf("/devices/%d/traffic-policy", ds[0].ID)} {
		resp, body := e.get(t, path)
		if resp.StatusCode != 200 {
			t.Fatal(resp.StatusCode)
		}
		intents := []string{"preview", "reset"}
		if path == "/settings/traffic" {
			intents = []string{"preview", "import-warning"}
		}
		if strings.HasPrefix(path, "/devices/") {
			intents = append(intents, "exemption")
		}
		for _, intent := range intents {
			key := "name=\"intent\" value=\"" + intent + "\""
			found := false
			for _, form := range regexp.MustCompile("(?si)<form\\b[^>]*>.*?</form>").FindAllString(body, -1) {
				if strings.Contains(form, key) && strings.Contains(form, "method=\"post\"") && strings.Contains(form, "name=\"csrf\"") && strings.Contains(form, "name=\"version\"") {
					found = true
				}
			}
			if !found {
				t.Errorf("%s: %s вне формы POST", path, intent)
			}
		}
	}
}

func TestReviewOffPortal(t *testing.T) {
	e := newEnv(t)
	_, tok := e.portalUser(t, "Sample", true, 2)
	res, page := e.portalGet(t, "/u/"+tok)
	if res.StatusCode != 200 {
		t.Fatal(res.StatusCode)
	}
	if n := strings.Count(page, "Наблюдение (без воздействия)"); n != 0 {
		t.Errorf("режим выключен, пустых уведомлений у двух устройств — %d, есть пустая строка с точками — %v", n, strings.Contains(page, "Наблюдение (без воздействия): . ."))
	}
}

func TestReviewGlobalPageSize(t *testing.T) {
	e := newEnv(t)
	e.login(t)
	ctx := context.Background()
	on := "observe"
	if err := e.store.UpdateTrafficRules(ctx, 1, store.TrafficRuleChange{Mode: &on}, "test"); err != nil {
		t.Fatal(err)
	}
	for _, n := range []int64{78, 600} {
		var items []store.TrafficObservation
		for i := int64(1); i <= n; i++ {
			items = append(items, store.TrafficObservation{Scope: "device", ID: i, UserID: (i-1)/3 + 1, At: time.Now(), Eligible: true, Transition: true})
		}
		items[0].Decision.Crossings = []string{traffic.ReasonWarn}
		if err := e.store.SaveTrafficObservations(ctx, 2, items); err != nil {
			t.Fatal(err)
		}
		res, html := e.get(t, "/settings/traffic")
		if res.StatusCode != 200 {
			t.Fatal(res.StatusCode)
		}
		t.Logf("%d устройств с одним переходом, HTML занимает %d байт", n, len(html))
		if len(html) > 60*1024 {
			t.Errorf("размер HTML превышает 60 КиБ")
		}
		if !strings.Contains(html, "?current=2#current") || !strings.Contains(html, "?journal=2#journal") {
			t.Fatal("нет переходов ко второй странице")
		}
	}
	// Ищем событие за пределами первых 100 строк.
	res, html := e.get(t, "/settings/traffic?current=2&device=1&owner=1&reason=вСпЛеСк")
	if res.StatusCode != 200 || !strings.Contains(html, "Устройство №16 ·") || strings.Count(html, "Всплеск расхода") != 2 || strings.Contains(html, "Устройство №2 ·") {
		t.Fatal("потерян фильтр, переход или страница")
	}
	res, html = e.get(t, "/settings/traffic?reason=несовпадение")
	if res.StatusCode != 200 || !strings.Contains(html, "Нет переходов с такими условиями.") {
		t.Fatal("пустой фильтр вернул все события")
	}
}

func TestReviewPreviewOneProfile(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	sid, err := e.store.UpsertLocalServer(ctx, "edge", "Test")
	check(err)
	iface, err := e.store.UpsertInterface(ctx, sid, "awg-edge", store.InterfaceFacts{IsAWG: true})
	check(err)
	check(e.store.SetInterfaceMode(ctx, iface, "own"))
	on := "observe"
	check(e.store.UpdateTrafficRules(ctx, 1, store.TrafficRuleChange{Mode: &on}, "test"))
	var batch []store.PeerSample
	var first int64
	for i := 0; i < 10; i++ {
		owner, _, err := e.store.CreateUser(ctx, store.User{Name: fmt.Sprintf("Sample %d", i)})
		check(err)
		addr := fmt.Sprintf("10.0.0.%d", i+2)
		key := fmt.Sprintf("sample%d", i)
		id, err := e.store.CreateDevice(ctx, store.Device{UserID: owner, InterfaceID: iface, Name: "Sample", PublicKey: key, Address: addr})
		check(err)
		if i == 0 {
			first = id
		}
		batch = append(batch, store.PeerSample{PublicKey: key, AllowedIPs: addr + "/32", InConf: true})
	}
	now := time.Now().UTC().Truncate(time.Second)
	for i := 0; i < 2; i++ {
		_, err := e.store.ApplySnapshot(ctx, iface, store.Snapshot{At: now.Add(time.Duration(i-1) * 15 * time.Second), Source: "local", MaxGap: 45 * time.Second}, batch, time.Minute)
		check(err)
		batch[0].Rx = 100
	}
	cfg, err := e.store.TrafficConfig(ctx)
	check(err)
	ch := store.TrafficRuleChange{Scope: "device", ID: first, Overrides: &traffic.Overrides{}}
	preview := func() string { return strings.Join(e.web.trafficReplayPreview(ctx, cfg, ch), " ") }
	if before := preview(); !strings.Contains(before, "Предложенные правила") {
		t.Fatal(before)
	}
	// Девять остальных устройств передавали по одному байту каждые 15 секунд.
	_, err = e.store.DB().Exec(`
 WITH RECURSIVE times(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM times WHERE i<5600)
 INSERT INTO traffic_observed_points(at_ns,peer_id,device_id,user_id,budget,bytes,generation)
 SELECT ?-i*15000000000,p.id,d.id,d.user_id,1,1,0
 FROM peers p JOIN devices d ON d.id=p.device_id CROSS JOIN times WHERE d.id<>?
 `, now.UnixNano(), first)
	check(err)
	if after := preview(); !strings.Contains(after, "Предложенные правила") {
		t.Error(after)
	}
}
