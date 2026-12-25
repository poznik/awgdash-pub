package store

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
	"time"

	"github.com/poznik/awgdash-pub/internal/traffic"
)

func TestReviewUpgrade0013(t *testing.T) {
	ctx := context.Background()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	path := filepath.Join(t.TempDir(), "synthetic.db")
	db, err := sql.Open("sqlite", path)
	check(err)
	defer db.Close()
	_, err = db.Exec("CREATE TABLE schema_migrations(version TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)")
	check(err)
	entries, err := migrations.ReadDir("migrations")
	check(err)
	for _, e := range entries {
		if e.Name() >= "0014" {
			break
		}
		raw, err := migrations.ReadFile("migrations/" + e.Name())
		check(err)
		_, err = db.Exec(string(raw))
		check(err)
		_, err = db.Exec("INSERT INTO schema_migrations VALUES(?,1)", e.Name())
		check(err)
	}
	_, err = db.Exec(`
 INSERT INTO servers(id,slug,title) VALUES(4,'edge','Test');
 INSERT INTO interfaces(id,server_id,name,status) VALUES(5,4,'awg-edge','up'),(20,4,'old','archived');
 INSERT INTO users(id,name,created_at,updated_at) VALUES(42,'Test',1,1);
 INSERT INTO devices(id,user_id,interface_id,name,public_key,address,created_at,updated_at) VALUES(101,42,5,'Test','test','10.0.0.2',1,1);
 INSERT INTO peers(id,interface_id,public_key,device_id,first_seen_at,last_seen_at) VALUES(1,5,'test',101,1,1),(2,20,'old',NULL,1,1);
 INSERT INTO traffic_1h VALUES(1,1,123,456),(1,2,321,654);
 INSERT INTO sample_cursor VALUES(5,1000,'local',8);
 INSERT INTO events(id,ts,kind) VALUES(2,1,'traffic_spike');
 INSERT INTO telegram_delivery(event_id,recipient,outcome,attempts,changed_at) VALUES(2,'test','retry',1,1);
 `)
	check(err)
	check(db.Close())
	for range 2 {
		st, err := Open(path)
		check(err)
		version, err := st.SchemaVersion(ctx)
		check(err)
		if version < "0014_" {
			t.Fatal(version)
		}
		cfg, err := st.TrafficConfig(ctx)
		check(err)
		if cfg.Mode != "off" {
			t.Fatal(cfg.Mode)
		}
		for q, expect := range map[string]int64{
			"SELECT count(*) FROM interfaces WHERE id=20 AND status='archived'":           1,
			"SELECT sum(rx+tx) FROM traffic_1h":                                           1554,
			"SELECT device_id FROM peers WHERE id=1":                                      101,
			"SELECT seq FROM sample_cursor WHERE interface_id=5":                          8,
			"SELECT count(*) FROM telegram_delivery WHERE event_id=2 AND outcome='retry'": 1,
			"SELECT count(*) FROM events WHERE notified_at IS NULL":                       1,
			"SELECT max_id FROM traffic_identity_highwater WHERE scope='device'":          101,
			"SELECT max_id FROM traffic_identity_highwater WHERE scope='user'":            42,
			"SELECT count(*) FROM pragma_foreign_key_check":                               0,
		} {
			var n int64
			check(st.DB().QueryRow(q).Scan(&n))
			if n != expect {
				t.Errorf("%s: %d", q, n)
			}
		}
		var integrity string
		check(st.DB().QueryRow("PRAGMA integrity_check").Scan(&integrity))
		if integrity != "ok" {
			t.Error(integrity)
		}
		check(st.Close())
	}
}

