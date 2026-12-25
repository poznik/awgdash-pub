package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"
)

// NotifyConfig — настройки оповещателя (SPEC FR-8.2, FR-8.3, FR-13.3). Лежит одной записью
// в settings: страница настроек читает и пишет её целиком, миграции под каждый порог не нужны.
type NotifyConfig struct {
	Enabled      bool     `json:"enabled"`
	QuietEnabled bool     `json:"quiet_enabled"`
	QuietFrom    int      `json:"quiet_from"` // час начала тишины в зоне панели
	QuietTo      int      `json:"quiet_to"`
	Off          []string `json:"off"`         // виды событий, выключенные администратором
	SpikeGB      float64  `json:"spike_gb"`    // порог traffic_spike за час
	DiskHigh     int      `json:"disk_high"`   // проценты
	MemHigh      int      `json:"mem_high"`    // проценты
	LoadHigh     float64  `json:"load_high"`   // load average за минуту
	DroughtMin   int      `json:"drought_min"` // сколько устройств за сутки делает засуху засухой
}

// DefaultNotify — значения по умолчанию. Пороги взяты из ТЗ; тихий режим выключен, потому что
// молчать ночью о падении интерфейса опаснее, чем разбудить.
func DefaultNotify() NotifyConfig {
	return NotifyConfig{
		Enabled: true, QuietEnabled: false, QuietFrom: 23, QuietTo: 8,
		SpikeGB: 5, DiskHigh: 85, MemHigh: 90, LoadHigh: 2, DroughtMin: 3,
	}
}

const notifyKey = "notify"

// Notify читает настройки оповещателя; пустая запись — значения по умолчанию.
func (s *Store) Notify(ctx context.Context) (NotifyConfig, error) {
	cfg := DefaultNotify()
	raw, err := s.Setting(ctx, notifyKey)
	if err != nil || raw == "" {
		return cfg, err
	}
	// Разбор поверх умолчаний: новое поле в структуре не обнуляет старую запись.
	if err := json.Unmarshal([]byte(raw), &cfg); err != nil {
		return DefaultNotify(), err
	}
	return cfg, nil
}

// SetNotify сохраняет настройки оповещателя.
func (s *Store) SetNotify(ctx context.Context, cfg NotifyConfig) error {
	raw, err := json.Marshal(cfg)
	if err != nil {
		return err
	}
	return s.SetSetting(ctx, notifyKey, string(raw))
}

// IsOff — выключен ли вид события.
func (c NotifyConfig) IsOff(kind string) bool {
	for _, k := range c.Off {
		if k == kind {
			return true
		}
	}
	return false
}

// Quiet — попадает ли момент в тихие часы. Окно может пересекать полночь (23→8).
func (c NotifyConfig) Quiet(t time.Time) bool {
	if !c.QuietEnabled || c.QuietFrom == c.QuietTo {
		return false
	}
	h := t.Hour()
	if c.QuietFrom < c.QuietTo {
		return h >= c.QuietFrom && h < c.QuietTo
	}
	return h >= c.QuietFrom || h < c.QuietTo
}

// PendingEvents — события, ещё не ушедшие в Telegram, от старых к новым.
func (s *Store) PendingEvents(ctx context.Context, limit int) ([]Event, error) {
	return s.pending(ctx, "ORDER BY ts,id LIMIT ?", limit)
}

// DeliveryDue отделяет таймер повтора одного получателя от других и не даёт
// отложенным до утра событиям вытеснить свежие критические из первой страницы.
func (s *Store) DeliveryDue(ctx context.Context, recipient string, now, through time.Time, quiet bool, onlyID int64) ([]Event, error) {
	return s.pending(ctx, `AND NOT EXISTS (SELECT 1 FROM telegram_delivery WHERE recipient=? AND outcome='retry' AND api_code=429 AND next_try>?)
		AND NOT EXISTS (SELECT 1 FROM telegram_delivery d WHERE d.event_id=events.id AND d.recipient=?
		AND (d.outcome<>'retry' OR d.next_try>?))
		AND ((?<>0 AND id=?) OR (?=0 AND (severity='crit' OR (?=0 AND ts<=?))))
		ORDER BY (severity='crit') DESC,ts,id LIMIT 1000`, recipient, now.Unix(), recipient, now.Unix(), onlyID, onlyID, onlyID, b2i(quiet), through.Unix())
}

