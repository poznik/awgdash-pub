package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"time"

	"github.com/poznik/awgdash-pub/internal/traffic"
)

type TrafficCandidate struct {
	Generation                    int64
	DeviceID, UserID, InterfaceID int64
	Fresh                         bool
	Identity, Quality             string
}
type TrafficPoint struct {
	DeviceID, UserID int64
	At               time.Time
	Bytes            uint64
	ID               int64
	Identity         string
	Budget           bool
}
type TrafficObservation struct {
	Scope                            string
	ID, UserID, InterfaceID, Version int64
	Identity, Quality                string
	At                               time.Time
	Eligible                         bool
	Decision                         traffic.Decision
	Transition                       bool
}

// Only match in-config unique client /32s. The production allowlist is intentionally fixed.
const trafficEligible = trafficJoins + trafficWhere
const trafficJoins = " FROM devices d JOIN users u ON u.id=d.user_id JOIN interfaces i ON i.id=d.interface_id JOIN servers s ON s.id=i.server_id JOIN peers p ON p.interface_id=i.id AND p.public_key=d.public_key AND p.device_id=d.id AND p.in_conf=1 AND p.removed_at IS NULL AND trim(p.allowed_ips)=d.address||'/32'"
const trafficWhere = " WHERE s.slug='edge' AND s.enabled=1 AND s.retired_at IS NULL AND i.name='awg-edge' AND i.mode='own' AND i.status NOT IN ('archived','retired') AND u.id<>? AND u.deleted_at IS NULL AND u.status='active' AND (u.expires_at IS NULL OR u.expires_at=0 OR u.expires_at>?) AND d.status='active' AND d.deleted_at IS NULL "

type trafficDelta struct {
	rx, tx uint64
	reset  bool
}

func captureTrafficPoints(ctx context.Context, tx *sql.Tx, iface, previousNS int64, at time.Time, loc *time.Location, gap string, deltas map[int64]trafficDelta) error {
	var eligible int
	if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM interfaces i JOIN servers s ON s.id=i.server_id WHERE i.id=? AND i.name='awg-edge' AND s.slug='edge' AND i.mode='own' AND s.enabled=1 AND s.retired_at IS NULL", iface).Scan(&eligible); err != nil || eligible == 0 {
		return err
	}
	c, err := getTrafficConfig(ctx, tx)
	if err != nil {
		return err
	}
	if c.Mode != "observe" && c.Mode != "throttle" {
		return nil
	}
	rows, err := tx.QueryContext(ctx, "SELECT p.id,d.id,u.id,d.address,COALESCE((SELECT generation FROM traffic_owner_generation WHERE device_id=d.id),0)"+trafficEligible+" AND i.id=?", c.SystemUserID, at.Unix(), iface)
	if err != nil {
		return err
	}
	type item struct {
		peer, device, user, gen int64
		addr                    string
	}
	var items []item
	for rows.Next() {
		var v item
		if err := rows.Scan(&v.peer, &v.device, &v.user, &v.addr, &v.gen); err != nil {
			rows.Close()
			return err
		}
		items = append(items, v)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	for _, v := range items {
		var oldD, oldU, oldAt, oldGen int64
		var oldAddr string
		var oldBudget bool
		err := tx.QueryRowContext(ctx, "SELECT device_id,user_id,address,budget,at_ns,generation FROM traffic_sample_binding WHERE peer_id=?", v.peer).Scan(&oldD, &oldU, &oldAddr, &oldBudget, &oldAt, &oldGen)
		if err != nil && err != sql.ErrNoRows {
			return err
		}
		oldMissing := err == sql.ErrNoRows
		budget := !c.BudgetExcluded[v.device]
		delta, ok := deltas[v.peer]
		elapsed := at.Sub(time.Unix(0, oldAt))
		quality := ""
		switch {
		case gap != "":
			quality = gap
		case delta.reset:
			quality = "сброс счётчика"
		case oldMissing || oldD != v.device || oldU != v.user || oldAddr != v.addr || oldBudget != budget || oldGen != v.gen:
			quality = "новая привязка; нужна базовая выборка"
		// Дельта снята от предыдущего снимка интерфейса. Более ранняя
		// привязка не подтверждает начало интервала даже при малом разрыве.
		case !ok || oldAt != previousNS || elapsed <= 0 || elapsed > 45*time.Second:
			quality = "нет непрерывных замеров"
		default:
			// Conservative plausibility ceiling for observation, not an allowance threshold.
			// 10 Gbit/s/direction plus 1 MB for timestamp/counter quantization.
			bound := uint64(elapsed)/4*5 + 1_000_000
			if delta.rx > bound || delta.tx > bound {
				quality = "физически неправдоподобная дельта"
			}
		}
		if quality == "" && delta.rx+delta.tx > 0 {
			if _, err = tx.ExecContext(ctx, "INSERT INTO traffic_observed_points(at_ns,peer_id,device_id,user_id,budget,bytes,generation) VALUES(?,?,?,?,?,?,?)", at.UnixNano(), v.peer, v.device, v.user, budget, delta.rx+delta.tx, v.gen); err != nil {
				return err
			}
		}
		if quality == "" {
			if err := putTrafficDay(ctx, tx, loc, oldAt, at, v.device, v.user, v.gen, budget, delta.rx+delta.tx); err != nil {
				return err
			}
		}
		if _, err = tx.ExecContext(ctx, "INSERT INTO traffic_sample_binding VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(peer_id) DO UPDATE SET device_id=excluded.device_id,user_id=excluded.user_id,address=excluded.address,generation=excluded.generation,budget=excluded.budget,at_ns=excluded.at_ns,quality=excluded.quality", v.peer, v.device, v.user, v.addr, v.gen, budget, at.UnixNano(), quality); err != nil {
			return err
		}
	}
	if _, err = tx.ExecContext(ctx, "DELETE FROM traffic_sample_binding WHERE at_ns<? OR peer_id IN (SELECT id FROM peers WHERE removed_at IS NOT NULL)", at.Add(-48*time.Hour).UnixNano()); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "DELETE FROM traffic_observed_points WHERE at_ns<=?", at.Add(-48*time.Hour).UnixNano()); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "DELETE FROM traffic_observed_days WHERE day_ns<?", at.AddDate(0, 0, -32).UnixNano())
	return err
}
func (s *Store) TrafficCandidates(ctx context.Context, now time.Time) ([]TrafficCandidate, error) {
	c, err := s.TrafficConfig(ctx)
	if err != nil {
		return nil, err
	}
	if c.Mode != "observe" && c.Mode != "throttle" {
		return nil, nil
	}
	// Recent peer identity is revalidated after reads and doesn't depend on its handshake.
	q := "SELECT d.id,u.id,i.id,COALESCE((SELECT generation FROM traffic_owner_generation WHERE device_id=d.id),0),COALESCE((SELECT at_ns FROM traffic_sample_binding b WHERE b.peer_id=p.id AND b.device_id=d.id AND b.user_id=u.id AND b.address=d.address AND b.generation=COALESCE((SELECT generation FROM traffic_owner_generation WHERE device_id=d.id),0)),0),COALESCE((SELECT quality FROM traffic_sample_binding b WHERE b.peer_id=p.id AND b.device_id=d.id AND b.user_id=u.id AND b.address=d.address AND b.generation=COALESCE((SELECT generation FROM traffic_owner_generation WHERE device_id=d.id),0)),'нет доверенных замеров')" + trafficEligible
	rows, err := s.db.QueryContext(ctx, q, c.SystemUserID, now.Unix())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []TrafficCandidate
	for rows.Next() {
		var v TrafficCandidate
		var ns, gen int64
		if err := rows.Scan(&v.DeviceID, &v.UserID, &v.InterfaceID, &gen, &ns, &v.Quality); err != nil {
			return nil, err
		}
		v.Generation = gen
		v.Identity = fmt.Sprintf("%d/%d/%d", v.UserID, v.DeviceID, gen)
		age := now.Sub(time.Unix(0, ns))
		v.Fresh = ns != 0 && age >= 0 && age <= 45*time.Second && v.Quality == ""
		if !v.Fresh && v.Quality == "" {
			v.Quality = "замеры устарели"
		}
		out = append(out, v)
	}
	return out, rows.Err()
}
func (s *Store) TrafficPoints(ctx context.Context, from, to time.Time) ([]TrafficPoint, error) {
	return s.TrafficPointsAfter(ctx, 0, from, to, 0)
}

