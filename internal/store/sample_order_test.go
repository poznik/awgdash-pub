package store

import (
	"context"
	"path/filepath"
	"testing"
	"time"
)

func TestSnapshotCursorAndGaps(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "snapshot.db")
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { s.Close() }()
	sid, err := s.UpsertLocalServer(ctx, "test", "test")
	if err != nil {
		t.Fatal(err)
	}
	id, err := s.UpsertInterface(ctx, sid, "awg-t0", InterfaceFacts{})
	if err != nil {
		t.Fatal(err)
	}
	t0 := time.Now().Truncate(time.Second).Add(741 * time.Millisecond)
	p := PeerSample{PublicKey: "A", Tx: 70_000_000_000, Rx: 1}
	stamp := Snapshot{At: t0, Source: "node:1", Sequence: 1, MaxGap: 45 * time.Second}
	apply := func(ps ...PeerSample) SampleResult {
		t.Helper()
		res, err := s.ApplySnapshot(ctx, id, stamp, ps, OnlineWindow)
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	apply(p)
	stamp.At = t0.Add(time.Second)
	if !apply().Ignored {
		t.Fatal("принят повтор номера с другим временем")
	}
	stamp.Sequence = 2
	stamp.At = t0
	if !apply().Ignored {
		t.Fatal("принята та же метка")
	}
	if ps, err := s.Peers(ctx, id, false); err != nil || len(ps) != 1 {
		t.Fatalf("устаревший снимок удалил пира %v", err)
	}
	stamp.At = t0.Add(15 * time.Second)
	if _, err := s.ApplySnapshot(ctx, id, stamp, []PeerSample{p, p}, OnlineWindow); err == nil {
		t.Fatal("дубли ключа не отклонены")
	}
	if apply().Ignored {
		t.Fatal("после отката курсор успел сдвинуться")
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	s = reopened
	if at, err := s.LastSampleAt(ctx, id); err != nil || !at.Equal(stamp.At) {
		t.Fatalf("курсор пустого снимка %v, ошибка %v", at, err)
	}
	if !apply(p).Ignored {
		t.Fatal("пустой снимок не защитил от повтора")
	}
	stamp.At = stamp.At.Add(time.Second)
	stamp.Sequence++
	p.Tx += 50_000_000_000
	if r := apply(p); r.Rows != 0 {
		t.Fatal("возврат пира начислил старые байты")
	}
	for i := 0; i < 3; i++ {
		stamp.At = stamp.At.Add(15 * time.Second)
		stamp.Sequence++
		p.Tx += 80_000_000_000
		switch i {
		case 0:
			stamp.Sequence++
		case 1:
			stamp.At = stamp.At.Add(46 * time.Second)
		case 2:
			stamp.Source = "node:2"
			stamp.Sequence = 1
		}
		if r := apply(p); r.Gap == "" || r.Rows != 0 || r.Ignored {
			t.Fatalf("разрыв %d: %+v", i, r)
		}
	}
	stamp.At = stamp.At.Add(time.Second)
	stamp.Sequence++
	p.Tx += 17
	apply(p)
	ps, err := s.Peers(ctx, id, false)
	if err != nil || len(ps) != 1 || ps[0].TxTotal != 17 {
		t.Fatalf("остаток разрыва попал в следующий замер %+v, %v", ps, err)
	}
}

func TestCursorMigrationAndLegacyDelivery(t *testing.T) {
	s := openTest(t)
	ctx := context.Background()
	sid, err := s.UpsertLocalServer(ctx, "test", "test")
	if err != nil {
		t.Fatal(err)
	}
	id, err := s.UpsertInterface(ctx, sid, "awg-t", InterfaceFacts{})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().Truncate(time.Second)
	if _, err := s.ApplySample(ctx, id, now, []PeerSample{{PublicKey: "A", Tx: 200}}, OnlineWindow); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec(`DROP TABLE sample_cursor; DROP TABLE telegram_delivery; DROP INDEX events_pending;
		DELETE FROM schema_migrations WHERE version LIKE '0012%' OR version LIKE '0013%';
		INSERT INTO events(ts,kind,notified_at) VALUES(1,'closed',2),(2,'open',NULL)`); err != nil {
		t.Fatal(err)
	}
	if err := s.migrate(); err != nil {
		t.Fatal(err)
	}
	if at, err := s.LastSampleAt(ctx, id); err != nil || !at.Equal(now.Add(time.Second-time.Nanosecond)) {
		t.Fatalf("миграция курсора %v: %v", at, err)
	}
	if q, err := s.PendingEvents(ctx, 10); err != nil || len(q) != 1 || q[0].Kind != "open" {
		t.Fatalf("очередь миграции %v: %v", q, err)
	}
}

func TestLegacyStopCannotCloseQueueDuringUpgrade(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "old.db")
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if _, err = st.db.Exec(`DROP TABLE telegram_delivery;DROP INDEX events_pending;
		DELETE FROM schema_migrations WHERE version='0013_telegram_delivery.sql';
		INSERT INTO events(ts,kind,notified_at) VALUES(1,'panel_stopped',2),(2,'delivered',NULL),(3,'spike',NULL)`); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := ProtectLegacyQueue(path); err != nil {
			t.Fatal(err)
		}
	}
	// До записи panel_stopped обычное подтверждение проходит. Затем старая версия
	// исполняет ровно тот же массовый UPDATE, что прежде делал SkipEventsBefore.
	if _, err := st.db.Exec(`UPDATE events SET notified_at=10 WHERE kind='delivered';
		INSERT INTO events(ts,kind) VALUES(4,'panel_stopped'),(5,'late');
		UPDATE events SET notified_at=11 WHERE notified_at IS NULL AND ts<11`); err != nil {
		t.Fatal(err)
	}
	if err := st.migrate(); err != nil {
		t.Fatal(err)
	}
	q, err := st.PendingEvents(ctx, 10)
	if err != nil || len(q) != 2 || q[0].Kind != "spike" || q[1].Kind != "late" {
		t.Fatalf("очередь при обновлении %+v: %v", q, err)
	}
	if err := ProtectLegacyQueue(path); err != nil {
		t.Fatal(err)
	}
	var triggers int
	if err := st.db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE name='awgdash_protect_pending'`).Scan(&triggers); err != nil || triggers != 0 {
		t.Fatalf("после обновления остался триггер %d: %v", triggers, err)
	}
}
