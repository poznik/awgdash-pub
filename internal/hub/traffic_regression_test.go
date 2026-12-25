package hub

import (
	"context"
	"runtime"
	"testing"
	"time"

	"github.com/poznik/awgdash-pub/internal/store"
	"github.com/poznik/awgdash-pub/internal/traffic"
)

func TestReviewRotateDuringHold(t *testing.T) {
	ctx := context.Background()
	h, _, _ := testHub(t)
	h.Cfg.ServerSlug = "edge"
	h.Cfg.TZ = "Asia/Dubai"
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	sid, err := h.Store.UpsertLocalServer(ctx, "edge", "Test")
	check(err)
	h.ServerID = sid
	iface, err := h.Store.UpsertInterface(ctx, sid, "awg-edge", store.InterfaceFacts{IsAWG: true})
	check(err)
	check(h.Store.SetInterfaceMode(ctx, iface, "own"))
	uid, _, err := h.Store.CreateUser(ctx, store.User{Name: "Sample"})
	check(err)
	dev, err := h.Store.CreateDevice(ctx, store.Device{UserID: uid, InterfaceID: iface, Name: "Sample", PublicKey: "test0", Address: "10.0.0.2"})
	check(err)
	on := "observe"
	check(h.Store.UpdateTrafficRules(ctx, 1, store.TrafficRuleChange{Mode: &on}, "test"))
	base := time.Date(2026, 12, 17, 12, 0, 0, 0, time.UTC)
	observe := func(tick int, pk string, rx uint64) traffic.Decision {
		t.Helper()
		at := base.Add(time.Duration(tick) * time.Second)
		if pk != "" {
			_, err = h.Store.ApplySnapshot(ctx, iface, store.Snapshot{At: at, MaxGap: 45 * time.Second, Source: "local"}, []store.PeerSample{{PublicKey: pk, AllowedIPs: "10.0.0.2/32", InConf: true, Rx: rx}}, time.Minute)
			check(err)
		}
		check(h.observeTrafficAt(ctx, at))
		rows, err := h.Store.TrafficDecisions(ctx)
		check(err)
		if len(rows) != 1 {
			t.Fatal("нет устройства")
		}
		return rows[0].Decision
	}
	observe(0, "test0", 0)
	first := observe(15, "test0", 10*traffic.GB)
	if first.Action.Down != 10 {
		t.Fatal("не сработала короткая ступень")
	}
	check(h.Store.RotateKeys(ctx, dev, "fake", "test1", ""))
	if gap := observe(20, "", 0); gap.Action != (traffic.Action{}) {
		t.Fatal("действие без подтверждённой привязки")
	}
	h.trafficObserver = nil // Перезапуск в промежутке между ключами.
	observe(30, "test1", 0)
	second := observe(45, "test1", 0)
	if !second.State.ShortUntil.Equal(first.State.ShortUntil) || len(second.Crossings) > 0 {
		t.Errorf("смена ключа без нового расхода, срок был %v, стал %v, повторились %v, байт %d", first.State.ShortUntil, second.State.ShortUntil, second.Crossings, second.Usage.H24)
	}
}

func TestReviewRollingStorage(t *testing.T) {
	// Нагрузка из приёмки. Замеряем живую кучу реально созданных рядов
	// на всей выборке, не привязываясь к размеру структуры точки.
	const profiles = 600
	const ticks = 6000
	now := time.Date(2026, 12, 17, 12, 0, 0, 0, time.UTC)
	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)
	devices := make([]trafficSeries, profiles)
	owners := make([]trafficWindow, profiles/3)
	for i := range devices {
		owners[i/3] = append(owners[i/3], &devices[i])
		for j := range ticks {
			devices[i].append(traffic.Point{At: now.Add(time.Duration(j-ticks+1) * 15 * time.Second), Bytes: 10})
		}
	}
	runtime.GC()
	runtime.ReadMemStats(&after)
	live := int64(after.HeapAlloc) - int64(before.HeapAlloc)
	t.Logf("600 устройств, 200 бюджетов, 3,6 млн точек, прирост кучи %.1f МиБ", float64(live)/(1<<20))
	if live > 64<<20 {
		t.Error("ряды заняли более 64 МиБ")
	}
	for _, w := range owners {
		if u := w.usageSince(now, time.UTC, time.Time{}); u.H24 != 3*5760*10 || u.M15 != 3*60*10 {
			t.Fatal(u)
		}
	}
	runtime.KeepAlive(devices)
	runtime.KeepAlive(owners)
}

