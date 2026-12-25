package hub

import (
	"context"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/poznik/awgdash-pub/internal/store"
	"github.com/poznik/awgdash-pub/internal/traffic"
)

func TestTrafficObservationEndToEnd(t *testing.T) {
	ctx := context.Background()
	h, f, _ := testHub(t)
	h.Cfg.ServerSlug = "edge"
	h.Cfg.TZ = "Asia/Dubai"
	sid, err := h.Store.UpsertLocalServer(ctx, "edge", "Local test fixture")
	if err != nil {
		t.Fatal(err)
	}
	h.ServerID = sid
	iface, err := h.Store.UpsertInterface(ctx, sid, "awg-edge", store.InterfaceFacts{IsAWG: true})
	if err != nil {
		t.Fatal(err)
	}
	if err = h.Store.SetInterfaceMode(ctx, iface, "own"); err != nil {
		t.Fatal(err)
	}
	uid, _, err := h.Store.CreateUser(ctx, store.User{Name: "synthetic"})
	if err != nil {
		t.Fatal(err)
	}
	const pk = "synthetic-public-key"
	dev, err := h.Store.CreateDevice(ctx, store.Device{UserID: uid, InterfaceID: iface, Name: "test", PublicKey: pk, Address: "10.0.0.2"})
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := h.Store.TrafficConfig(ctx)
	if err != nil {
		t.Fatal(err)
	}
	on := "observe"
	p := traffic.DefaultPolicy()
	p.Warn15, p.Warn60, p.Short15, p.Short60, p.Short120, p.LongExit, p.LongEnter, p.PauseExit, p.PauseEnter = 5, 9, 10, 20, 24, 25, 30, 35, 40
	if err = h.Store.UpdateTrafficRules(ctx, cfg.Version, store.TrafficRuleChange{Mode: &on, Global: &p}, "local test"); err != nil {
		t.Fatal(err)
	}

	base := time.Date(2026, 12, 16, 21, 55, 0, 0, time.UTC)
	sample := func(at time.Time, rx, tx uint64) {
		t.Helper()
		_, e := h.Store.ApplySnapshot(ctx, iface, store.Snapshot{At: at, Source: "test", MaxGap: 45 * time.Second}, []store.PeerSample{{PublicKey: pk, AllowedIPs: "10.0.0.2/32", InConf: true, Rx: rx, Tx: tx}}, time.Minute)
		if e != nil {
			t.Fatal(e)
		}
	}
	check := func(at time.Time, want traffic.Action, wantBytes uint64) store.TrafficObservation {
		t.Helper()
		if e := h.observeTrafficAt(ctx, at); e != nil {
			t.Fatal(e)
		}
		rows, e := h.Store.TrafficDecisions(ctx)
		if e != nil || len(rows) != 1 {
			t.Fatalf("rows=%+v err=%v", rows, e)
		}
		r := rows[0]
		if r.ID != dev || r.Decision.Action != want || r.Decision.Usage.H24 != wantBytes {
			t.Fatalf("unexpected observation %+v", r)
		}
		return r
	}
	sample(base, 0, 0)
	at := base.Add(15 * time.Second)
	sample(at, 6, 4)
	short := traffic.Action{Down: 10, Up: 2}
	r := check(at, short, 10)
	until := r.Decision.State.ShortUntil
	// Restart the observer, not the live hub: reload only trusted rows and the saved hold.
	h.trafficObserver = nil
	r = check(at.Add(time.Second), short, 10)
	if !r.Decision.State.ShortUntil.Equal(until) || len(r.Decision.Crossings) != 0 {
		t.Fatalf("restart duplicated crossing or extended hold: %+v", r.Decision)
	}
	sample(at.Add(15*time.Second), 6, 34)
	check(at.Add(15*time.Second), traffic.Action{Pause: true}, 40)
	// Unequal counters, 70 GB jump and reset are not interpreted as trusted bytes.
	sample(at.Add(30*time.Second), 0, 70_000_000_034)
	r = check(at.Add(30*time.Second), traffic.Action{Pause: true}, 40)
	if r.Quality == "" {
		t.Fatal("counter failure not surfaced")
	}
	check(at.Add(25*time.Hour), traffic.Action{}, 0)
	if len(f.SetCalls()) != 0 {
		t.Fatal("observation sent a network write")
	}
	events, e := h.Store.Events(ctx, 100)
	if e != nil {
		t.Fatal(e)
	}
	for _, v := range events {
		if strings.Contains(v.Kind, "traffic") {
			t.Fatalf("observation emitted delivery event %q", v.Kind)
		}
	}
	j, e := h.Store.TrafficJournal(ctx, 50)
	if e != nil || len(j) < 3 {
		t.Fatalf("journal len="+strconv.Itoa(len(j))+" err=%v", e)
	}
}

