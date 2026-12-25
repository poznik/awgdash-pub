package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/poznik/awgdash-pub/internal/traffic"
)

// Одна форма может одновременно менять пороги, бюджет и участие нескольких
// устройств. Проверяем итог, записываем одну версию и одно действие в журнал.
type PanelRules struct {
	Server                   *traffic.Policy
	Mode                     string
	Value                    *bool
	Personal, Budget, Device *traffic.Overrides
	Enabled                  *bool
	Members                  map[int64]bool
	Owner                    int64
	Excluded                 *bool
	Exception                *struct {
		Until          int64
		Always, Budget bool
		Reason         string
	}
}

func (s *Store) UpdatePanelRules(ctx context.Context, expected int64, scope string, id int64, v PanelRules, ip string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	c, err := getTrafficConfig(ctx, tx)
	if err != nil {
		return err
	}
	if c.Version != expected {
		return ErrTrafficVersion
	}
	invalid := errors.New("Проверьте поля и область изменения правил")
	if id <= 0 {
		return invalid
	}
	target, action := scope, scope+".limits"
	switch scope {
	case "server":
		var slug string
		if err = tx.QueryRowContext(ctx, "SELECT slug FROM servers WHERE id=? AND enabled=1 AND retired_at IS NULL", id).Scan(&slug); err != nil {
			return err
		}
		if v.Server == nil {
			return invalid
		}
		if slug == "edge" {
			if v.Mode != "off" && v.Mode != "observe" && v.Mode != "throttle" {
				return invalid
			}
			// До первой правки другие узлы наследовали исходные общие пороги.
			if err = preserveServerRules(ctx, tx, c, id); err != nil {
				return err
			}
			c.Global = *v.Server
			c.Mode = v.Mode
		} else {
			c.Servers[id] = *v.Server
		}
	case "user", "unlimited":
		if id == c.SystemUserID {
			return invalid
		}
		var exists int
		if err = tx.QueryRowContext(ctx, "SELECT 1 FROM users WHERE id=? AND deleted_at IS NULL", id).Scan(&exists); err != nil {
			return err
		}
		if scope == "unlimited" {
			if v.Value == nil {
				return invalid
			}
			target = "user"
			action = "user.unlimited_off"
			delete(c.Unlimited, id)
			if *v.Value {
				c.Unlimited[id] = true
				action = "user.unlimited_on"
			}
			break
		}
		if v.Personal == nil || v.Budget == nil || v.Enabled == nil {
			return invalid
		}
		replaceOverrides(c.User, id, *v.Personal)
		replaceOverrides(c.Budget, id, *v.Budget)
		c.BudgetEnabled[id] = *v.Enabled
		for device, exclude := range v.Members {
			if err = tx.QueryRowContext(ctx, "SELECT 1 FROM devices WHERE id=? AND user_id=? AND deleted_at IS NULL", device, id).Scan(&exists); err != nil {
				return err
			}
			c.BudgetExcluded[device] = exclude
		}
	case "device":
		var owner int64
		if err = tx.QueryRowContext(ctx, "SELECT user_id FROM devices WHERE id=? AND deleted_at IS NULL", id).Scan(&owner); err != nil {
			return err
		}
		if v.Owner != owner || owner == c.SystemUserID || v.Device == nil || v.Excluded == nil {
			return invalid
		}
		replaceOverrides(c.Device, id, *v.Device)
		c.BudgetExcluded[id] = *v.Excluded
		if e := v.Exception; e != nil {
			if !e.Always && e.Until == 0 && e.Reason == "" {
				delete(c.Exemptions, id)
			} else {
				if e.Reason == "" || len(e.Reason) > 1000 || e.Always && e.Until != 0 || !e.Always && e.Until <= time.Now().Unix() {
					return invalid
				}
				x := TrafficExemption{Reason: e.Reason, UntilClear: e.Always, IncludeBudget: e.Budget}
				if !e.Always {
					x.Until = time.Unix(e.Until, 0).UTC()
				}
				c.Exemptions[id] = x
			}
		}
	default:
		return invalid
	}
	if err = c.Global.Validate(); err != nil {
		return fmt.Errorf("общие пороги: %w", err)
	}
	if err = validateTrafficConfig(ctx, tx, c); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO audit_log(ts,actor,action,target_type,target_id,details,ip) VALUES(?,?,?,?,?,'{}',?)", time.Now().Unix(), ActorAdmin, action, target, id, ip); err != nil {
		return err
	}
	if scope == "server" || scope == "unlimited" {
		b, err := json.Marshal(map[string]any{"Servers": c.Servers, "Unlimited": c.Unlimited})
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO settings(key,value) VALUES('panel_traffic',?)
          ON CONFLICT(key) DO UPDATE SET value=excluded.value`, string(b)); err != nil {
			return err
		}
	}
	return saveTrafficConfig(ctx, tx, c, expected, ActorAdmin)
}

func replaceOverrides(m map[int64]traffic.Overrides, id int64, value traffic.Overrides) {
	if value == (traffic.Overrides{}) {
		delete(m, id)
	} else {
		m[id] = value
	}
}

func preserveServerRules(ctx context.Context, tx *sql.Tx, c TrafficConfig, id int64) error {
	rows, err := tx.QueryContext(ctx, "SELECT id FROM servers WHERE id<>?", id)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var other int64
		if err = rows.Scan(&other); err != nil {
			return err
		}
		if _, ok := c.Servers[other]; !ok {
			c.Servers[other] = c.Global
		}
	}
	return rows.Err()
}