func TestTrafficWindowExactBoundaries(t *testing.T) {
	now := time.Date(2026, 12, 17, 0, 0, 0, 5, time.UTC)
	var a, b trafficSeries
	w := trafficWindow{&a, &b}
	var pts []traffic.Point
	for i := 0; i < 6400; i++ {
		at := now.Add(time.Duration(i-6200)*15*time.Second + time.Duration(i%7)*time.Nanosecond)
		p := traffic.Point{At: at, Bytes: uint64(i)*103 + 7}
		pts = append(pts, p)
		w[i%2].append(p)
	}
	for _, p := range []traffic.Point{{At: now, Bytes: 40 * traffic.GB}, {At: now.Add(-time.Nanosecond), Bytes: 10 * traffic.GB}, {At: now, Bytes: 30 * traffic.GB}} {
		pts = append(pts, p)
		b.append(p)
	}
	for _, s := range w {
		s.prune(now.Add(-25 * time.Hour))
	}
	for _, cut := range []time.Time{{}, now.Add(-87 * time.Minute), now.Add(-time.Nanosecond)} {
		var included []traffic.Point
		for _, p := range pts {
			if p.At.After(cut) {
				included = append(included, p)
			}
		}
		p := traffic.DefaultPolicy()
		want := traffic.Evaluate(p, traffic.State{}, traffic.Input{Points: included, Now: now, Eligible: true, Fresh: true})
		got := w.usageSince(now, time.UTC, cut)
		if got != want.Usage {
			t.Fatalf("граница %v, получено %+v, ожидалось %+v", cut, got, want.Usage)
		}
		// Непосредственно перед снятием порог ещё достигнут, ровно в срок — уже нет.
		for _, limit := range []uint64{1, 70 * traffic.GB, 70*traffic.GB + 1, 80 * traffic.GB, got.H24, got.H24 + 1} {
			release := w.releaseSince(now, cut, limit)
			if limit > got.H24 {
				if !release.IsZero() {
					t.Fatal(release)
				}
				continue
			}
			at := release.Add(-24 * time.Hour)
			if !at.After(cut) || w.sum(at.UnixNano()-1, now.UnixNano()) < limit || w.sum(at.UnixNano(), now.UnixNano()) >= limit {
				t.Fatalf("неверная граница снятия %v, порог %d", release, limit)
			}
		}
	}
}

func TestTrafficSharedBudgetAfterTransfer(t *testing.T) {
	ctx := context.Background()
	h, _, _ := testHub(t)
	h.Cfg.ServerSlug = "edge"
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	sid, err := h.Store.UpsertLocalServer(ctx, "edge", "Test")
	check(err)
	h.ServerID = sid
	iface, err := h.Store.UpsertInterface(ctx, sid, "awg-edge", store.InterfaceFacts{IsAWG: true})
	check(err)
	check(h.Store.SetInterfaceMode(ctx, iface, "own"))
	a, _, err := h.Store.CreateUser(ctx, store.User{Name: "Original"})
	check(err)
	b, _, err := h.Store.CreateUser(ctx, store.User{Name: "Next"})
	check(err)
	d1, err := h.Store.CreateDevice(ctx, store.Device{UserID: a, InterfaceID: iface, Name: "one", PublicKey: "k1", Address: "10.0.0.2"})
	check(err)
	d2, err := h.Store.CreateDevice(ctx, store.Device{UserID: a, InterfaceID: iface, Name: "two", PublicKey: "k2", Address: "10.0.0.3"})
	check(err)
	mode, on := "observe", true
	check(h.Store.UpdateTrafficRules(ctx, 1, store.TrafficRuleChange{Mode: &mode}, "test"))
	check(h.Store.UpdateTrafficRules(ctx, 2, store.TrafficRuleChange{Scope: "budget", ID: a, BudgetEnabled: &on}, "test"))
	base := time.Date(2026, 12, 17, 12, 0, 0, 0, time.UTC)
	sample := func(i int, x, y uint64) map[int64]traffic.Decision {
		t.Helper()
		at := base.Add(time.Duration(i) * 15 * time.Second)
		_, err := h.Store.ApplySnapshot(ctx, iface, store.Snapshot{At: at, Source: "local"}, []store.PeerSample{
			{PublicKey: "k1", AllowedIPs: "10.0.0.2/32", InConf: true, Rx: x * traffic.GB},
			{PublicKey: "k2", AllowedIPs: "10.0.0.3/32", InConf: true, Rx: y * traffic.GB},
		}, time.Minute)
		check(err)
		check(h.observeTrafficAt(ctx, at))
		rows, err := h.Store.TrafficDecisions(ctx)
		check(err)
		r := map[int64]traffic.Decision{}
		for _, row := range rows {
			if row.Scope == "budget" {
				r[-row.ID] = row.Decision
			} else {
				r[row.ID] = row.Decision
			}
		}
		return r
	}
	sample(0, 0, 0)
	first := sample(1, 6, 5)
	if first[-a].Usage.M15 != 11*traffic.GB || first[d1].Action.Down != 10 || first[d2].Action.Down != 10 {
		t.Fatal("пропущен общий порог")
	}
	_, err = h.Store.MoveDevices(ctx, []int64{d2}, b, store.MoveOptions{})
	check(err)
	sample(2, 6, 5)
	h.trafficObserver = nil
	next := sample(3, 6, 6)
	if next[d2].Usage.H24 != traffic.GB || next[d2].Action != (traffic.Action{}) || next[-a].Usage.H24 != 11*traffic.GB || next[d1].Usage.H24 != 6*traffic.GB || next[d1].Action.Down != 10 {
		t.Fatal("ошибка атрибуции после переноса и перезапуска")
	}
	pts, err := h.Store.TrafficReplayPoints(ctx, base, base.Add(time.Minute), nil, a, 10)
	check(err)
	if len(pts) != 2 || pts[0].Bytes+pts[1].Bytes != 11*traffic.GB {
		t.Fatal("прогноз потерял вклад переданного устройства")
	}
}
