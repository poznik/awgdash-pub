package web

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/poznik/awgdash-pub/internal/hub"
	"github.com/poznik/awgdash-pub/internal/store"
)

func trafficFixture(t *testing.T, now time.Time, query string, hours []store.DeviceHour, alive map[int64]bool) trafficView {
	t.Helper()
	args, err := url.ParseQuery(query)
	if err != nil {
		t.Fatal(err)
	}
	q, err := trafficPeriod(args, now)
	if err != nil {
		t.Fatal(err)
	}
	devices := []store.Device{{ID: 2, Name: "Телефон"}, {ID: 1, Name: "Роутер"}}
	return buildTraffic(q, now, devices, hours, alive)
}

func TestTrafficTotalsAndGroups(t *testing.T) {
	loc := time.FixedZone("UTC+4", 4*3600)
	now := time.Date(2026, 1, 2, 9, 15, 0, 0, loc)
	jan := time.Date(2026, 1, 1, 0, 0, 0, 0, loc).Unix()
	hours := []store.DeviceHour{
		{TS: jan - 3600, DeviceID: 1, Tx: 10, Rx: 40},
		{TS: jan, DeviceID: 1, Tx: 20, Rx: 30},
		{TS: jan, DeviceID: 2, Tx: 60, Rx: 5},
		{TS: jan, DeviceID: 9, Tx: 99999}, // за пределами карточки
		{TS: jan - 9*86400, DeviceID: 2, Tx: 99999},
		{TS: jan + 4*86400, DeviceID: 2, Tx: 99999},
	}
	alive := map[int64]bool{jan + 86400: true}
	week := trafficFixture(t, now, "", hours, alive)
	if week.Start != "2025-12-27" || week.End != "2026-01-02" || week.Query.Group != "day" || week.Query.Dir != "total" || week.Plot.Count != 7 || week.Volume != 165 || week.Total != (trafficAmount{90, 75}) {
		t.Fatalf("неделя: %v, %v", week.Query, week.Total)
	}
	var tips []trafficTip
	if err := json.Unmarshal([]byte(week.Plot.Tips), &tips); err != nil {
		t.Fatal(err)
	}
	if len(tips) != 7 || !tips[0].Gap || tips[6].Gap || tips[5].Label != "01.01.2026" || tips[5].Down != 80 || tips[5].Up != 35 || len(tips[5].Parts) != 2 {
		t.Fatalf("разрез по дням: %+v", tips)
	}
	for _, b := range tips {
		var down, up uint64
		for _, a := range b.Parts {
			down += a[1]
			up += a[2]
		}
		if down != b.Down || up != b.Up {
			t.Fatalf("сумма сегментов: %+v", b)
		}
	}
	if week.Devices[0].ID != 1 || week.Devices[0].Path == "" || week.Devices[1].Path == "" || math.Abs(week.Devices[0].Share+week.Devices[1].Share-100) > 0.00001 {
		t.Fatal("доли устройств")
	}
	for _, tc := range []struct {
		args   string
		count  int
		volume uint64
	}{
		{"group=month", 2, 165}, {"group=hour", 154, 165}, {"dir=up", 7, 75}, {"dir=down", 7, 90},
		{"device=2", 7, 65}, {"device=2&dir=down", 7, 60}, {"device=9", 7, 165},
		{"range=custom&from=2026-01-01&to=2026-01-01&group=hour", 24, 115},
		{"range=day", 25, 0},
	} {
		v := trafficFixture(t, now, tc.args, hours, alive)
		if v.Plot.Count != tc.count || v.Volume != tc.volume {
			t.Errorf("%s: %d столбцов, %d байт", tc.args, v.Plot.Count, v.Volume)
		}
		for i, d := range v.Devices {
			accent := d.Selected || v.Selected == "" && i == 0
			if (d.Color == "#d97757") != accent || !accent && d.Color != "#d6d3cc" {
				t.Errorf("акцент должен выделять лидера или выбранное устройство при %s", tc.args)
			}
			if v.Selected != "" && !d.Selected && (d.Path != "" || d.Share != 0) {
				t.Errorf("лишний сегмент при %s", tc.args)
			}
		}
	}
}

func TestTrafficLongRangeAndDates(t *testing.T) {
	now := time.Date(2026, 5, 31, 20, 1, 0, 0, time.UTC)
	for _, bad := range []string{"from=x", "from=2026-05-02&to=2026-05-01", "from=2026-05-01&to=2026-06-01", "from=2024-01-01&to=2026-05-31"} {
		args, _ := url.ParseQuery("range=custom&" + bad)
		if _, err := trafficPeriod(args, now); err == nil {
			t.Error(bad)
		}
	}
	annual := trafficFixture(t, now, "range=year", nil, nil)
	if annual.Start != "2025-06-01" || annual.Plot.Count != 12 || annual.Plot.Empty == "" {
		t.Fatal(annual.Query)
	}
	hours := []store.DeviceHour{{TS: now.AddDate(0, 0, -10).Truncate(time.Hour).Unix(), DeviceID: 2, Rx: 11}, {TS: now.Truncate(time.Hour).Unix(), DeviceID: 1, Tx: 44}}
	recent := trafficFixture(t, now, "range=month&group=hour", hours, nil)
	if recent.Plot.Count != 168 || recent.Volume != 55 || recent.Previous == "" || recent.Next != "" {
		t.Fatal(recent.Query)
	}
	prev, err := url.Parse(recent.Previous)
	if err != nil {
		t.Fatal(err)
	}
	old := trafficFixture(t, now, prev.RawQuery, hours, nil)
	if old.Plot.Count != 168 || old.Volume != 55 || old.Next == "" || old.Devices[0].Path != "" || old.Devices[1].Path == "" {
		t.Fatal("страницы потеряли час или изменились общие итоги")
	}
}

