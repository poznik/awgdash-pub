package store

import (
	"context"
	"database/sql"
	"fmt"
	"time"
)

type TrafficDay struct {
	DeviceID, UserID         int64
	Identity                 string
	At                       time.Time
	Bytes, BudgetBytes       uint64
	Complete, BudgetComplete bool
}

func putTrafficDay(ctx context.Context, tx *sql.Tx, loc *time.Location, oldAt int64, at time.Time, device, user, gen int64, budget bool, total uint64) error {
	if loc == nil {
		loc = time.UTC
	}
	end := at.UnixNano()
	for start := oldAt; start < end; {
		t := time.Unix(0, start).In(loc)
		day := time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, loc)
		next := day.AddDate(0, 0, 1).UnixNano()
		stop := min(end, next)
		if stop <= start {
			return fmt.Errorf("некорректная граница суток")
		}
		dur := stop - start
		var bdur int64
		if budget {
			bdur = dur
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO traffic_observed_days VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(day_ns,device_id,user_id,generation) DO UPDATE SET bytes=bytes+excluded.bytes,budget_bytes=budget_bytes+excluded.budget_bytes,duration_ns=duration_ns+excluded.duration_ns,budget_duration_ns=budget_duration_ns+excluded.budget_duration_ns", day.UnixNano(), next, device, user, gen, 0, 0, dur, bdur); err != nil {
			return err
		}
		start = stop
	}
	// Bucket bytes by the endpoint's local day, including a sample exactly at midnight.
	if total != 0 {
		t := at.In(loc)
		day := time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, loc)
		var bbytes uint64
		if budget {
			bbytes = total
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO traffic_observed_days VALUES(?,?,?,?,?,?,?,0,0) ON CONFLICT(day_ns,device_id,user_id,generation) DO UPDATE SET bytes=bytes+excluded.bytes,budget_bytes=budget_bytes+excluded.budget_bytes", day.UnixNano(), day.AddDate(0, 0, 1).UnixNano(), device, user, gen, total, bbytes); err != nil {
			return err
		}
	}
	return nil
}
func (s *Store) TrafficDays(ctx context.Context, from, to time.Time) ([]TrafficDay, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT day_ns,end_ns,device_id,user_id,generation,bytes,budget_bytes,duration_ns,budget_duration_ns FROM traffic_observed_days WHERE day_ns>=? AND day_ns<? ORDER BY day_ns", from.UnixNano(), to.UnixNano())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []TrafficDay
	for rows.Next() {
		var v TrafficDay
		var day, end, gen, covered, bcovered int64
		if err := rows.Scan(&day, &end, &v.DeviceID, &v.UserID, &gen, &v.Bytes, &v.BudgetBytes, &covered, &bcovered); err != nil {
			return nil, err
		}
		v.At = time.Unix(0, day).UTC()
		v.Identity = fmt.Sprintf("%d/%d/%d", v.UserID, v.DeviceID, gen)
		v.Complete = covered == end-day
		v.BudgetComplete = bcovered == end-day
		out = append(out, v)
	}
	return out, rows.Err()
}
