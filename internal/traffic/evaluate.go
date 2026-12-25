package traffic

import (
	"math"
	"sort"
	"time"
)

type Point struct {
	At    time.Time
	Bytes uint64
}
type Day struct {
	Date     time.Time
	Bytes    uint64
	Complete bool
}
type Usage struct{ M15, M60, M120, H24, Today uint64 }
type Action struct {
	Pause    bool
	Down, Up int
}

func Compose(actions ...Action) (out Action) {
	for _, a := range actions {
		if a.Pause {
			return Action{Pause: true}
		}
		if a.Down > 0 && (out.Down == 0 || a.Down < out.Down) {
			out.Down = a.Down
		}
		if a.Up > 0 && (out.Up == 0 || a.Up < out.Up) {
			out.Up = a.Up
		}
	}
	return out
}

const (
	ReasonWarn       = "burst_warning"
	ReasonShort      = "short_throttle"
	ReasonLong       = "daily_throttle"
	ReasonPause      = "daily_pause"
	ReasonAnomaly    = "relative_anomaly"
	ReasonStale      = "stale_data"
	ReasonExempt     = "manual_exception"
	ReasonIneligible = "ineligible"
	ReasonInvalid    = "invalid_policy"
)

type RuleStarts struct{ Warn, Short, Long, Pause time.Time }

// SpeedCause фиксирует именно расход при пересечении порога.
// Окно может опустеть до очередного подтверждения в ядре.
type SpeedCause struct {
	Bytes   uint64
	Minutes int
	Until   int64
	Exit    uint64
	Budget  bool
}

type State struct {
	ShortBytes, LongBytes                        uint64
	ShortWindow                                  int
	Starts                                       RuleStarts
	LongActiveStart, PauseActiveStart            time.Time
	At                                           time.Time
	Policy                                       Policy
	WarnAbove, ShortAbove, LongAbove, PauseAbove bool
	LongActive, PauseActive                      bool
	ShortUntil                                   time.Time
	AnomalyDate                                  string
}
type Snapshot struct {
	Usage                         Usage
	LongReleaseAt, PauseReleaseAt time.Time
}

type Input struct {
	SpeedOnly bool // фиксировать кандидата на паузу без остановки трафика
	// Snapshot replaces point aggregation when supplied; zero release times mean unavailable.
	Snapshot *Snapshot
	// UsageSince restricts each window to (since, Now].
	UsageSince func(since time.Time) Usage
	// ReleaseSince forecasts strict 24h recovery using the same restricted points.
	ReleaseSince                   func(since time.Time, exitBytes uint64) time.Time
	Now                            time.Time
	Points                         []Point
	Fresh, Eligible, Exempt, Reset bool
	Location                       *time.Location
	Days                           []Day
}
type Decision struct {
	Cause              SpeedCause
	State              State
	Usage              Usage
	Action             Action
	Reasons, Crossings []string
	ReviewAt           time.Time
	Warning, Anomaly   bool
}

func add(a, b uint64) uint64 {
	if b > math.MaxUint64-a {
		return math.MaxUint64
	}
	return a + b
}
func endIfNoTraffic(points []Point, now, since time.Time, limit uint64) time.Time {
	left := now.Add(-24 * time.Hour)
	if since.After(left) {
		left = since
	}
	active := make([]Point, 0, len(points))
	for _, p := range points {
		if p.At.After(left) && !p.At.After(now) && p.Bytes > 0 {
			active = append(active, p)
		}
	}
	sort.Slice(active, func(i, j int) bool { return active[i].At.Before(active[j].At) })
	// Accumulate backwards without subtracting saturated sums.
	var n uint64
	for i := len(active) - 1; i >= 0; i-- {
		n = add(n, active[i].Bytes)
		if n >= limit {
			return active[i].At.Add(24 * time.Hour)
		}
	}
	return time.Time{}
}
func median(days []Day, midnight time.Time) uint64 {
	from := midnight.AddDate(0, 0, -28)
	seen := map[string]bool{}
	values := make([]uint64, 0, 28)
	for _, d := range days {
		local := d.Date.In(midnight.Location())
		date := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, midnight.Location())
		key := date.Format(time.DateOnly)
		if d.Complete && d.Bytes >= 100_000_000 && !date.Before(from) && date.Before(midnight) && !seen[key] {
			values = append(values, d.Bytes)
			seen[key] = true
		}
	}
	if len(values) < 7 {
		return 0
	}
	sort.Slice(values, func(i, j int) bool { return values[i] < values[j] })
	m := len(values) / 2
	if len(values)%2 == 1 {
		return values[m]
	}
	return values[m-1] + (values[m]-values[m-1])/2
}