func TestUserTrafficAccess(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	id, _, err := e.store.CreateUser(ctx, store.User{Name: "Анна", DefaultInterfaceID: e.iface.ID})
	if err != nil {
		t.Fatal(err)
	}
	dev, err := e.hub.CreateDevice(ctx, hub.NewDevice{UserID: id, InterfaceID: e.iface.ID, Name: "Ноутбук"})
	if err != nil {
		t.Fatal(err)
	}
	ts := time.Now().Truncate(time.Hour).Add(-3 * time.Hour).Unix()
	if _, err := e.store.ApplySample(ctx, e.iface.ID, time.Unix(ts, 0), []store.PeerSample{{PublicKey: dev.PublicKey, AllowedIPs: dev.Address + "/32"}}, store.OnlineWindow); err != nil {
		t.Fatal(err)
	}
	if _, err := e.store.DB().Exec("INSERT INTO traffic_1h (peer_id,bucket,rx,tx) SELECT id,?,3000000,7000000 FROM peers WHERE device_id=?", ts, dev.ID); err != nil {
		t.Fatal(err)
	}
	path := "/users/" + itoa(id)
	fragment := func(p string) (*http.Response, string) {
		t.Helper()
		r, err := http.NewRequest(http.MethodGet, e.srv.URL+p, nil)
		if err != nil {
			t.Fatal(err)
		}
		r.Header.Set("X-User-Traffic", "1")
		return e.do(t, r)
	}
	if r, body := fragment(path); r.StatusCode != http.StatusSeeOther || strings.Contains(body, "traffic__bars") {
		t.Fatal("график доступен без входа")
	}
	if r, body := e.get(t, path); r.StatusCode == http.StatusOK || strings.Contains(body, "traffic__bars") {
		t.Fatal("карточка доступна без входа")
	}
	e.login(t)
	if r, body := fragment(path + "?group=hour"); r.StatusCode != http.StatusOK || !strings.Contains(body, "traffic__bars") || strings.Contains(body, "portal-link") || strings.Contains(body, "csrf") || !strings.Contains(body, `aria-current="true">Час`) {
		t.Fatal("запрос графика должен вернуть только почасовой график без данных форм")
	}
	if r, _ := fragment("/users/99999"); r.StatusCode != http.StatusNotFound {
		t.Fatal("нет 404 для неизвестного пользователя")
	}
	if r, body := e.withHost(t, "portal.example.com", path); r.StatusCode != http.StatusNotFound || strings.Contains(body, "traffic__bars") {
		t.Fatalf("карточка на портале: %d", r.StatusCode)
	}
	_, page := e.get(t, path+"?tab=traffic")
	for _, want := range []string{"7.0 МБ ↓ · 3.0 МБ ↑", "↓ 7.0 МБ", "↑ 3.0 МБ", "traffic__bars", `aria-current="true">7 дней`} {
		if !strings.Contains(page, want) {
			t.Errorf("не найдено %q", want)
		}
	}
	_, bad := e.get(t, path+"?range=custom&from=foo&to=bar")
	if !strings.Contains(bad, "Выберите даты") || !strings.Contains(bad, "traffic__bars") {
		t.Fatal("нет подсказки и недели при неверных датах")
	}
}

func TestTrafficRemainderAndSelection(t *testing.T) {
	now := time.Date(2026, 12, 17, 14, 15, 0, 0, time.UTC)
	q, err := trafficPeriod(url.Values{"group": {"hour"}}, now)
	if err != nil {
		t.Fatal(err)
	}
	var devices []store.Device
	var hours []store.DeviceHour
	for id := int64(1); id <= 16; id++ {
		devices = append(devices, store.Device{ID: id, Name: itoa(id)})
		hours = append(hours, store.DeviceHour{DeviceID: id, TS: now.Truncate(time.Hour).Unix(), Tx: uint64(id), Rx: 1})
	}
	v := buildTraffic(q, now, devices, hours, nil)
	var tips []trafficTip
	if err := json.Unmarshal([]byte(v.Plot.Tips), &tips); err != nil {
		t.Fatal(err)
	}
	b := tips[len(tips)-1]
	if len(v.Devices) != 16 || v.Plot.Others == "" || v.Devices[0].ID != 16 || len(b.Parts) != 2 || b.Parts[0] != [3]uint64{0, 16, 1} || b.Parts[1] != [3]uint64{16, 120, 15} || b.Down != 136 || b.Up != 16 {
		t.Fatal("остаток не совпал с итогом по 16 устройствам")
	}
	q.Device = 1
	v = buildTraffic(q, now, devices, hours, nil)
	if v.Volume != 2 || v.Plot.Others != "" || v.Devices[15].Path == "" || !v.Devices[15].Selected {
		t.Fatal("выбор устройства из свёрнутых строк потерян")
	}
}