func TestReviewTransferAndOff(t *testing.T) {
	s := openTest(t)
	ctx := context.Background()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	iface := testIface(t, s)
	a, _, err := s.CreateUser(ctx, User{Name: "Original"})
	check(err)
	b, _, err := s.CreateUser(ctx, User{Name: "Next"})
	check(err)
	dev, err := s.CreateDevice(ctx, Device{UserID: a, InterfaceID: iface.ID, Name: "Test", PublicKey: "test", Address: "10.20.0.2"})
	check(err)
	on, off := "observe", "off"
	enter, exit := 38*traffic.GB, 39*traffic.GB
	check(s.UpdateTrafficRules(ctx, 1, TrafficRuleChange{Mode: &on}, "test"))
	check(s.UpdateTrafficRules(ctx, 2, TrafficRuleChange{Scope: "device", ID: dev, Overrides: &traffic.Overrides{LongExit: &exit}}, "test"))
	check(s.UpdateTrafficRules(ctx, 3, TrafficRuleChange{Scope: "user", ID: b, Overrides: &traffic.Overrides{LongEnter: &enter}}, "test"))
	if _, err = s.MoveDevices(ctx, []int64{dev}, b, MoveOptions{}); err == nil {
		t.Fatal("принят перенос с конфликтующими порогами")
	}
	d, err := s.DeviceByID(ctx, dev)
	check(err)
	if d.UserID != a {
		t.Fatal("не выполнен откат переноса")
	}
	// Имитируем уже существующий конфликт в базе предыдущей сборки.
	_, err = s.DB().Exec("UPDATE devices SET user_id=? WHERE id=?", b, dev)
	check(err)
	cfg, err := s.TrafficConfig(ctx)
	check(err)
	if err := traffic.Resolve(cfg.Global, cfg.User[b], cfg.Device[dev]).Policy.Validate(); err == nil {
		t.Fatal("ожидался конфликт")
	}
	check(s.UpdateTrafficRules(ctx, cfg.Version, TrafficRuleChange{Mode: &off, Global: &cfg.Global}, "test"))
	cfg, err = s.TrafficConfig(ctx)
	check(err)
	if cfg.Mode != "off" {
		t.Fatal(cfg.Mode)
	}
	if s.UpdateTrafficRules(ctx, cfg.Version, TrafficRuleChange{Mode: &on}, "test") == nil {
		t.Fatal("включение при конфликте")
	}
	check(s.DeleteDevice(ctx, dev))
	if s.RestoreDevice(ctx, dev) == nil {
		t.Fatal("восстановление при конфликте")
	}
	check(s.UpdateTrafficRules(ctx, cfg.Version, TrafficRuleChange{Scope: "user", ID: b, Overrides: &traffic.Overrides{}}, "test"))
	check(s.RestoreDevice(ctx, dev))
}

func TestReviewMissingPeerBinding(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	sid, err := s.UpsertLocalServer(ctx, "edge", "Test")
	check(err)
	iface, err := s.UpsertInterface(ctx, sid, "awg-edge", InterfaceFacts{IsAWG: true})
	check(err)
	check(s.SetInterfaceMode(ctx, iface, "own"))
	owner, _, err := s.CreateUser(ctx, User{Name: "Sample"})
	check(err)
	_, err = s.CreateDevice(ctx, Device{UserID: owner, InterfaceID: iface, Name: "Sample", PublicKey: "test", Address: "10.0.0.2"})
	check(err)
	on := "observe"
	check(s.UpdateTrafficRules(ctx, 1, TrafficRuleChange{Mode: &on}, "test"))
	base := time.Date(2026, 12, 17, 12, 0, 0, 0, time.UTC)
	apply := func(tick int, inConf bool, rx uint64) {
		stamp := Snapshot{At: base.Add(time.Duration(tick) * time.Second), MaxGap: 45 * time.Second, Source: "local"}
		_, err := s.ApplySnapshot(ctx, iface, stamp, []PeerSample{{PublicKey: "test", AllowedIPs: "10.0.0.2/32", InConf: inConf, Rx: rx}}, time.Minute)
		check(err)
	}
	apply(0, true, 0)
	apply(15, false, 0)
	apply(30, true, 11*traffic.GB)
	apply(45, true, 11*traffic.GB+3)
	pts, err := s.TrafficPoints(ctx, base, base.Add(time.Minute))
	check(err)
	var bytes uint64
	for _, p := range pts {
		bytes += p.Bytes
	}
	if bytes != 3 {
		t.Errorf("после пропуска in_conf ожидалось 3 подтверждённых байта, получено %d", bytes)
	}
}