func (s *Store) pending(ctx context.Context, tail string, args ...any) ([]Event, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, ts, kind, severity, COALESCE(server_id,0), COALESCE(interface_id,0),
		COALESCE(peer_id,0), COALESCE(user_id,0), COALESCE(device_id,0), message, payload
		FROM events WHERE notified_at IS NULL `+tail, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Event
	for rows.Next() {
		var e Event
		var ts int64
		var payload string
		if err := rows.Scan(&e.ID, &ts, &e.Kind, &e.Severity, &e.ServerID, &e.InterfaceID, &e.PeerID, &e.UserID, &e.DeviceID, &e.Message, &payload); err != nil {
			return nil, err
		}
		e.TS = time.Unix(ts, 0)
		e.Payload = json.RawMessage(payload)
		out = append(out, e)
	}
	return out, rows.Err()
}

// Delivery фиксирует исход для конкретного адресата. В таблице хранится отпечаток
// получателя. Номер чата для отправки берётся только из актуального списка администраторов.
type Delivery struct {
	Recipient, Outcome string
	At, Next           time.Time
	Code               int
}

func (s *Store) RecordDelivery(ctx context.Context, ids []int64, recipients []string, d Delivery) error {
	if len(ids) == 0 || len(recipients) == 0 {
		return nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	next := int64(0)
	if !d.Next.IsZero() {
		next = d.Next.Add(time.Second - time.Nanosecond).Unix() // не повторять раньше retry_after
	}
	args := append([]any{d.Recipient, d.Outcome, d.At.Unix(), next, d.Code}, toArgs(ids)...)
	_, err = tx.ExecContext(ctx, `INSERT INTO telegram_delivery(event_id,recipient,outcome,attempts,changed_at,next_try,api_code)
		SELECT id,?,?,1,?,?,? FROM events WHERE notified_at IS NULL AND id IN (`+placeholders(len(ids))+`)
		ON CONFLICT(event_id,recipient) DO UPDATE SET outcome=excluded.outcome,attempts=attempts+1,
		changed_at=excluded.changed_at,next_try=excluded.next_try,api_code=excluded.api_code
		WHERE telegram_delivery.outcome='retry'`, args...)
	if err != nil {
		return err
	}
	// Завершить именно эти события, когда известны исходы для всех действующих получателей.
	if d.Outcome != "retry" {
		if err = finishDelivery(ctx, tx, ids, recipients, d.At); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func finishDelivery(ctx context.Context, tx *sql.Tx, ids []int64, recipients []string, at time.Time) error {
	q := `UPDATE events SET notified_at=? WHERE notified_at IS NULL`
	args := []any{at.Unix()}
	if len(ids) > 0 {
		q += ` AND id IN (` + placeholders(len(ids)) + `)`
		args = append(args, toArgs(ids)...)
	}
	q += ` AND (SELECT count(*) FROM telegram_delivery d WHERE d.event_id=events.id
		AND d.outcome<>'retry' AND d.recipient IN (` + placeholders(len(recipients)) + `))=?`
	for _, r := range recipients {
		args = append(args, r)
	}
	_, err := tx.ExecContext(ctx, q, append(args, len(recipients))...)
	return err
}

// ReconcileDelivery учитывает удаление получателя между остановкой и запуском.
func (s *Store) ReconcileDelivery(ctx context.Context, recipients []string, at time.Time) error {
	if len(recipients) == 0 {
		return nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := finishDelivery(ctx, tx, nil, recipients, at); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) PendingSummary(ctx context.Context) (int, time.Time, error) {
	var n int
	var oldest sql.NullInt64
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*),MIN(ts) FROM events WHERE notified_at IS NULL`).Scan(&n, &oldest)
	if !oldest.Valid {
		return n, time.Time{}, err
	}
	return n, time.Unix(oldest.Int64, 0), err
}
