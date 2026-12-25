package web

import (
	"context"
	"fmt"
	"sort"
	"time"

	"github.com/poznik/awgdash-pub/internal/store"
	"github.com/poznik/awgdash-pub/internal/traffic"
)

type trafficReplayCounts struct{ Warning, Short, Daily, Pause int }

func (c trafficReplayCounts) String() string {
	return fmt.Sprintf("предупреждение: %d · короткое замедление: %d · суточное: %d · пауза: %d", c.Warning, c.Short, c.Daily, c.Pause)
}

// Read-only counterfactual, not live state or a production history export. Positive
// accepted deltas only; infer neither continuity nor inactivity from missing rows.
func (s *Server) trafficReplayPreview(ctx context.Context, cfg store.TrafficConfig, ch store.TrafficRuleChange) []string {
	now := time.Now().UTC()
	if cfg.Mode != "observe" && cfg.Mode != "throttle" {
		return []string{"Локальный прогноз недоступен: наблюдение сейчас выключено. Настройки можно сохранить без исторической проверки."}
	}
	candidates, err := s.Hub.Store.TrafficCandidates(ctx, now)
	if err != nil {
		return []string{"Локальный прогноз недоступен: не удалось прочитать состав наблюдения."}
	}
	eligible := map[string]store.TrafficCandidate{}
	ownerBudget := ch.Scope == "budget"
	var budgetOwner int64
	if ownerBudget {
		budgetOwner = ch.ID
	}
	var subjects []store.TrafficCandidate
	for _, v := range candidates {
		if !v.Fresh || (ch.Scope == "device" && v.DeviceID != ch.ID) || ((ch.Scope == "user" || ownerBudget) && v.UserID != ch.ID) {
			continue
		}
		if ownerBudget && cfg.BudgetExcluded[v.DeviceID] {
			continue
		}
		eligible[v.Identity] = v
		subjects = append(subjects, v)
	}
	if len(eligible) == 0 {
		return []string{"Локальный прогноз недоступен: нет свежих подтверждённых профилей в этой области."}
	}
	const limit = 50_000
	points, err := s.Hub.Store.TrafficReplayPoints(ctx, now.Add(-24*time.Hour), now, subjects, budgetOwner, limit+1)
	if err != nil || len(points) > limit {
		return []string{"Локальный прогноз недоступен: не удалось прочитать все точки за сутки в пределах лимита."}
	}
	groups := map[string][]traffic.Point{}
	first, last := now, time.Time{}
	for _, p := range points {
		key := p.Identity
		if ownerBudget {
			key = "budget"
		}
		groups[key] = append(groups[key], traffic.Point{At: p.At, Bytes: p.Bytes})
		if p.At.Before(first) {
			first = p.At
		}
		if p.At.After(last) {
			last = p.At
		}
	}
	if len(groups) == 0 {
		return []string{"Локальный прогноз недоступен: нет подтверждённых ненулевых точек за последние сутки. Это не означает, что расход был нулевым."}
	}
	var before, after trafficReplayCounts
	for key, rows := range groups {
		sort.Slice(rows, func(i, j int) bool { return rows[i].At.Before(rows[j].At) })
		if ownerBudget {
			if cfg.BudgetEnabled[ch.ID] {
				before.add(traffic.Resolve(cfg.Global, traffic.Overrides{}, cfg.Budget[ch.ID]).Policy, rows)
			}
			if ch.BudgetEnabled != nil && *ch.BudgetEnabled {
				after.add(traffic.Resolve(cfg.Global, traffic.Overrides{}, *ch.Overrides).Policy, rows)
			}
			continue
		}
		v := eligible[key]
		base, user, device := cfg.Global, cfg.User[v.UserID], cfg.Device[v.DeviceID]
		before.add(traffic.Resolve(base, user, device).Policy, rows)
		switch ch.Scope {
		case "user":
			user = *ch.Overrides
		case "device":
			device = *ch.Overrides
		default:
			base = *ch.Global
		}
		if ch.Mode == nil || *ch.Mode == "observe" || *ch.Mode == "throttle" {
			after.add(traffic.Resolve(base, user, device).Policy, rows)
		}
	}
	label := "профилей"
	if ownerBudget {
		label = "бюджетов"
	}
	lines := []string{
		fmt.Sprintf("Локальные точки за последние 24 часа: %d %s с подтверждённым ненулевым расходом; крайние точки %s–%s по времени панели.", len(groups), label, first.In(s.TZ).Format("02.01 15:04"), last.In(s.TZ).Format("02.01 15:04")),
		"Текущие правила · " + before.String(),
		"Предложенные правила · " + after.String(),
		"Это нижняя оценка по фактическим меткам принятых замеров (обычно ~15 секунд), не полная история хаба. Считается число профилей, пересёкших порог хотя бы раз. Пропуски не считаются нулевым расходом. Аномалия, старые состояния, временные исключения и влияние изменения правил на действующие меры не моделируются.",
	}
	if !ownerBudget {
		lines = append(lines, "Показаны только индивидуальные правила; общий бюджет оценивается отдельно в карточке бюджета.")
	}
	return lines
}

func (c *trafficReplayCounts) add(policy traffic.Policy, points []traffic.Point) {
	var state traffic.State
	sizes := [...]time.Duration{15 * time.Minute, time.Hour, 2 * time.Hour, 24 * time.Hour}
	var positions [4]int
	var sums [4]uint64
	seen := map[string]bool{}
	for i := 0; i < len(points); {
		at := points[i].At
		j := i
		for j < len(points) && points[j].At.Equal(at) {
			for k := range sums {
				sums[k] += points[j].Bytes
			}
			j++
		}
		for k, size := range sizes {
			for positions[k] < j && !points[positions[k]].At.After(at.Add(-size)) {
				sums[k] -= points[positions[k]].Bytes
				positions[k]++
			}
		}
		snapshot := traffic.Snapshot{Usage: traffic.Usage{M15: sums[0], M60: sums[1], M120: sums[2], H24: sums[3]}}
		d := traffic.Evaluate(policy, state, traffic.Input{Snapshot: &snapshot, Now: at, Fresh: true, Eligible: true, Location: time.UTC})
		state = d.State
		for _, reason := range d.Crossings {
			seen[reason] = true
		}
		i = j
	}
	if seen[traffic.ReasonWarn] {
		c.Warning++
	}
	if seen[traffic.ReasonShort] {
		c.Short++
	}
	if seen[traffic.ReasonLong] {
		c.Daily++
	}
	if seen[traffic.ReasonPause] {
		c.Pause++
	}
}
