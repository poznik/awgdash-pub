package store

import (
	"database/sql"
	"fmt"
)

// ProtectLegacyQueue выполняется до SIGTERM только для уже работающего хаба.
// Обычный Open применил бы миграции слишком рано. Старый NotifyStopped пишет
// panel_stopped, затем безусловно закрывает все старые события одним UPDATE.
func ProtectLegacyQueue(path string) error {
	db, err := sql.Open("sqlite", "file:"+path+"?mode=rw&_pragma=busy_timeout(5000)&_txlock=immediate")
	if err != nil {
		return err
	}
	defer db.Close()
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var migrated bool
	if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version='0013_telegram_delivery.sql')`).Scan(&migrated); err != nil {
		return err
	}
	if migrated {
		return nil
	}
	var last, until int64
	if err := tx.QueryRow(`SELECT COALESCE(MAX(id),0),unixepoch()+300 FROM events`).Scan(&last, &until); err != nil {
		return err
	}
	// В DDL нельзя связывать параметры, обе константы целочисленные и получены
	// внутри той же транзакции. До появления нового panel_stopped доставка штатная.
	// Прощание старая версия отправляет отдельно, его отметку не трогаем.
	if _, err := tx.Exec(`DROP TRIGGER IF EXISTS awgdash_protect_pending`); err != nil {
		return err
	}
	if _, err := tx.Exec(fmt.Sprintf(`CREATE TRIGGER awgdash_protect_pending BEFORE UPDATE OF notified_at ON events
		WHEN OLD.notified_at IS NULL AND NEW.notified_at IS NOT NULL AND unixepoch() <= %d
		AND NOT (OLD.kind='panel_stopped' AND OLD.id>%d)
		AND EXISTS(SELECT 1 FROM events WHERE kind='panel_stopped' AND id>%d)
		BEGIN SELECT RAISE(IGNORE); END`, until, last, last)); err != nil {
		return err
	}
	return tx.Commit()
}
