package hub

import (
	"testing"
	"time"

	"github.com/poznik/awgdash-pub/internal/store"
	"github.com/poznik/awgdash-pub/internal/traffic"
)

func TestSpeedFreshStartAndConfirmations(t *testing.T) {
	ctx := t.Context()
	h, _, _ := testHub(t)
	h.Cfg.ServerSlug = "edge"
	h.Cfg.TZ = "Asia/Dubai"
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	sid, err := h.Store.UpsertLocalServer(ctx, "edge", "Local test fixture")
	must(err)
	h.ServerID = sid
	iface, err := h.Store.UpsertInterface(ctx, sid, "awg-edge", store.InterfaceFacts{IsAWG: true})
	must(err)
	must(h.Store.SetInterfaceMode(ctx, iface, "own"))
	uid, _, err := h.Store.CreateUser(ctx, store.User{Name: "synthetic"})
	must(err)
	const key = "synthetic-public-key"
	dev, err := h.Store.CreateDevice(ctx, store.Device{UserID: uid, InterfaceID: iface, Name: "test", PublicKey: key, Address: "10.77.0.2"})
	must(err)
	cfg := func() store.TrafficConfig { c, e := h.Store.TrafficConfig(ctx); must(e); return c }
	p := traffic.DefaultPolicy()
	p.Warn15, p.Warn60, p.Short15, p.Short60, p.Short120, p.LongExit, p.LongEnter, p.PauseExit, p.PauseEnter = 5, 9, 10, 20, 24, 25, 30, 35, 40
	set := func(mode string) {
		must(h.Store.UpdateTrafficRules(ctx, cfg().Version, store.TrafficRuleChange{Mode: &mode, Global: &p}, "test"))
	}
	sample := func(at time.Time, size uint64) {
		_, e := h.Store.ApplySnapshot(ctx, iface, store.Snapshot{At: at, Source: "test", MaxGap: 45 * time.Second}, []store.PeerSample{{PublicKey: key, AllowedIPs: "10.77.0.2/32", InConf: true, Tx: size}}, time.Minute)
		must(e)
		must(h.observeTrafficAt(ctx, at))
	}
	check := func(at time.Time, down, up int) store.SpeedSnapshot {
		t.Helper()
		snap, e := h.Store.SpeedSnapshot(ctx, at)
		must(e)
		if down == 0 {
			if len(snap.Rules) != 0 {
				t.Fatal("unexpected action", snap.Rules)
			}
		} else if len(snap.Rules) != 1 || snap.Rules[0].ID != dev || snap.Rules[0].Down != down || snap.Rules[0].Up != up || snap.Rules[0].Until > at.Unix()+120 {
			t.Fatalf("expected %d/%d got %+v", down, up, snap)
		}
		return snap
	}
	now := time.Now().UTC()
	set("observe")
	sample(now.Add(-30*time.Second), 0)
	sample(now.Add(-15*time.Second), 45)
	check(now, 0, 0)
	set("throttle")
	start := time.Unix(0, cfg().SpeedSince)
	sample(start.Add(time.Second), 55)
	sample(start.Add(2*time.Second), 56)
	check(start.Add(2*time.Second), 0, 0)
	sample(start.Add(3*time.Second), 65)
	s := check(start.Add(3*time.Second), 10, 2)
	if n := s.Rules[0].Notice; n.Cause.Bytes != 10 || n.Cause.Minutes != 15 || n.Cause.Until != start.Add(time.Hour+3*time.Second).Unix() || n.UserName != "synthetic" || n.DeviceName != "test" {
		t.Fatal(n)
	}
	must(h.Store.RecordSpeed(ctx, sid, s, true))
	must(h.Store.RecordSpeed(ctx, sid, s, true))
	h.trafficObserver = nil
	sample(start.Add(4*time.Second), 100)
	s = check(start.Add(4*time.Second), 5, 1)
	if n := s.Rules[0].Notice; n.Cause.Bytes != 45 || n.Cause.Minutes != 1440 || n.Cause.Exit != 25 || n.Cause.Until != 0 {
		t.Fatal(n)
	}
	must(h.Store.RecordSpeed(ctx, sid, s, true))
	check(start.Add(time.Minute), 0, 0)
	enabled := true
	must(h.Store.UpdatePanelRules(ctx, cfg().Version, "unlimited", uid, store.PanelRules{Value: &enabled}, ""))
	must(h.observeTrafficAt(ctx, start.Add(5*time.Second)))
	empty := check(start.Add(5*time.Second), 0, 0)
	must(h.Store.RecordSpeed(ctx, sid, empty, true))
	var n int
	must(h.Store.DB().QueryRow("SELECT count(*) FROM events WHERE kind IN ('speed_set','speed_removed')").Scan(&n))
	if n != 4 {
		t.Fatalf("expected 4 confirmed events, got %d", n)
	}
	set("off")
	if cfg().SpeedSince != 0 {
		t.Fatal("live epoch survives off")
	}
	check(start.Add(6*time.Second), 0, 0)
}
