package store

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

// historyTables — таблицы, которые не попадают в конфигурационный бэкап: они большие и
// восстановимы наблюдением, а нужен он ради состояния панели и ключей (SPEC FR-9.1).
var historyTables = []string{"traffic_raw", "traffic_5m", "traffic_1h", "host_metrics", "sample_cursor", "telegram_delivery", "events", "traffic_sample_binding", "traffic_observed_points", "traffic_observed_days", "traffic_observations", "traffic_observation_journal"}

// SnapshotTo делает согласованную копию базы в отдельный файл. VACUUM INTO берёт снимок
// без остановки панели: копировать файл на живой WAL-базе нельзя.
func (s *Store) SnapshotTo(ctx context.Context, path string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	// VACUUM INTO отказывается писать в существующий файл.
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return err
	}
	if _, err := s.db.ExecContext(ctx, `VACUUM INTO ?`, path); err != nil {
		return fmt.Errorf("снимок БД в %s: %w", path, err)
	}
	return nil
}

// StripHistory убирает из копии базы таблицы наблюдения. Работает с файлом-снимком,
// живую базу не трогает.
func StripHistory(ctx context.Context, path string) error {
	st, err := Open(path)
	if err != nil {
		return err
	}
	defer st.Close()
	for _, t := range historyTables {
		if _, err := st.db.ExecContext(ctx, `DELETE FROM `+t); err != nil {
			return fmt.Errorf("очистка %s: %w", t, err)
		}
	}
	if _, err := st.db.ExecContext(ctx, `VACUUM`); err != nil {
		return fmt.Errorf("сжатие копии: %w", err)
	}
	return nil
}

// SchemaVersion — последняя применённая миграция: восстановление на панели старее бэкапа
// закончилось бы непонятной ошибкой на первом же запросе.
func (s *Store) SchemaVersion(ctx context.Context) (string, error) {
	var v string
	err := s.db.QueryRowContext(ctx, `SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1`).Scan(&v)
	return v, err
}

// ResetTrafficAfterRestore clears live observation state from an extracted backup.
// The caller must verify the archive before altering the extracted copy.
func ResetTrafficAfterRestore(ctx context.Context, path string) error {
	s, err := Open(path)
	if err != nil {
		return err
	}
	defer s.Close()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	c, err := getTrafficConfig(ctx, tx)
	if err != nil {
		return err
	}
	if c.Mode == "throttle" {
		c.Mode = "observe"
		c.SpeedSince = 0
	}
	if _, err = tx.ExecContext(ctx, "DELETE FROM settings WHERE key='speed_status'"); err != nil {
		return err
	}
	c.Exemptions = map[int64]TrafficExemption{}
	b, err := json.Marshal(c)
	if err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "UPDATE traffic_policy SET version=version+1,config=? WHERE id=1", string(b)); err != nil {
		return err
	}
	for _, table := range []string{"sample_cursor", "telegram_delivery", "traffic_sample_binding", "traffic_observations"} {
		if _, err := tx.ExecContext(ctx, "DELETE FROM "+table); err != nil {
			return err
		}
	}
	if _, err = tx.ExecContext(ctx, "UPDATE events SET notified_at=? WHERE notified_at IS NULL", time.Now().Unix()); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	var busy, wal, checkpointed int
	if err = s.db.QueryRowContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE)").Scan(&busy, &wal, &checkpointed); err != nil {
		return err
	}
	if busy != 0 {
		return fmt.Errorf("не удалось завершить перенос WAL подготовленной копии")
	}
	return nil
}
