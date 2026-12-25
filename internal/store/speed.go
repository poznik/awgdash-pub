package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"time"

	"github.com/poznik/awgdash-pub/internal/traffic"
)

// SpeedTarget не содержит ключей, только отпечаток ключа конкретного пира.
type SpeedTarget struct {
	ID     int64       `json:"id"`
	IP     string      `json:"ip"`
	Key    string      `json:"key"`
	Down   int         `json:"down"`
	Up     int         `json:"up"`
	Until  int64       `json:"until"`
	Owner  int64       `json:"-"`
	Group  string      `json:"-"`
	Notice SpeedNotice `json:"-"`
}

type SpeedSnapshot struct {
	Version   int64         `json:"version"`
	At        int64         `json:"at"`
	Interface string        `json:"interface"`
	Rules     []SpeedTarget `json:"rules"`
}

// Перед выдачей сверяем актуальные права, поколение владельца и живую
// привязку. Устаревший прогноз сам по себе никогда не продлевает меру.
func (s *Store) SpeedSnapshot(ctx context.Context, now time.Time) (SpeedSnapshot, error) {
	out := SpeedSnapshot{At: now.UnixNano(), Interface: "awg-edge", Rules: []SpeedTarget{}}
	tx, err := s.ReadDB().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return out, err
	}
	defer tx.Rollback()
	c, err := getTrafficConfig(ctx, tx)
	if err != nil {
		return out, err
	}
	out.Version = c.Version
	if c.Mode != "throttle" || c.SpeedSince <= 0 || now.UnixNano() < c.SpeedSince {
		return out, nil
	}
	rows, err := tx.QueryContext(ctx, `SELECT d.id,d.user_id,d.address,d.public_key,b.generation,o.payload,u.name,d.name`+
		trafficJoins+" JOIN traffic_sample_binding b ON b.peer_id=p.id JOIN traffic_observations o ON o.subject_id=d.id "+trafficWhere+` AND s.transport='local' AND i.status='ok'
    AND b.device_id=d.id AND b.user_id=d.user_id AND b.address=d.address
    AND b.generation=coalesce((SELECT generation FROM traffic_owner_generation WHERE device_id=d.id),0)
    AND b.quality='' AND b.at_ns BETWEEN ? AND ?
    AND o.scope='device' AND o.subject_id=d.id AND o.at_ns BETWEEN ? AND ?
    AND json_extract(o.payload,'$.Decision.Action.Down')>0 ORDER BY d.id`, c.SystemUserID, now.Unix(), now.Add(-45*time.Second).UnixNano(), out.At, now.Add(-45*time.Second).UnixNano(), out.At)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var r SpeedTarget
		var pub, payload string
		var gen int64
		if err = rows.Scan(&r.ID, &r.Owner, &r.IP, &pub, &gen, &payload, &r.Notice.UserName, &r.Notice.DeviceName); err != nil {
			return out, err
		}
		var o TrafficObservation
		if err = json.Unmarshal([]byte(payload), &o); err != nil {
			return out, err
		}
		d := o.Decision
		if o.Version != c.Version || !o.Eligible || o.Quality != "" || o.At.UnixNano() < c.SpeedSince || c.Unlimited[r.Owner] ||
			o.ID != r.ID || o.UserID != r.Owner || o.Identity != fmt.Sprintf("%d/%d/%d", r.Owner, r.ID, gen) || d.Action.Pause || d.Action.Up <= 0 {
			continue
		}
		r.Key = fmt.Sprintf("%x", sha256.Sum256([]byte(pub)))
		r.Down, r.Up = d.Action.Down, d.Action.Up
		r.Notice.Cause = d.Cause
		r.Group = "short"
		for _, reason := range d.Reasons {
			if reason == "daily_throttle" || reason == "budget:daily_throttle" {
				r.Group = "long"
			}
		}
		r.Until = now.Add(75 * time.Second).Unix()
		if !d.ReviewAt.IsZero() && d.ReviewAt.Unix() < r.Until {
			r.Until = d.ReviewAt.Unix()
		}
		if r.Until > now.Unix()+1 {
			out.Rules = append(out.Rules, r)
		}
	}
	return out, rows.Err()
}