func (s *Store) TrafficPointsAfter(ctx context.Context, afterID int64, from, to time.Time, limit int) ([]TrafficPoint, error) {
	q := "SELECT id,device_id,user_id,at_ns,bytes,budget,generation FROM traffic_observed_points WHERE id>? AND at_ns>? AND at_ns<=? ORDER BY id"
	args := []any{afterID, from.UnixNano(), to.UnixNano()}
	if limit > 0 {
		q += " LIMIT ?"
		args = append(args, limit)
	}
	return s.readTrafficPoints(ctx, q, args...)
}

// TrafficReplayPoints ограничивает объём уже после отбора нужных привязок.
// Бюджет сохраняет взносы ушедших устройств за время их участия.
func (s *Store) TrafficReplayPoints(ctx context.Context, from, to time.Time, subjects []TrafficCandidate, budgetOwner int64, limit int) ([]TrafficPoint, error) {
	const cols = "p.id,p.device_id,p.user_id,p.at_ns,p.bytes,p.budget,p.generation"
	if budgetOwner != 0 {
		return s.readTrafficPoints(ctx, "SELECT "+cols+` FROM traffic_observed_points p
			WHERE p.user_id=? AND p.budget=1 AND p.at_ns>? AND p.at_ns<=? LIMIT ?`,
			budgetOwner, from.UnixNano(), to.UnixNano(), limit)
	}
	// Один параметр SQLite независимо от числа профилей. Начинаем с
	// короткого списка и ищем точки по индексу traffic_points_subject.
	keys := make([][3]int64, 0, len(subjects))
	for _, d := range subjects {
		keys = append(keys, [3]int64{d.UserID, d.DeviceID, d.Generation})
	}
	b, err := json.Marshal(keys)
	if err != nil {
		return nil, err
	}
	return s.readTrafficPoints(ctx, "SELECT "+cols+` FROM json_each(?) k CROSS JOIN traffic_observed_points p
		WHERE p.user_id=json_extract(k.value,'$[0]') AND p.device_id=json_extract(k.value,'$[1]')
		  AND p.generation=json_extract(k.value,'$[2]') AND p.at_ns>? AND p.at_ns<=? LIMIT ?`,
		string(b), from.UnixNano(), to.UnixNano(), limit)
}