func Evaluate(p Policy, s State, in Input) Decision {
	if in.Reset {
		s = State{}
	}
	now := in.Now
	loc := in.Location
	if loc == nil {
		loc = time.UTC
	}
	today := now.In(loc)
	midnight := time.Date(today.Year(), today.Month(), today.Day(), 0, 0, 0, 0, loc)
	min15, min60, min120, min24 := now.Add(-15*time.Minute), now.Add(-time.Hour), now.Add(-2*time.Hour), now.Add(-24*time.Hour)
	calc := func(since time.Time) (u Usage) {
		for _, point := range in.Points {
			if !point.At.After(since) || point.At.After(now) {
				continue
			}
			if !point.At.Before(midnight) {
				u.Today = add(u.Today, point.Bytes)
			}
			if point.At.After(min24) {
				u.H24 = add(u.H24, point.Bytes)
			}
			if point.At.After(min120) {
				u.M120 = add(u.M120, point.Bytes)
			}
			if point.At.After(min60) {
				u.M60 = add(u.M60, point.Bytes)
			}
			if point.At.After(min15) {
				u.M15 = add(u.M15, point.Bytes)
			}
		}
		return u
	}
	var u Usage
	if in.Snapshot != nil {
		u = in.Snapshot.Usage
	} else {
		u = calc(time.Time{})
	}
	result := Decision{Usage: u, State: s}
	if !in.Eligible {
		result.State = State{}
		result.Reasons = []string{ReasonIneligible}
		return result
	}
	if p.Validate() != nil {
		result.Reasons = []string{ReasonInvalid}
		return result
	}
	if now.Before(s.At) {
		result.Reasons = []string{ReasonStale}
		return result
	}
	fresh := in.Fresh
	prev := s.Policy
	changed := !s.At.IsZero() && prev.Validate() == nil && p != prev

	if fresh && changed {
		if p.WarnEnabled && (!prev.WarnEnabled || p.Warn15 < prev.Warn15 || p.Warn60 < prev.Warn60) {
			s.Starts.Warn = now
			s.WarnAbove = false
		}
		if p.ShortEnabled && (!prev.ShortEnabled || p.Short15 < prev.Short15 || p.Short60 < prev.Short60 || p.Short120 < prev.Short120) {
			s.Starts.Short = now
			s.ShortAbove = s.ShortUntil.After(now)
		}
		if p.LongEnabled && (!prev.LongEnabled || p.LongEnter < prev.LongEnter) {
			s.Starts.Long = now
			s.LongAbove = false
		}
		if p.PauseEnabled && (!prev.PauseEnabled || p.PauseEnter < prev.PauseEnter) {
			s.Starts.Pause = now
			s.PauseAbove = false
		}
	}
	// Tightening starts a fresh counter only for the affected rule.
	// Existing holds retain the usage scope in which they began.
	slices := map[time.Time]Usage{}
	scope := func(since time.Time, window time.Duration) Usage {
		if since.IsZero() || !since.After(now.Add(-window)) {
			return u
		}
		if v, ok := slices[since]; ok {
			return v
		}
		var v Usage
		if in.UsageSince != nil {
			v = in.UsageSince(since)
		} else {
			v = calc(since)
		}
		slices[since] = v
		return v
	}
	wu, su, lu, pu := scope(s.Starts.Warn, time.Hour), scope(s.Starts.Short, 2*time.Hour), scope(s.Starts.Long, 24*time.Hour), scope(s.Starts.Pause, 24*time.Hour)
	warn := p.WarnEnabled && (wu.M15 >= p.Warn15 || wu.M60 >= p.Warn60)
	short := p.ShortEnabled && (su.M15 >= p.Short15 || su.M60 >= p.Short60 || su.M120 >= p.Short120)
	long := p.LongEnabled && lu.H24 >= p.LongEnter
	pause := p.PauseEnabled && pu.H24 >= p.PauseEnter
	if !p.ShortEnabled || !s.ShortUntil.After(now) {
		s.ShortUntil = time.Time{}
		s.ShortBytes, s.ShortWindow = 0, 0
	}
	if !p.LongEnabled || scope(s.LongActiveStart, 24*time.Hour).H24 < p.LongExit {
		s.LongActive = false
		s.LongBytes = 0
		s.LongActiveStart = time.Time{}
	}
	if !p.PauseEnabled || scope(s.PauseActiveStart, 24*time.Hour).H24 < p.PauseExit {
		s.PauseActive = false
		s.PauseActiveStart = time.Time{}
	}
	crossing := func(reason string) { result.Crossings = append(result.Crossings, reason) }
	if fresh {
		if warn && !s.WarnAbove {
			crossing(ReasonWarn)
			result.Warning = true
		}
		if short && !s.ShortAbove && s.ShortUntil.IsZero() {
			crossing(ReasonShort)
			switch {
			case su.M15 >= p.Short15:
				s.ShortBytes, s.ShortWindow = su.M15, 15
			case su.M60 >= p.Short60:
				s.ShortBytes, s.ShortWindow = su.M60, 60
			default:
				s.ShortBytes, s.ShortWindow = su.M120, 120
			}
			s.ShortUntil = now.Add(time.Duration(p.ShortMinutes) * time.Minute)
		}
		if long && !s.LongAbove && !s.LongActive {
			crossing(ReasonLong)
			s.LongBytes = lu.H24
			s.LongActive = true
			s.LongActiveStart = s.Starts.Long
		}
		if pause && !s.PauseAbove && !s.PauseActive {
			crossing(ReasonPause)
			s.PauseActive = true
			s.PauseActiveStart = s.Starts.Pause
		}
		s.WarnAbove = warn
		// Short group must be clear after the hold expires before re-arming.
		s.ShortAbove = short || !s.ShortUntil.IsZero()
		s.LongAbove, s.PauseAbove = long, pause
		day := today.Format(time.DateOnly)
		if p.AnomalyEnabled && s.AnomalyDate != day && u.Today >= p.AnomalyMin {
			m := median(in.Days, midnight)
			if m > 0 && u.Today/uint64(p.AnomalyFactor) >= m {
				s.AnomalyDate = day
				crossing(ReasonAnomaly)
				result.Anomaly = true
			}
		}
	} else {
		// Keep the last verified crossing latches across the gap.
		result.Reasons = append(result.Reasons, ReasonStale)
	}
	// Config updates are latched only with fresh data.
	if fresh {
		s.Policy = p
	}
	s.At = now
	result.State = s
	if in.Exempt {
		result.Reasons = append(result.Reasons, ReasonExempt)
		result.Crossings = nil
		result.Warning = false
		result.Anomaly = false
		return result
	}
	var actions []Action
	rate := func(next, old int) int {
		if !fresh && old > 0 && next < old {
			return old
		}
		return next
	}
	review := func(t time.Time) {
		if !t.IsZero() && (result.ReviewAt.IsZero() || t.Before(result.ReviewAt)) {
			result.ReviewAt = t
		}
	}
	release := func(since time.Time, threshold uint64, long bool) time.Time {
		if in.Snapshot == nil {
			return endIfNoTraffic(in.Points, now, since, threshold)
		}
		if in.ReleaseSince != nil {
			return in.ReleaseSince(since, threshold)
		}
		if !since.IsZero() && since.After(now.Add(-24*time.Hour)) {
			return time.Time{}
		}
		if long {
			return in.Snapshot.LongReleaseAt
		}
		return in.Snapshot.PauseReleaseAt
	}
	if !s.ShortUntil.IsZero() {
		result.Cause = SpeedCause{Bytes: s.ShortBytes, Minutes: s.ShortWindow, Until: s.ShortUntil.Unix()}
		result.Reasons = append(result.Reasons, ReasonShort)
		actions = append(actions, Action{Down: rate(p.ShortDown, prev.ShortDown), Up: rate(p.ShortUp, prev.ShortUp)})
		review(s.ShortUntil)
	}
	if s.LongActive {
		result.Cause = SpeedCause{Bytes: s.LongBytes, Minutes: 1440, Exit: p.LongExit}
		result.Reasons = append(result.Reasons, ReasonLong)
		actions = append(actions, Action{Down: rate(p.LongDown, prev.LongDown), Up: rate(p.LongUp, prev.LongUp)})
		review(release(s.LongActiveStart, p.LongExit, true))
	}
	if s.PauseActive {
		result.Reasons = append(result.Reasons, ReasonPause)
		if !in.SpeedOnly {
			actions = append(actions, Action{Pause: true})
		}
		review(release(s.PauseActiveStart, p.PauseExit, false))
	}
	result.Action = Compose(actions...)
	return result
}
