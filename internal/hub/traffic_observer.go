package hub

import (
	"context"
	"fmt"
	"slices"
	"time"

	"github.com/poznik/awgdash-pub/internal/store"
	"github.com/poznik/awgdash-pub/internal/traffic"
)

const trafficBatch = 4096
const trafficWarmup = 25 * time.Hour

type trafficKey struct {
	device, owner int64
	identity      string
	excluded      bool
}

type trafficObserver struct {
	since      int64
	cursor     int64
	from       time.Time
	points     map[trafficKey]*trafficSeries
	dayFetched time.Time
	days       map[trafficKey][]traffic.Day
}

func (o *trafficObserver) series(k trafficKey) *trafficSeries {
	if s := o.points[k]; s != nil {
		return s
	}
	s := new(trafficSeries)
	o.points[k] = s
	return s
}

func (h *Hub) observeTraffic(ctx context.Context) error {
	h.speedMu.Lock()
	defer h.speedMu.Unlock()
	if err := h.observeTrafficAt(ctx, time.Now().UTC()); err != nil {
		return err
	}
	return h.syncSpeedLocked(ctx, nil)
}

// Результат расчёта сохраняется до отправки. Цикл и внеочередная
// проверка после правок сериализованы speedMu.
func (h *Hub) observeTrafficAt(ctx context.Context, now time.Time) error {
	if h.Cfg.ServerSlug != "edge" {
		return nil
	}
	cfg, err := h.Store.TrafficConfig(ctx)
	if err != nil {
		return err
	}
	if cfg.Mode != "observe" && cfg.Mode != "throttle" {
		h.trafficObserver = nil
		return nil
	}
	if cfg.Mode == "throttle" && cfg.SpeedSince <= 0 {
		return fmt.Errorf("нет начала рабочего сеанса")
	}
	if h.trafficObserver == nil || h.trafficObserver.since != cfg.SpeedSince {
		from := now.Add(-trafficWarmup)
		if start := time.Unix(0, cfg.SpeedSince); start.After(from) {
			from = start
		}
		h.trafficObserver = &trafficObserver{since: cfg.SpeedSince, from: from, points: make(map[trafficKey]*trafficSeries)}
	}
	o := h.trafficObserver
	from := now.Add(-trafficWarmup)
	if from.After(o.from) {
		o.from = from
	}
	// Fixed work limit leaves the HTTP server responsive during restart catchup.
	// Until caught up there is intentionally no current evaluation.
	for batch := 0; ; batch++ {
		if batch == 24 {
			return nil
		}
		rows, e := h.Store.TrafficPointsAfter(ctx, o.cursor, o.from, now, trafficBatch)
		if e != nil {
			return e
		}
		for _, p := range rows {
			k := trafficKey{device: p.DeviceID, owner: p.UserID, identity: p.Identity, excluded: !p.Budget}
			o.series(k).append(traffic.Point{At: p.At, Bytes: p.Bytes})
			o.cursor = p.ID
		}
		if len(rows) < trafficBatch {
			break
		}
	}
	windows := make(map[trafficKey]trafficWindow, len(o.points))
	for k, s := range o.points {
		s.prune(o.from)
		if len(s.blocks) == 0 {
			delete(o.points, k)
			continue
		}
		if !k.excluded && cfg.BudgetEnabled[k.owner] {
			owner := trafficKey{owner: k.owner}
			windows[owner] = append(windows[owner], s)
		}
		k.excluded = false
		windows[k] = append(windows[k], s)
	}

	all, err := h.Store.TrafficCandidates(ctx, now)
	if err != nil {
		return err
	}
	old, err := h.Store.TrafficDecisions(ctx)
	if err != nil {
		return err
	}
	loc, err := time.LoadLocation(h.Cfg.TZ)
	if err != nil {
		loc = time.UTC
	}
	type scopeKey struct {
		scope string
		id    int64
	}
	before := map[scopeKey]store.TrafficObservation{}
	for _, row := range old {
		before[scopeKey{row.Scope, row.ID}] = row
	}
	budgets := map[int64]traffic.Decision{}
	budgetFresh := map[int64]bool{}
	budgetInterfaces := map[int64]int64{}
	for _, d := range all {
		if cfg.Unlimited[d.UserID] || !cfg.BudgetEnabled[d.UserID] || cfg.BudgetExcluded[d.DeviceID] {
			continue
		}
		fresh, seen := budgetFresh[d.UserID]
		budgetFresh[d.UserID] = d.Fresh && (!seen || fresh)
		budgetInterfaces[d.UserID] = d.InterfaceID
	}

	next := make([]store.TrafficObservation, 0, len(all)+len(budgetFresh))
	push := func(row store.TrafficObservation) {
		k := scopeKey{row.Scope, row.ID}
		prior, exists := before[k]
		row.Transition = len(row.Decision.Crossings) > 0 || (!exists && (row.Decision.Action != (traffic.Action{}) || row.Quality != "")) ||
			(exists && (prior.Identity != row.Identity || prior.Decision.Action != row.Decision.Action || prior.Eligible != row.Eligible ||
				prior.Quality != row.Quality || !slices.Equal(prior.Decision.Reasons, row.Decision.Reasons)))
		next = append(next, row)
		delete(before, k)
	}

	evaluate := func(policy traffic.Policy, k trafficKey, prior traffic.State, fresh bool, days []traffic.Day) traffic.Decision {
		series := windows[k]
		return traffic.Evaluate(policy, prior, traffic.Input{
			SpeedOnly: cfg.Mode == "throttle",
			Now:       now, Location: loc, Eligible: true, Fresh: fresh, Days: days,
			UsageSince:   func(since time.Time) traffic.Usage { return series.usageSince(now, loc, since) },
			ReleaseSince: func(since time.Time, limit uint64) time.Time { return series.releaseSince(now, since, limit) },
			Snapshot:     &traffic.Snapshot{Usage: series.usageSince(now, loc, time.Time{})},
		})
	}
	for owner, fresh := range budgetFresh {
		identity := fmt.Sprintf("owner:%d", owner)
		policy := traffic.Resolve(cfg.Global, traffic.Overrides{}, cfg.Budget[owner]).Policy
		prior := before[scopeKey{"budget", owner}].Decision.State
		days, dayErr := o.trafficDays(ctx, h.Store, 0, owner, "", now, loc)
		if dayErr != nil {
			return dayErr
		}
		decision := evaluate(policy, trafficKey{owner: owner}, prior, fresh, days)
		budgets[owner] = decision
		push(store.TrafficObservation{Scope: "budget", ID: owner, UserID: owner, InterfaceID: budgetInterfaces[owner], Identity: identity,
			At: now, Eligible: true, Decision: decision})
	}

	var clear int64
	for _, d := range all {
		p := traffic.Resolve(cfg.Global, cfg.User[d.UserID], cfg.Device[d.DeviceID]).Policy
		previous := before[scopeKey{"device", d.DeviceID}]
		var prior traffic.State
		if previous.Identity == d.Identity {
			prior = previous.Decision.State
		}
		days, dayErr := o.trafficDays(ctx, h.Store, d.DeviceID, d.UserID, d.Identity, now, loc)
		if dayErr != nil {
			return dayErr
		}
		decision := evaluate(p, trafficKey{device: d.DeviceID, owner: d.UserID, identity: d.Identity}, prior, d.Fresh, days)
		if cfg.Unlimited[d.UserID] {
			// Сохраняем измерения, но не продолжаем прежнюю ступень ограничения.
			push(store.TrafficObservation{Scope: "device", ID: d.DeviceID, UserID: d.UserID, InterfaceID: d.InterfaceID, Identity: d.Identity,
				At: now, Eligible: true, Quality: d.Quality, Decision: traffic.Decision{Usage: decision.Usage}})
			continue
		}
		budget := budgets[d.UserID]
		if cfg.BudgetExcluded[d.DeviceID] {
			budget = traffic.Decision{}
		}
		x := cfg.Exemptions[d.DeviceID]
		exemption := x.UntilClear || x.Until.After(now)
		if x.UntilClear && d.Fresh && decision.Action == (traffic.Action{}) &&
			(!x.IncludeBudget || (budgetFresh[d.UserID] || !cfg.BudgetEnabled[d.UserID] || cfg.BudgetExcluded[d.DeviceID]) && budget.Action == (traffic.Action{})) &&
			decision.Usage.M15 < p.Short15 && decision.Usage.M60 < p.Short60 && decision.Usage.M120 < p.Short120 && decision.Usage.H24 < p.LongEnter {
			exemption = false
			if clear == 0 {
				clear = d.DeviceID
			}
		}
		decision = trafficDeviceDecision(decision, budget, exemption, x.IncludeBudget, x.Until)
		push(store.TrafficObservation{Scope: "device", ID: d.DeviceID, UserID: d.UserID, InterfaceID: d.InterfaceID, Identity: d.Identity, At: now,
			Eligible: true, Quality: d.Quality, Decision: decision})
	}
	// Retire old rows on transfers out of scope, disablement or expiry. Never
	// mutate the profile, even when a hypothetical action would have expired.
	for _, row := range before {
		if !row.Eligible {
			continue
		}
		row.At = now
		row.Eligible = false
		row.Transition = true
		row.Quality = ""
		// Между отвязкой старого ключа и снимком нового пир исчезает.
		// Прогноз скрываем, срок и пересечения оставляем для прежней
		// привязки. Смена владельца меняет Identity, поэтому долг не перейдёт.
		row.Decision = traffic.Decision{State: row.Decision.State, Reasons: []string{traffic.ReasonIneligible}}
		next = append(next, row)
	}
	if err = h.Store.SaveTrafficObservations(ctx, cfg.Version, next); err != nil {
		return err
	}
	if clear != 0 {
		// Optimistic rule version means a concurrent administrator edit wins.
		return h.Store.UpdateTrafficRules(ctx, cfg.Version, store.TrafficRuleChange{Scope: "device", ID: clear, Exemption: &store.TrafficExemption{}}, "observer")
	}
	return nil
}

