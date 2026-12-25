-- Курсор интерфейса сохраняется и при пустом списке пиров.
CREATE TABLE sample_cursor (
    interface_id INTEGER PRIMARY KEY REFERENCES interfaces(id) ON DELETE CASCADE,
    at_ns INTEGER NOT NULL,
    source TEXT NOT NULL,
    seq INTEGER NOT NULL
);

-- До миграции время округлялось до секунды. Не брать повторно остаток этой секунды.
INSERT INTO sample_cursor(interface_id, at_ns, source, seq)
SELECT p.interface_id, MAX(ps.sampled_at)*1000000000+999999999, '', 0
FROM peers p JOIN peer_state ps ON ps.peer_id=p.id GROUP BY p.interface_id;
