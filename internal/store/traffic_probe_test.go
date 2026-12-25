package store

// Регрессионные проверки учёта трафика и оповещений.

import (
	"context"
	"testing"
	"time"
)

func TestTrafficProbeDeltas(t *testing.T) {
	type point struct {
		sec    int
		rx, tx uint64
	}
	const initial = 70000000000
	const mb = 1000000
	for _, tt := range []struct {
		name   string
		points []point
	}{
		{"ordered", []point{{15, 10000, initial + mb}, {15, 10000, initial + mb}, {30, 10000, initial + 2*mb}, {45, 10000, initial + 3*mb}}},
		{"late", []point{{30, 10000, initial + 2*mb}, {15, 10000, initial + mb}, {45, 10000, initial + 3*mb}}},
		{"rx-only", []point{{15, 0, initial + mb}}},
		{"same-second", []point{{15, 10000, initial + mb}, {15, 10000, initial + 3*mb}}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			s := openTest(t)
			ctx := context.Background()
			sid, err := s.UpsertLocalServer(ctx, "test", "test")
			if err != nil {
				t.Fatal(err)
			}
			id, err := s.UpsertInterface(ctx, sid, "awg-t0", InterfaceFacts{Subnet: "10.20.0.0/16", IsAWG: true})
			if err != nil {
				t.Fatal(err)
			}
			base := time.Now().Add(-time.Hour).Truncate(time.Second)
			resets := 0
			for i, v := range append([]point{{0, 10000, initial}}, tt.points...) {
				at := base.Add(time.Duration(v.sec) * time.Second)
				if tt.name == "same-second" && i == 2 {
					at = at.Add(550 * time.Millisecond)
				}
				r, err := s.ApplySample(ctx, id, at, []PeerSample{{PublicKey: "A", AllowedIPs: "10.20.0.2/32", Rx: v.rx, Tx: v.tx}}, 180*time.Second)
				if err != nil {
					t.Fatal(err)
				}
				resets += r.Resets
			}
			var raw, total uint64
			if err := s.db.QueryRow("SELECT COALESCE(sum(tx),0) FROM traffic_raw").Scan(&raw); err != nil {
				t.Fatal(err)
			}
			if err := s.db.QueryRow("SELECT tx_total FROM peer_state").Scan(&total); err != nil {
				t.Fatal(err)
			}
			growth := tt.points[len(tt.points)-1].tx - initial
			wantResets := 0
			if tt.name == "rx-only" {
				wantResets = 1
			}
			if raw != growth || total != growth || resets != wantResets {
				t.Fatalf("прирост %d, история %d, итог %d, сбросов %d", growth, raw, total, resets)
			}
			t.Logf("Прирост TX %d, traffic_raw %d, tx_total %d, сбросов %d", growth, raw, total, resets)
		})
	}
}
