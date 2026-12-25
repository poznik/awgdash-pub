package store

import (
	"context"
	"time"
)

// DeviceHour содержит дельты одного устройства со стороны сервера.
// Ключи и параметры подключения для истории не нужны.
type DeviceHour struct {
	DeviceID, TS int64
	Rx, Tx       uint64
}

// UserTraffic возвращает часы из [from, until) и признаки работы панели.
// Связи те же, что в DevicesByUser и PeerIDsOf. Отключение устройства
// или удаление пира с интерфейса не должно вычитать его из прошлого.
func (s *Store) UserTraffic(ctx context.Context, userID, serverID int64, from, until, now time.Time) ([]DeviceHour, map[int64]bool, error) {
	// Агрегаты обновляются раз в пять минут. На стыке часов последний
	// пересчёт мог не захватить и конец предыдущего часа. Оба читаем
	// из дельт, без пересечения с агрегатами.
	cut := now.Truncate(time.Hour).Add(-time.Hour).Unix()
	// У скользящих суток неполный первый час. Дельты за такое
	// окно ещё доступны, поэтому отбираем их с точностью до секунды.
	if from.Unix()%3600 != 0 && !from.Before(now.Add(-24*time.Hour)) {
		cut = from.Unix()
	}
	rows, err := s.db.QueryContext(ctx, `
        WITH mine AS (
            SELECT p.id, d.id AS device FROM devices d JOIN peers p ON p.device_id = d.id
            WHERE d.user_id = ? AND d.deleted_at IS NULL
        )
        SELECT m.device, t.bucket, t.rx, t.tx
        FROM mine m JOIN traffic_1h t ON t.peer_id = m.id
        WHERE t.bucket >= ? AND t.bucket < ?
        UNION ALL
        SELECT m.device, t.ts - t.ts % 3600, SUM(t.rx), SUM(t.tx)
        FROM mine m JOIN traffic_raw t ON t.peer_id = m.id
        WHERE t.ts >= ? AND t.ts < ?
        GROUP BY 1, 2`, userID, from.Unix(), min(cut, until.Unix()), max(from.Unix(), cut), until.Unix())
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	var hours []DeviceHour
	for rows.Next() {
		var h DeviceHour
		if err := rows.Scan(&h.DeviceID, &h.TS, &h.Rx, &h.Tx); err != nil {
			return nil, nil, err
		}
		hours = append(hours, h)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	alive, err := s.aliveBuckets(ctx, serverID, from, 3600)
	return hours, alive, err
}
