package traffic

import (
	"testing"
	"time"
)

func TestSpeedCauseAtCrossing(t *testing.T) {
	p := DefaultPolicy()
	at := time.Unix(1_000_000, 0)
	for _, tc := range []struct {
		minutes, age int
		threshold    uint64
	}{{15, 1, p.Short15}, {60, 16, p.Short60}, {120, 61, p.Short120}, {1440, 121, p.LongEnter}} {
		// Расход до начала действия правила не входит в причину ограничения.
		since := at.Add(-3 * time.Hour)
		state := State{Starts: RuleStarts{Short: since, Long: since}}
		in := Input{Now: at, Fresh: true, Eligible: true, Points: []Point{
			{since, GB}, {at.Add(-time.Duration(tc.age) * time.Minute), tc.threshold - 1}, {at, 3},
		}}
		first := Evaluate(p, state, in)
		want := SpeedCause{Bytes: tc.threshold + 2, Minutes: tc.minutes}
		if tc.minutes == 1440 {
			want.Exit = p.LongExit
		} else {
			want.Until = at.Add(time.Hour).Unix()
		}
		if first.Cause != want {
			t.Fatalf("window %d, got %+v want %+v", tc.minutes, first.Cause, want)
		}
		in.Now = at.Add(20 * time.Minute)
		in.Points = append(in.Points, Point{in.Now, GB})
		again := Evaluate(p, first.State, in)
		if again.Cause != want {
			t.Fatalf("crossing overwritten: %+v", again.Cause)
		}
		in.Now = at.Add(25 * time.Hour)
		end := Evaluate(p, again.State, in)
		if end.Cause != (SpeedCause{}) || end.State.ShortBytes != 0 || end.State.LongBytes != 0 {
			t.Fatalf("cause after release: %+v", end)
		}
	}
}
