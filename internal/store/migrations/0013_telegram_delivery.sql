DROP TRIGGER IF EXISTS awgdash_protect_pending;

-- У события с историческим notified_at исход неизвестен. Не возвращаем его в очередь.
CREATE INDEX events_pending ON events(ts,id) WHERE notified_at IS NULL;
CREATE TABLE telegram_delivery (
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  recipient TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('sent','disabled','repeat','rejected','retry')),
  attempts INTEGER NOT NULL,
  changed_at INTEGER NOT NULL,
  next_try INTEGER NOT NULL DEFAULT 0,
  api_code INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (event_id,recipient)
) WITHOUT ROWID;
CREATE INDEX telegram_retry ON telegram_delivery(recipient,next_try)
WHERE outcome='retry' AND api_code=429;