// SpeedNotice живёт в состоянии хаба и в событии, но не уходит сетевой службе.
type SpeedNotice struct {
	UserName   string
	DeviceName string
	Started    int64
	Cause      traffic.SpeedCause
	Changed    bool
	Replaced   bool
}

type speedEntry struct {
	Notice SpeedNotice `json:"notice"`
	Device int64       `json:"device"`
	Owner  int64       `json:"owner"`
	Group  string      `json:"group"`
	Down   int         `json:"down"`
	Up     int         `json:"up"`
}

// Новое имя, время очередной проверки и изменившийся расход не являются
// установкой новой скорости.
func (r speedEntry) sameLimit(other speedEntry) bool {
	return r.Owner == other.Owner && r.Device == other.Device && r.Group == other.Group && r.Down == other.Down && r.Up == other.Up
}

type speedStatus struct {
	At     int64                `json:"at"`
	OK     bool                 `json:"ok"`
	Active map[int64]speedEntry `json:"active"`
}

// События пишутся после подтверждения ядра, повторная выдача их не дублирует.
func (s *Store) RecordSpeed(ctx context.Context, server int64, snap SpeedSnapshot, ok bool) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var raw string
	var prev speedStatus
	if err = tx.QueryRowContext(ctx, "SELECT coalesce((SELECT value FROM settings WHERE key='speed_status'),'{}')").Scan(&raw); err != nil {
		return err
	}
	if err = json.Unmarshal([]byte(raw), &prev); err != nil {
		return err
	}
	st := speedStatus{At: snap.At / 1e9, OK: ok, Active: prev.Active}
	if prev.At > st.At {
		return nil
	}
	emit := func(kind, msg string, r speedEntry) error {
		b, _ := json.Marshal(r)
		_, err := tx.ExecContext(ctx, `INSERT INTO events(ts,kind,severity,server_id,user_id,device_id,message,payload)
       VALUES(?,?,?, ?,nullif(?,0),nullif(?,0),?,?)`, st.At, kind, map[bool]string{true: "info", false: "warn"}[ok], server, r.Owner, r.Device, msg, string(b))
		return err
	}
	if ok {
		st.Active = make(map[int64]speedEntry)
		for _, r := range snap.Rules {
			entry := speedEntry{Device: r.ID, Owner: r.Owner, Group: r.Group, Down: r.Down, Up: r.Up, Notice: r.Notice}
			entry.Notice.Started = st.At
			if old, found := prev.Active[r.ID]; found && old.Owner == r.Owner {
				entry.Notice.Started = old.Notice.Started
				entry.Notice.Changed = !entry.sameLimit(old)
			}
			st.Active[r.ID] = entry
		}
		for id, r := range prev.Active {
			if next := st.Active[id]; !next.sameLimit(r) {
				r.Notice.Replaced = next.Owner == r.Owner && next.Device == r.Device
				if err = emit("speed_removed", "Снято ограничение скорости", r); err != nil {
					return err
				}
			}
		}
		for id, r := range st.Active {
			if !prev.Active[id].sameLimit(r) {
				if err = emit("speed_set", fmt.Sprintf("Скорость ограничена до %d/%d Мбит/с", r.Down, r.Up), r); err != nil {
					return err
				}
			}
		}
	} else if prev.OK || prev.At == 0 {
		if err = emit("speed_error", "Нет подтверждения ограничений скорости на хабе", speedEntry{}); err != nil {
			return err
		}
	}
	b, err := json.Marshal(st)
	if err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "INSERT OR REPLACE INTO settings(key,value) VALUES('speed_status',?)", string(b)); err != nil {
		return err
	}
	return tx.Commit()
}
