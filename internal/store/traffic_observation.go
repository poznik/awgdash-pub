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

var ErrTrafficVersion = errors.New("настройки трафика уже изменились; откройте свежую страницу")

type TrafficConfig struct {
	SpeedSince                    int64 `json:",omitempty"` // начало действующего сеанса, наносекунды UTC
	Version                       int64
	Mode                          string
	SystemUserID                  int64 // 0, если служебная запись не назначена
	Global                        traffic.Policy
	Servers                       map[int64]traffic.Policy `json:",omitempty"`
	Unlimited                     map[int64]bool           `json:",omitempty"`
	User, Device, Budget          map[int64]traffic.Overrides
	BudgetExcluded, BudgetEnabled map[int64]bool
	Exemptions                    map[int64]TrafficExemption
}
type TrafficRuleChange struct {
	Mode                          *string
	SystemUserID                  *int64
	Global                        *traffic.Policy
	Scope                         string
	ID                            int64
	Overrides                     *traffic.Overrides
	BudgetExcluded, BudgetEnabled *bool
	Exemption                     *TrafficExemption
}
type TrafficExemption struct {
	Until                     time.Time
	UntilClear, IncludeBudget bool
	Reason                    string
}
type trafficQuery interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func getTrafficConfig(ctx context.Context, q trafficQuery) (TrafficConfig, error) {
	c := TrafficConfig{Mode: "off", Global: traffic.DefaultPolicy(), User: map[int64]traffic.Overrides{}, Device: map[int64]traffic.Overrides{}, Budget: map[int64]traffic.Overrides{}, BudgetExcluded: map[int64]bool{}, BudgetEnabled: map[int64]bool{}, Exemptions: map[int64]TrafficExemption{}}
	var version int64
	var payload, extra string
	// Запланированное завершение наблюдения выполняет ранее установленная
	// команда. Она перезаписывает config, сохраняя только известные ей поля.
	if err := q.QueryRowContext(ctx, `SELECT version,config,COALESCE(
        (SELECT value FROM settings WHERE key='panel_traffic'), '{}')
        FROM traffic_policy WHERE id=1`).Scan(&version, &payload, &extra); err != nil {
		return c, err
	}
	if err := json.Unmarshal([]byte(payload), &c); err != nil {
		return c, err
	}
	var panel struct {
		Servers   map[int64]traffic.Policy
		Unlimited map[int64]bool
	}
	if err := json.Unmarshal([]byte(extra), &panel); err != nil {
		return c, err
	}
	if panel.Servers != nil {
		c.Servers = panel.Servers
	}
	if panel.Unlimited != nil {
		c.Unlimited = panel.Unlimited
	}
	c.Version = version
	if c.Servers == nil {
		c.Servers = make(map[int64]traffic.Policy)
	}
	if c.Unlimited == nil {
		c.Unlimited = make(map[int64]bool)
	}
	return c, nil
}
func (s *Store) TrafficConfig(ctx context.Context) (TrafficConfig, error) {
	return getTrafficConfig(ctx, s.db)
}
func (s *Store) UpdateTrafficRules(ctx context.Context, expected int64, change TrafficRuleChange, actor string) error {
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
	onlyOff := change.Mode != nil && *change.Mode == "off" &&
		(change.Global == nil || *change.Global == c.Global) &&
		(change.SystemUserID == nil || *change.SystemUserID == c.SystemUserID)
	switch change.Scope {
	case "", "global":
		if change.ID != 0 || change.Overrides != nil || change.BudgetEnabled != nil || change.BudgetExcluded != nil || change.Exemption != nil {
			return fmt.Errorf("недопустимые поля общих правил")
		}
		if change.Mode != nil {
			c.Mode = *change.Mode
		}
		if change.Global != nil {
			c.Global = *change.Global
		}
		if change.SystemUserID != nil {
			c.SystemUserID = *change.SystemUserID
		}
	case "user", "device", "budget":
		if change.ID <= 0 || change.Mode != nil || change.Global != nil || change.SystemUserID != nil {
			return fmt.Errorf("недопустимая область правила")
		}
		if change.Scope != "budget" && change.BudgetEnabled != nil || change.Scope != "device" && (change.BudgetExcluded != nil || change.Exemption != nil) {
			return fmt.Errorf("недопустимые поля правила")
		}
		table, m := "users", c.User
		if change.Scope == "device" {
			table, m = "devices", c.Device
		} else if change.Scope == "budget" {
			m = c.Budget
		}
		var exists int
		if err := tx.QueryRowContext(ctx, "SELECT 1 FROM "+table+" WHERE id=? AND deleted_at IS NULL", change.ID).Scan(&exists); err != nil {
			return err
		}
		if change.Overrides != nil {
			if *change.Overrides == (traffic.Overrides{}) {
				delete(m, change.ID)
			} else {
				m[change.ID] = *change.Overrides
			}
		}
		if change.BudgetEnabled != nil {
			c.BudgetEnabled[change.ID] = *change.BudgetEnabled
		}
		if change.BudgetExcluded != nil {
			c.BudgetExcluded[change.ID] = *change.BudgetExcluded
		}
		if v := change.Exemption; v != nil {
			if v.Until.IsZero() && !v.UntilClear {
				delete(c.Exemptions, change.ID)
			} else {
				if v.Reason == "" || len(v.Reason) > 1000 || (v.UntilClear && !v.Until.IsZero()) || (!v.UntilClear && !v.Until.After(time.Now())) {
					return fmt.Errorf("укажите причину и корректный срок исключения")
				}
				c.Exemptions[change.ID] = *v
			}
		}
	default:
		return fmt.Errorf("неизвестная область правила")
	}
	if c.Mode != "off" && c.Mode != "observe" && c.Mode != "throttle" {
		return fmt.Errorf("неизвестный режим управления трафиком")
	}
	if c.SystemUserID < 0 {
		return fmt.Errorf("ID системного пользователя не может быть отрицательным")
	}
	if err := c.Global.Validate(); err != nil {
		return err
	}
	// Выключение без изменения самих правил должно работать и на базе
	// со старым конфликтом. Новые несовместимые пороги не принимаем.
	if !onlyOff {
		if err := validateTrafficConfig(ctx, tx, c); err != nil {
			return err
		}
	}
	return saveTrafficConfig(ctx, tx, c, expected, actor)
}

