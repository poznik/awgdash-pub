package traffic

import (
	"reflect"
	"testing"
	"time"
)

func TestPolicyFieldInheritance(t *testing.T) {
	global := DefaultPolicy()
	fiftyFive := uint64(55) * GB
	three := 3
	off := false
	got := Resolve(global, Overrides{LongEnter: &fiftyFive}, Overrides{LongUp: &three, PauseEnabled: &off})
	if got.LongEnter != 55*GB || got.LongUp != 3 || got.PauseEnabled || got.Sources["long_enter"] != "user" || got.Sources["long_up"] != "device" || got.Sources["short_up"] != "global" {
		t.Fatalf("%+v", got)
	}
	if got.LongDown != global.LongDown {
		t.Fatal("unrelated field did not inherit")
	}
	if got := Resolve(global, Overrides{}, Overrides{}); got.LongEnter != 40*GB {
		t.Fatal("reset did not inherit")
	}
	if err := global.Validate(); err != nil {
		t.Fatal(err)
	}
	global.LongExit = global.LongEnter
	if err := global.Validate(); err == nil {
		t.Fatal("invalid exit accepted")
	}
}

func TestRollingBoundaries(t *testing.T) {
	now := time.Date(2026, 12, 17, 0, 5, 0, 0, time.UTC)
	for _, c := range []struct {
		bytes   uint64
		warning bool
	}{
		{5*GB - 1, false}, {5 * GB, true}, {5*GB + 1, true},
	} {
		in := Input{Now: now, Eligible: true, Fresh: true, Points: []Point{{now.Add(-15 * time.Minute), 1}, {now.Add(time.Nanosecond), 88 * GB}, {now.Add(-time.Minute), c.bytes}}}
		d := Evaluate(DefaultPolicy(), State{}, in)
		if d.Usage.M15 != c.bytes || d.Usage.Today != c.bytes || d.Warning != c.warning {
			t.Fatalf("%+v", d)
		}
	}
}

func TestShortHoldAndRecovery(t *testing.T) {
	p := DefaultPolicy()
	start := time.Unix(100_000, 0)
	in := Input{Now: start, Eligible: true, Fresh: true, Points: []Point{{start, 10 * GB}}}
	a := Evaluate(p, State{}, in)
	if a.Action != (Action{Down: 10, Up: 2}) || !a.ReviewAt.Equal(start.Add(time.Hour)) {
		t.Fatalf("%+v", a)
	}
	in.Now = start.Add(time.Minute)
	b := Evaluate(p, a.State, in)
	if len(b.Crossings) != 0 || b.State.ShortUntil != a.State.ShortUntil {
		t.Fatalf("%+v", b)
	}
	in.Now = start.Add(time.Hour)
	in.Points = []Point{{in.Now, 10 * GB}}
	c := Evaluate(p, b.State, in)
	if c.Action != (Action{}) || len(c.Crossings) != 0 {
		t.Fatalf("sustained group rearmed: %+v", c)
	}
	in.Now = start.Add(2 * time.Hour)
	in.Points = nil
	d := Evaluate(p, c.State, in)
	in.Now = in.Now.Add(time.Second)
	in.Points = []Point{{in.Now, 10 * GB}}
	e := Evaluate(p, d.State, in)
	if e.Action.Down != 10 {
		t.Fatalf("clear did not rearm: %+v", e)
	}
}

func TestPauseToDailyAndStrictExit(t *testing.T) {
	now := time.Unix(900_000, 0)
	p := DefaultPolicy()
	t0 := now.Add(-23 * time.Hour)
	in := Input{Now: now, Eligible: true, Fresh: true, Points: []Point{{t0, 25 * GB}, {t0.Add(time.Hour), 20 * GB}, {now, 35 * GB}}}
	a := Evaluate(p, State{}, in)
	if !a.Action.Pause || !a.ReviewAt.Equal(t0.Add(24*time.Hour)) {
		t.Fatalf("%+v", a)
	}
	in.Now = t0.Add(24 * time.Hour)
	b := Evaluate(p, a.State, in)
	if b.Action != (Action{Down: 5, Up: 1}) {
		t.Fatalf("%+v", b)
	}
	in.Now = in.Now.Add(time.Hour)
	c := Evaluate(p, b.State, in)
	if c.Action.Down != 5 {
		t.Fatalf("exactly 35 GB must stay active: %+v", c)
	}
	in.Now = now.Add(24 * time.Hour)
	d := Evaluate(p, c.State, in)
	if d.Action != (Action{}) {
		t.Fatalf("%+v", d)
	}
}

