package store

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/poznik/awgdash-pub/internal/traffic"
)

func TestObservedTrafficQualityAndOwnership(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	sid, err := s.UpsertLocalServer(ctx, "edge", "Edge")
	if err != nil {
		t.Fatal(err)
	}
	iface, err := s.UpsertInterface(ctx, sid, "awg-edge", InterfaceFacts{})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SetInterfaceMode(ctx, iface, "own"); err != nil {
		t.Fatal(err)
	}
	owner, _, err := s.CreateUser(ctx, User{Name: "a"})
	if err != nil {
		t.Fatal(err)
	}
	other, _, err := s.CreateUser(ctx, User{Name: "b"})
	if err != nil {
		t.Fatal(err)
	}
	dev, err := s.CreateDevice(ctx, Device{UserID: owner, InterfaceID: iface, Name: "phone", PublicKey: "k", Address: "10.0.0.2"})
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := s.TrafficConfig(ctx)
	if err != nil || cfg.Mode != "off" {
		t.Fatal(cfg, err)
	}
	mode := "observe"
	if err = s.UpdateTrafficRules(ctx, cfg.Version, TrafficRuleChange{Mode: &mode}, "test"); err != nil {
		t.Fatal(err)
	}
	if err = s.UpdateTrafficRules(ctx, cfg.Version, TrafficRuleChange{Mode: &mode}, "stale"); !errors.Is(err, ErrTrafficVersion) {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	stamp := Snapshot{At: now, Source: "test", Sequence: 1, MaxGap: 45 * time.Second}
	apply := func(rx, tx uint64) {
		t.Helper()
		if _, err := s.ApplySnapshot(ctx, iface, stamp, []PeerSample{{PublicKey: "k", AllowedIPs: "10.0.0.2/32", InConf: true, Rx: rx, Tx: tx}}, OnlineWindow); err != nil {
			t.Fatal(err)
		}
		stamp.At = stamp.At.Add(time.Second)
		stamp.Sequence++
	}
	apply(100, 200) // establish first trustworthy association
	apply(103, 207)
	apply(1, 214) // asymmetric reset: both excluded in observer only
	apply(7, 221)
	apply(70_000_000_000, 221) // exceeds plausible 1-s physical interval
	apply(70_000_000_002, 222)
	for _, id := range []int64{other, owner} {
		if _, err := s.DB().Exec("UPDATE devices SET user_id=? WHERE id=?", id, dev); err != nil {
			t.Fatal(err)
		}
	}
	apply(70_000_000_004, 223) // A -> B -> A is still a new ownership generation
	apply(70_000_000_011, 224)
	ps, err := s.TrafficPoints(ctx, now, stamp.At)
	if err != nil {
		t.Fatal(err)
	}
	if len(ps) != 4 || ps[0].Bytes != 10 || ps[1].Bytes != 13 || ps[2].Bytes != 3 || ps[3].Bytes != 8 || ps[0].Identity == ps[3].Identity || !ps[3].Budget {
		t.Fatalf("unexpected attribution: %+v", ps)
	}
	tail, err := s.TrafficPointsAfter(ctx, ps[2].ID, now, stamp.At, 1)
	if err != nil || len(tail) != 1 || tail[0].ID != ps[3].ID {
		t.Fatal(tail, err)
	}
	candidates, err := s.TrafficCandidates(ctx, stamp.At)
	if err != nil || len(candidates) != 1 || !candidates[0].Fresh || candidates[0].Identity != ps[3].Identity {
		t.Fatal(candidates, err)
	}
	candidates, err = s.TrafficCandidates(ctx, stamp.At.Add(time.Minute))
	if err != nil || len(candidates) != 1 || candidates[0].Fresh {
		t.Fatal(candidates, err)
	}
	days, err := s.TrafficDays(ctx, now, now.Add(24*time.Hour))
	if err != nil || len(days) != 2 || days[0].Complete || days[1].Complete ||
		!days[0].At.Equal(now) || !days[1].At.Equal(now) {
		t.Fatal(days, err)
	}
}

func TestTrafficObservationRestore(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	cfg, _ := s.TrafficConfig(ctx)
	mode := "observe"
	if err := s.UpdateTrafficRules(ctx, cfg.Version, TrafficRuleChange{Mode: &mode}, "test"); err != nil {
		t.Fatal(err)
	}
	cfg, _ = s.TrafficConfig(ctx)
	now := time.Now()
	v := TrafficObservation{Scope: "device", ID: 42, UserID: 1, At: now, Eligible: true, Transition: true, Decision: traffic.Decision{}}
	if err := s.SaveTrafficObservations(ctx, cfg.Version, []TrafficObservation{v, v}); err != nil {
		t.Fatal(err)
	}
	if journal, err := s.TrafficJournal(ctx, 10); err != nil || len(journal) != 1 {
		t.Fatal(journal, err)
	}
	if _, err := s.DB().Exec("INSERT INTO events(ts,kind) VALUES(?,?)", now.Unix(), "traffic_spike"); err != nil {
		t.Fatal(err)
	}
	for _, full := range []bool{true, false} {
		file := filepath.Join(t.TempDir(), "backup.sqlite")
		if err := s.SnapshotTo(ctx, file); err != nil {
			t.Fatal(err)
		}
		if !full {
			if err := StripHistory(ctx, file); err != nil {
				t.Fatal(err)
			}
		}
		if err := ResetTrafficAfterRestore(ctx, file); err != nil {
			t.Fatal(err)
		}
		db, err := Open(file)
		if err != nil {
			t.Fatal(err)
		}
		state, err := db.TrafficDecisions(ctx)
		if err != nil || len(state) != 0 {
			t.Fatal(state, err)
		}
		restored, err := db.TrafficConfig(ctx)
		if err != nil || restored.Mode != mode || restored.Version <= cfg.Version {
			t.Fatal(restored, err)
		}
		journal, err := db.TrafficJournal(ctx, 10)
		if err != nil || (len(journal) == 1) != full {
			t.Fatal(journal, err)
		}
		var pending int
		if err := db.DB().QueryRow("SELECT count(*) FROM events WHERE notified_at IS NULL").Scan(&pending); err != nil || pending != 0 {
			t.Fatal(pending, err)
		}
		db.Close()
	}
}

func TestTrafficSubjectIDsNotReused(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	iface := testIface(t, s).ID
	old, _, err := s.CreateUser(ctx, User{Name: "old"})
	if err != nil {
		t.Fatal(err)
	}
	d, err := s.CreateDevice(ctx, Device{UserID: old, InterfaceID: iface, Name: "phone", PublicKey: "old", Address: "10.20.0.2"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.DB().Exec("DELETE FROM devices WHERE id=?", d); err != nil {
		t.Fatal(err)
	}
	if _, err := s.DB().Exec("DELETE FROM user_links WHERE user_id=?", old); err != nil {
		t.Fatal(err)
	}
	if _, err := s.DB().Exec("DELETE FROM users WHERE id=?", old); err != nil {
		t.Fatal(err)
	}
	newer, _, err := s.CreateUser(ctx, User{Name: "new"})
	if err != nil || newer <= old {
		t.Fatal(newer, old, err)
	}
	d2, err := s.CreateDevice(ctx, Device{UserID: newer, InterfaceID: iface, Name: "phone", PublicKey: "new", Address: "10.20.0.2"})
	if err != nil || d2 <= d {
		t.Fatal(d2, d, err)
	}
}