func saveTrafficConfig(ctx context.Context, tx *sql.Tx, c TrafficConfig, expected int64, actor string) error {
	// Вход в рабочий режим начинает новый отсчёт. История остаётся в журнале.
	var oldMode string
	if err := tx.QueryRowContext(ctx, "SELECT coalesce(json_extract(config,'$.Mode'),'off') FROM traffic_policy WHERE id=1").Scan(&oldMode); err != nil {
		return err
	}
	reset := c.Mode != oldMode && (c.Mode == "throttle" || oldMode == "throttle")
	if reset {
		c.SpeedSince = 0
		if c.Mode == "throttle" {
			c.SpeedSince = time.Now().UnixNano()
		}
	}
	c.Version++
	b, err := json.Marshal(c)
	if err != nil {
		return err
	}
	res, err := tx.ExecContext(ctx, "UPDATE traffic_policy SET version=?,config=? WHERE id=1 AND version=?", c.Version, string(b), expected)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return ErrTrafficVersion
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO traffic_policy_audit VALUES(?,?,?,?)", c.Version, time.Now().Unix(), actor, string(b)); err != nil {
		return err
	}
	if c.Mode == "off" || reset {
		for _, table := range []string{"traffic_observations", "traffic_sample_binding"} {
			if _, err = tx.ExecContext(ctx, "DELETE FROM "+table); err != nil {
				return err
			}
		}
	}
	return tx.Commit()
}

func validateTrafficConfig(ctx context.Context, tx *sql.Tx, c TrafficConfig) error {
	for server, p := range c.Servers {
		if err := p.Validate(); err != nil {
			return fmt.Errorf("сервер %d: %w", server, err)
		}
	}
	for id, p := range c.User {
		if err := traffic.Resolve(c.Global, p, traffic.Overrides{}).Policy.Validate(); err != nil {
			return fmt.Errorf("пользователь %d: %w", id, err)
		}
	}
	for id, p := range c.Budget {
		if err := traffic.Resolve(c.Global, traffic.Overrides{}, p).Policy.Validate(); err != nil {
			return fmt.Errorf("бюджет %d: %w", id, err)
		}
	}
	return validateDeviceRules(ctx, tx, c, "1=1")
}

// Условия фиксированы в коде вызывающих функций. Проверка и запись
// принадлежат одной транзакции, включая перенос нескольких устройств.
func validateDeviceRules(ctx context.Context, tx *sql.Tx, c TrafficConfig, where string, args ...any) error {
	rows, err := tx.QueryContext(ctx, "SELECT id,user_id,(SELECT server_id FROM interfaces WHERE id=devices.interface_id) FROM devices WHERE deleted_at IS NULL AND "+where, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id, user, server int64
		if err := rows.Scan(&id, &user, &server); err != nil {
			return err
		}
		if err := c.validateDevice(id, user, server); err != nil {
			return err
		}
	}
	return rows.Err()
}

func (c TrafficConfig) validateDevice(id, owner, server int64) error {
	base, ok := c.Servers[server]
	if !ok {
		base = c.Global
	}
	if err := traffic.Resolve(base, c.User[owner], traffic.Overrides{}).Policy.Validate(); err != nil {
		return fmt.Errorf("пользователь %d: %w", owner, err)
	}
	if err := traffic.Resolve(base, c.User[owner], c.Device[id]).Policy.Validate(); err != nil {
		return fmt.Errorf("устройство %d: проверьте совместимость порогов трафика с правилами владельца: %w", id, err)
	}
	return nil
}

func checkRestoredRules(ctx context.Context, tx *sql.Tx, where string, id int64) error {
	c, err := getTrafficConfig(ctx, tx)
	if err != nil {
		return err
	}
	return validateDeviceRules(ctx, tx, c, where, id)
}