func TestStricterAndStaleCannotCreateTransition(t *testing.T) {
	now := time.Unix(800_000, 0)
	p := DefaultPolicy()
	in := Input{Now: now, Eligible: true, Fresh: true, Points: []Point{{now.Add(-3 * time.Hour), 39 * GB}}}
	a := Evaluate(p, State{}, in)
	p.LongEnter = 38 * GB
	in.Now = now.Add(time.Second)
	b := Evaluate(p, a.State, in)
	if b.Action != (Action{}) || len(b.Crossings) != 0 {
		t.Fatalf("retroactive: %+v", b)
	}
	in.Fresh = false
	in.Points = []Point{{now, 81 * GB}}
	c := Evaluate(p, b.State, in)
	if c.Action != (Action{}) || !reflect.DeepEqual(c.Reasons, []string{ReasonStale}) {
		t.Fatalf("%+v", c)
	}
}

func TestAnomalyIsOnlyWarning(t *testing.T) {
	p := DefaultPolicy()
	now := time.Date(2026, 12, 17, 18, 0, 0, 0, time.FixedZone("UTC+4", 4*3600))
	in := Input{Now: now, Eligible: true, Fresh: true, Location: now.Location(), Points: []Point{{now.Add(-3 * time.Hour), 11 * GB}}}
	for i := 1; i <= 7; i++ {
		in.Days = append(in.Days, Day{now.AddDate(0, 0, -i), GB, true})
	}
	a := Evaluate(p, State{}, in)
	if !a.Anomaly || a.Action != (Action{}) {
		t.Fatalf("%+v", a)
	}
	in.Now = in.Now.Add(time.Minute)
	if b := Evaluate(p, a.State, in); b.Anomaly {
		t.Fatal("same day duplicate")
	}
}

func TestSnapshotMatchesPointEvaluationAndStaleRateDoesNotStrengthen(t *testing.T) {
	now := time.Unix(700000, 0)
	p := DefaultPolicy()
	point := Point{now.Add(-3 * time.Hour), 42 * GB}
	input := Input{Now: now, Eligible: true, Fresh: true, Points: []Point{point}}
	want := Evaluate(p, State{}, input)
	input.Points = nil
	input.Snapshot = &Snapshot{Usage: want.Usage, LongReleaseAt: point.At.Add(24 * time.Hour)}
	got := Evaluate(p, State{}, input)
	if !reflect.DeepEqual(want, got) {
		t.Fatalf("raw vs snapshot: %+v / %+v", want, got)
	}
	input.Fresh = false
	p.LongDown = 1
	if after := Evaluate(p, got.State, input); after.Action.Down != want.Action.Down {
		t.Fatalf("stale counters strengthened action: %+v", after)
	}
}

func TestTighteningCountsNewBytesDuringSustainedTraffic(t *testing.T) {
	now := time.Unix(900000, 0)
	p := DefaultPolicy()
	in := Input{Now: now, Fresh: true, Eligible: true, Points: []Point{{now, 39 * GB}}}
	a := Evaluate(p, State{}, in)
	p.LongEnter = 38 * GB
	in.Now = now.Add(time.Second)
	in.Points = append(in.Points, Point{in.Now, 1 * GB}) // exact rule epoch does not count
	b := Evaluate(p, a.State, in)
	if b.State.LongActive || !b.State.Starts.Long.Equal(in.Now) {
		t.Fatalf("retroactive or missing epoch: %+v", b)
	}
	epoch := in.Now
	in.Now = in.Now.Add(time.Second)
	in.Points = append(in.Points, Point{in.Now, 38*GB - 1})
	c := Evaluate(p, b.State, in)
	if c.State.LongActive {
		t.Fatalf("below threshold: %+v", c)
	}
	in.Now = in.Now.Add(time.Second)
	in.Snapshot = &Snapshot{Usage: Usage{H24: 78 * GB}}
	in.UsageSince = func(cut time.Time) Usage {
		if !cut.Equal(epoch) {
			t.Fatalf("wrong cutoff: %v", cut)
		}
		return Usage{H24: 38 * GB}
	}
	in.ReleaseSince = func(cut time.Time, n uint64) time.Time {
		if !cut.Equal(epoch) || n != 35*GB {
			t.Fatalf("wrong release cutoff: %v/%v", cut, n)
		}
		return in.Now.Add(24 * time.Hour)
	}
	in.Points = nil
	d := Evaluate(p, c.State, in)
	if !d.State.LongActive || !d.State.LongActiveStart.Equal(epoch) || d.Action.Down != 5 || d.ReviewAt.IsZero() {
		t.Fatalf("new traffic did not trigger: %+v", d)
	}
}

func TestTighteningPreservesExistingHold(t *testing.T) {
	now := time.Unix(900000, 0)
	p := DefaultPolicy()
	in := Input{Now: now, Fresh: true, Eligible: true, Points: []Point{{now.Add(-3 * time.Hour), 41 * GB}}}
	a := Evaluate(p, State{}, in)
	p.LongEnter = 39 * GB
	in.Now = in.Now.Add(time.Second)
	b := Evaluate(p, a.State, in)
	if !b.State.LongActive || !b.State.LongActiveStart.IsZero() || b.State.Starts.Long.IsZero() {
		t.Fatalf("existing hold lost its original window: %+v", b)
	}
}