func trafficDeviceDecision(d, b traffic.Decision, exempt, includeBudget bool, until time.Time) traffic.Decision {
	if exempt {
		d.Action = traffic.Action{}
		d.Reasons = []string{traffic.ReasonExempt}
		d.Crossings = nil
		d.Warning = false
		d.Anomaly = false
		d.ReviewAt = until
		if includeBudget {
			b = traffic.Decision{}
		}
	}
	combined := traffic.Compose(d.Action, b.Action)
	if combined != d.Action && b.Action.Down > 0 {
		d.Cause = b.Cause
		d.Cause.Budget = true
	}
	d.Action = combined
	for _, reason := range b.Reasons {
		if !slices.Contains(d.Reasons, "budget:"+reason) {
			d.Reasons = append(d.Reasons, "budget:"+reason)
		}
	}
	if !b.ReviewAt.IsZero() && (d.ReviewAt.IsZero() || b.ReviewAt.Before(d.ReviewAt)) {
		d.ReviewAt = b.ReviewAt
	}
	return d
}
func (o *trafficObserver) trafficDays(ctx context.Context, st *store.Store, device, owner int64, identity string, now time.Time, loc *time.Location) ([]traffic.Day, error) {
	if o.dayFetched.IsZero() || now.Sub(o.dayFetched) >= time.Minute || now.In(loc).Format(time.DateOnly) != o.dayFetched.In(loc).Format(time.DateOnly) {
		t := now.In(loc)
		today := time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, loc)
		days, err := st.TrafficDays(ctx, today.AddDate(0, 0, -28), today)
		if err != nil {
			return nil, err
		}
		o.days = map[trafficKey][]traffic.Day{}
		ownerDays := map[trafficKey]map[string]traffic.Day{}
		for _, row := range days {
			k := trafficKey{device: row.DeviceID, owner: row.UserID, identity: row.Identity}
			o.days[k] = append(o.days[k], traffic.Day{Date: row.At, Bytes: row.Bytes, Complete: row.Complete})
			bucket := row.At.In(loc).Format(time.DateOnly)
			ownerKey := trafficKey{owner: row.UserID}
			if ownerDays[ownerKey] == nil {
				ownerDays[ownerKey] = map[string]traffic.Day{}
			}
			day, ok := ownerDays[ownerKey][bucket]
			// A member with no included coverage cannot make an incomplete
			// cohort look complete. Such days are conservative exclusions.
			if !ok {
				day = traffic.Day{Date: row.At, Complete: true}
			}
			if row.BudgetBytes > ^uint64(0)-day.Bytes {
				day.Bytes = ^uint64(0)
			} else {
				day.Bytes += row.BudgetBytes
			}
			day.Complete = day.Complete && row.BudgetComplete
			ownerDays[ownerKey][bucket] = day
		}
		for k, group := range ownerDays {
			for _, d := range group {
				o.days[k] = append(o.days[k], d)
			}
		}
		o.dayFetched = now
	}
	return o.days[trafficKey{device: device, owner: owner, identity: identity}], nil
}
