package web

import (
	"testing"
	"time"

	"github.com/poznik/awgdash-pub/internal/traffic"
)

func TestTrafficReplayCountsKnownCrossings(t *testing.T) {
	t0 := time.Unix(1800000000, 0)
	policy := traffic.DefaultPolicy()
	var c trafficReplayCounts
	c.add(policy, []traffic.Point{
		{At: t0, Bytes: 8 * traffic.GB},
		{At: t0.Add(14 * time.Minute), Bytes: 2 * traffic.GB},
		{At: t0.Add(60 * time.Minute), Bytes: 29 * traffic.GB},
		{At: t0.Add(61 * time.Minute), Bytes: 41 * traffic.GB},
	})
	if c != (trafficReplayCounts{Warning: 1, Short: 1, Daily: 1, Pause: 1}) {
		t.Fatalf("counts: %+v", c)
	}
}

func TestTrafficReplayUsesStrictLeftEdge(t *testing.T) {
	t0 := time.Unix(1800000000, 0)
	p := traffic.DefaultPolicy()
	p.Short60 = 16 * traffic.GB
	var c trafficReplayCounts
	c.add(p, []traffic.Point{{At: t0, Bytes: 6 * traffic.GB}, {At: t0.Add(15 * time.Minute), Bytes: 4 * traffic.GB}})
	if c.Short != 0 || c.Warning != 1 {
		t.Fatalf("counts: %+v", c)
	}
}