func TestTrafficSeriesMatchesPointReplay(t *testing.T) {
	loc := time.FixedZone("test", 4*3600)
	now := time.Date(2026, 12, 16, 20, 7, 0, 0, time.UTC) // 17 Dec, 00:07 UTC+4
	var s trafficSeries
	pts := []traffic.Point{
		{At: now.Add(-24 * time.Hour), Bytes: 999 * traffic.GB},
		{At: now.Add(-15 * time.Minute), Bytes: 2 * traffic.GB},
		{At: now, Bytes: 8 * traffic.GB},
		{At: now.Add(-30 * time.Minute), Bytes: 3 * traffic.GB},
		{At: now.Add(-9 * time.Hour), Bytes: 67 * traffic.GB},
		{At: now.Add(-7 * time.Minute), Bytes: 1},
		{At: now.Add(time.Second), Bytes: 99 * traffic.GB},
	}
	for _, p := range pts {
		s.append(p)
	}
	p := traffic.DefaultPolicy()
	raw := traffic.Evaluate(p, traffic.State{}, traffic.Input{Now: now, Location: loc, Points: pts, Fresh: true, Eligible: true})
	w := trafficWindow{&s}
	snap := traffic.Snapshot{Usage: w.usageSince(now, loc, time.Time{}), LongReleaseAt: w.releaseSince(now, time.Time{}, p.LongExit), PauseReleaseAt: w.releaseSince(now, time.Time{}, p.PauseExit)}
	indexed := traffic.Evaluate(p, traffic.State{}, traffic.Input{Now: now, Location: loc, Snapshot: &snap, Fresh: true, Eligible: true})
	if raw.Usage != indexed.Usage || raw.Action != indexed.Action || !raw.ReviewAt.Equal(indexed.ReviewAt) {
		t.Fatalf("raw %+v; indexed %+v", raw, indexed)
	}
	if raw.Usage.M15 != 8*traffic.GB+1 || raw.Usage.Today != 8*traffic.GB+1 {
		t.Fatalf("boundaries: %+v", raw.Usage)
	}
}
func TestTrafficShortBurstWithOneLegacyAlertPath(t *testing.T) {
	ctx := context.Background()
	h, f, _ := testHub(t)
	h.Cfg.ServerSlug = "edge"
	sid, err := h.Store.UpsertLocalServer(ctx, "edge", "Synthetic hub")
	if err != nil {
		t.Fatal(err)
	}
	h.ServerID = sid
	iface, err := h.Store.UpsertInterface(ctx, sid, "awg-edge", store.InterfaceFacts{IsAWG: true})
	if err != nil {
		t.Fatal(err)
	}
	if err = h.Store.SetInterfaceMode(ctx, iface, "own"); err != nil {
		t.Fatal(err)
	}
	u, _, err := h.Store.CreateUser(ctx, store.User{Name: "Synthetic short burst"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = h.Store.CreateDevice(ctx, store.Device{UserID: u, InterfaceID: iface, Name: "test", PublicKey: "synthetic-burst", Address: "10.1.0.2"}); err != nil {
		t.Fatal(err)
	}
	cfg, err := h.Store.TrafficConfig(ctx)
	if err != nil {
		t.Fatal(err)
	}
	on := "observe"
	if err = h.Store.UpdateTrafficRules(ctx, cfg.Version, store.TrafficRuleChange{Mode: &on}, "local test"); err != nil {
		t.Fatal(err)
	}
	// The synthetic peak is 11.25 GB / 15 min, below the 15 GB hourly action threshold.
	base := time.Now().UTC().Truncate(time.Second).Add(-15 * time.Minute)
	var warn, short time.Time
	for i := 0; i <= 60; i++ {
		at := base.Add(time.Duration(i) * 15 * time.Second)
		_, err = h.Store.ApplySnapshot(ctx, iface, store.Snapshot{At: at, Source: "test", MaxGap: 45 * time.Second}, []store.PeerSample{{PublicKey: "synthetic-burst", AllowedIPs: "10.1.0.2/32", InConf: true, Rx: uint64(i) * 187_500_000}}, time.Minute)
		if err != nil {
			t.Fatal(err)
		}
		if err = h.observeTrafficAt(ctx, at); err != nil {
			t.Fatal(err)
		}
		rows, e := h.Store.TrafficDecisions(ctx)
		if e != nil || len(rows) != 1 {
			t.Fatalf("missing observation: %v", e)
		}
		for _, x := range rows[0].Decision.Crossings {
			switch x {
			case traffic.ReasonWarn:
				if !warn.IsZero() {
					t.Fatal("duplicate warning")
				}
				warn = at
			case traffic.ReasonShort:
				if !short.IsZero() {
					t.Fatal("short hold extended")
				}
				short = at
			default:
				t.Fatalf("unexpected crossing %s", x)
			}
		}
	}
	if warn.Sub(base) != 6*time.Minute+45*time.Second || short.Sub(base) != 13*time.Minute+30*time.Second {
		t.Fatalf("warning=%v short=%v", warn.Sub(base), short.Sub(base))
	}
	pre, err := h.Store.Events(ctx, 100)
	if err != nil || len(pre) != 0 {
		t.Fatalf("observation wrote delivery events: %v %v", pre, err)
	}
	if err = h.checkSpikes(ctx); err != nil {
		t.Fatal(err)
	}
	e, err := h.Store.Events(ctx, 100)
	if err != nil || len(e) != 1 || e[0].Kind != "traffic_spike" {
		t.Fatalf("legacy warning: %v %v", e, err)
	}
	if err = h.observeTrafficAt(ctx, short.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	r, err := h.Store.TrafficDecisions(ctx)
	if err != nil || r[0].Decision.Action != (traffic.Action{}) {
		t.Fatalf("timer did not release: %v %v", r, err)
	}
	if len(f.SetCalls()) != 0 {
		t.Fatal("network write attempted")
	}
}
