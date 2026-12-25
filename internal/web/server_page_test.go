package web

import (
	"strings"
	"testing"
	"time"

	"github.com/poznik/awgdash-pub/internal/hub"
	"github.com/poznik/awgdash-pub/internal/store"
)

// Итоги на странице сервера идут глазами клиента за каждый период (FR-6.6): ↓ — то, что
// устройства скачали, то есть отправленное сервером. Свои строки страницы показывали так только
// сутки, а неделю, месяц и всё время — наоборот: за сутки «скачано 5 ГБ», за неделю «922 МБ».
func TestServerTotalsAreShownFromClientSide(t *testing.T) {
	e := newEnv(t)
	ctx := t.Context()
	now := time.Now()
	uid, _, err := e.store.CreateUser(ctx, store.User{Name: "Марина", MaxDevices: 5, DefaultInterfaceID: e.iface.ID})
	if err != nil {
		t.Fatal(err)
	}
	dev, err := e.hub.CreateDevice(ctx, hub.NewDevice{UserID: uid, InterfaceID: e.iface.ID, Name: "Телефон"})
	if err != nil {
		t.Fatal(err)
	}
	res, err := e.store.DB().ExecContext(ctx, `INSERT INTO peers (interface_id, public_key, allowed_ips, in_conf, device_id, first_seen_at, last_seen_at)
		VALUES (?, ?, ?, 1, ?, ?, ?)`, e.iface.ID, dev.PublicKey, dev.Address, dev.ID, now.Add(-time.Hour).Unix(), now.Unix())
	if err != nil {
		t.Fatal(err)
	}
	peerID, _ := res.LastInsertId()
	// В каждом источнике своя пара чисел, и везде сервер отправил больше, чем принял:
	// человек скачивает в несколько раз больше, чем отдаёт.
	if _, err := e.store.DB().ExecContext(ctx, `INSERT INTO traffic_raw (ts, peer_id, rx, tx) VALUES (?, ?, ?, ?)`,
		now.Add(-time.Minute).Unix(), peerID, 1_000_000, 9_000_000); err != nil {
		t.Fatal(err)
	}
	if _, err := e.store.DB().ExecContext(ctx, `INSERT INTO traffic_1h (bucket, peer_id, rx, tx) VALUES (?, ?, ?, ?)`,
		now.Add(-2*time.Hour).Truncate(time.Hour).Unix(), peerID, 2_000_000, 20_000_000); err != nil {
		t.Fatal(err)
	}
	if _, err := e.store.DB().ExecContext(ctx, `INSERT INTO peer_state (peer_id, rx_total, tx_total, sampled_at) VALUES (?, ?, ?, ?)`,
		peerID, 3_000_000, 30_000_000, now.Unix()); err != nil {
		t.Fatal(err)
	}
	e.login(t)

	_, page := e.get(t, "/servers/de")
	// «За сутки» есть и в карточке интерфейса выше, поэтому строки ищутся в блоке итогов.
	i := strings.Index(page, "Трафик через сервер")
	if i < 0 {
		t.Fatal("на странице сервера нет блока «Трафик через сервер»")
	}
	body := page[i:]
	for _, c := range []struct{ period, down, up string }{
		{"За сутки", fmtBytes(9_000_000), fmtBytes(1_000_000)},
		{"За неделю", fmtBytes(20_000_000), fmtBytes(2_000_000)},
		{"За месяц", fmtBytes(20_000_000), fmtBytes(2_000_000)},
		{"За всё время", fmtBytes(30_000_000), fmtBytes(3_000_000)},
	} {
		row := cut(body, c.period+"</span>", 160)
		if !strings.Contains(row, c.down+" ↓ · "+c.up+" ↑") {
			t.Errorf("%s: ждали %s ↓ · %s ↑, на странице:\n%s", c.period, c.down, c.up, row)
		}
	}
}

// Графики машины на странице сервера — не трафик устройства: у процессора один ряд, у памяти
// «память · своп», у сети машины — «отдано · принято» глазами сервера. Занятая память не
// складывается по минутам в «всего ↓…» — это не объём, а уровень.
func TestMachineChartsAreNotTraffic(t *testing.T) {
	e := newEnv(t)
	ctx := t.Context()
	now := time.Now()
	for i, cpu := range []float64{4, 11} {
		if err := e.store.InsertHostMetric(ctx, store.HostMetric{ServerID: 1, TS: now.Add(time.Duration(i-2) * time.Minute), CPU: cpu,
			MemUsed: 600_000_000, MemTotal: 2_000_000_000, SwapUsed: 50_000_000,
			DiskUsed: 15_000_000_000, DiskTotal: 40_000_000_000, Load1: 0.2,
			NetRxBps: 4_000_000, NetTxBps: 2_000_000}); err != nil {
			t.Fatal(err)
		}
	}
	e.login(t)

	_, body := e.get(t, "/servers/de")
	for _, w := range []string{"</svg>процессор</span>", "</svg>память</span>", "</svg>своп</span>",
		"</svg>отдано</span>", "</svg>принято</span>", `data-down="процессор" role="img"`} {
		if !strings.Contains(body, w) {
			t.Errorf("на странице сервера нет %q", w)
		}
	}
	if strings.Contains(body, "</svg>скачано</span>") {
		t.Errorf("графики машины подписаны как трафик устройства:\n%s", cut(body, "</svg>скачано", 120))
	}
	if strings.Contains(body, "всего ↓") {
		t.Errorf("занятая память сложена по минутам:\n%s", cut(body, "всего ↓", 120))
	}

	// Графики трафика остаются со своими подписями: легенда словами, подсказка стрелками.
	_, park := e.get(t, "/")
	if !strings.Contains(park, `data-down="↓" data-up="↑"`) || !strings.Contains(park, "</svg>скачано</span>") {
		t.Errorf("график трафика парка потерял подписи:\n%s", cut(park, "data-chart", 200))
	}
}

// Ссылка «назад» со страницы интерфейса рисует флаг спрайтом, как всё остальное в панели:
// эмодзи-флаг Windows показывает буквами, и ссылка читалась «← DE Германия».
func TestInterfaceBackLinkDrawsFlag(t *testing.T) {
	e := newEnv(t)
	e.login(t)
	_, body := e.get(t, "/interfaces/"+itoa(e.iface.ID))
	link := cut(body, "back-link", 200)
	if !strings.Contains(link, "#flag-de") || !strings.Contains(link, "Германия") {
		t.Fatalf("в ссылке назад нет флага-спрайта или названия сервера:\n%s", link)
	}
	if strings.Contains(link, "🇩🇪") {
		t.Fatalf("в ссылке назад эмодзи-флаг:\n%s", link)
	}
}