func (s *Store) readTrafficPoints(ctx context.Context, q string, args ...any) ([]TrafficPoint, error) {
	rows, err := s.db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []TrafficPoint
	for rows.Next() {
		var v TrafficPoint
		var ns, gen int64
		if err := rows.Scan(&v.ID, &v.DeviceID, &v.UserID, &ns, &v.Bytes, &v.Budget, &gen); err != nil {
			return nil, err
		}
		v.At = time.Unix(0, ns).UTC()
		v.Identity = fmt.Sprintf("%d/%d/%d", v.UserID, v.DeviceID, gen)
		out = append(out, v)
	}
	return out, rows.Err()
}
func (s *Store) trafficObservations(ctx context.Context, q string, args ...any) ([]TrafficObservation, error) {
	rows, err := s.db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []TrafficObservation
	for rows.Next() {
		var p string
		var v TrafficObservation
		if err := rows.Scan(&p); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(p), &v); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}
func (s *Store) TrafficDecisions(ctx context.Context) ([]TrafficObservation, error) {
	return s.trafficObservations(ctx, "SELECT payload FROM traffic_observations ORDER BY scope,subject_id")
}
func (s *Store) TrafficJournal(ctx context.Context, limit int) ([]TrafficObservation, error) {
	if limit < 1 || limit > 1000 {
		limit = 100
	}
	return s.trafficObservations(ctx, "SELECT payload FROM traffic_observation_journal ORDER BY at_ns DESC LIMIT ?", limit)
}

// TrafficFilter ограничивает выборку до применения LIMIT. Нулевые ID не заданы.
type TrafficFilter struct {
	Owner, Device int64
	BudgetOnly    bool
	Reasons       []string
}

func (s *Store) TrafficPage(ctx context.Context, journal bool, f TrafficFilter, limit, offset int) ([]TrafficObservation, error) {
	table, order := "traffic_observations", "scope,subject_id"
	if journal {
		table, order = "traffic_observation_journal", "at_ns DESC,scope DESC,subject_id DESC"
	}
	q := "SELECT payload FROM " + table + " WHERE 1=1"
	var args []any
	if f.Owner != 0 {
		q += " AND json_extract(payload,'$.UserID')=?"
		args = append(args, f.Owner)
	}
	if f.Device != 0 {
		q += " AND scope='device' AND subject_id=?"
		args = append(args, f.Device)
	}
	if f.BudgetOnly {
		q += " AND scope='budget'"
	}
	if f.Reasons != nil {
		if len(f.Reasons) == 0 {
			return nil, nil
		}
		keys, err := json.Marshal(f.Reasons)
		if err != nil {
			return nil, err
		}
		q += ` AND (EXISTS (SELECT 1 FROM json_each(payload,'$.Decision.Reasons')
			WHERE value IN (SELECT value FROM json_each(?)))
			OR EXISTS (SELECT 1 FROM json_each(payload,'$.Decision.Crossings')
			WHERE value IN (SELECT value FROM json_each(?))))`
		args = append(args, string(keys), string(keys))
	}
	q += " ORDER BY " + order + " LIMIT ? OFFSET ?"
	return s.trafficObservations(ctx, q, append(args, limit, offset)...)
}

func (s *Store) SaveTrafficObservations(ctx context.Context, version int64, rows []TrafficObservation) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var current int64
	if err = tx.QueryRowContext(ctx, "SELECT version FROM traffic_policy WHERE id=1").Scan(&current); err != nil {
		return err
	}
	if current != version {
		return ErrTrafficVersion
	}
	var latest int64
	for _, v := range rows {
		v.Version = version
		ns := v.At.UnixNano()
		if ns > latest {
			latest = ns
		}
		b, err := json.Marshal(v)
		if err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx, "INSERT INTO traffic_observations VALUES(?,?,?,?) ON CONFLICT(scope,subject_id) DO UPDATE SET at_ns=excluded.at_ns,payload=excluded.payload WHERE excluded.at_ns>traffic_observations.at_ns", v.Scope, v.ID, ns, string(b))
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if n > 0 && v.Transition {
			if _, err = tx.ExecContext(ctx, "INSERT INTO traffic_observation_journal VALUES(?,?,?,?) ON CONFLICT DO NOTHING", v.Scope, v.ID, ns, string(b)); err != nil {
				return err
			}
		}
	}
	if latest > 0 {
		if _, err = tx.ExecContext(ctx, "DELETE FROM traffic_observation_journal WHERE at_ns<?", time.Unix(0, latest).AddDate(0, 0, -30).UnixNano()); err != nil {
			return err
		}
	}
	return tx.Commit()
}
