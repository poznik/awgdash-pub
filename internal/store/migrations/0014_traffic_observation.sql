CREATE TABLE traffic_policy (
 id INTEGER PRIMARY KEY CHECK (id=1),
 version INTEGER NOT NULL,
 config TEXT NOT NULL
);
INSERT INTO traffic_policy VALUES(1,1,'{}');
CREATE TABLE traffic_policy_audit (
 version INTEGER PRIMARY KEY,
 ts INTEGER NOT NULL,
 actor TEXT NOT NULL,
 config TEXT NOT NULL
);
CREATE TABLE traffic_sample_binding (
 peer_id INTEGER PRIMARY KEY,
 device_id INTEGER NOT NULL,
 user_id INTEGER NOT NULL,
 address TEXT NOT NULL,
 generation INTEGER NOT NULL,
 budget INTEGER NOT NULL,
 at_ns INTEGER NOT NULL,
 quality TEXT NOT NULL
);
CREATE TABLE traffic_observed_points (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 at_ns INTEGER NOT NULL,
 peer_id INTEGER NOT NULL,
 device_id INTEGER NOT NULL,
 user_id INTEGER NOT NULL,
 budget INTEGER NOT NULL,
 bytes INTEGER NOT NULL,
 generation INTEGER NOT NULL,
 UNIQUE(at_ns,peer_id)
);
-- Предпросмотр выбирает сначала нужную привязку или бюджет владельца.
CREATE INDEX traffic_points_subject ON traffic_observed_points(user_id, device_id, generation, at_ns);
CREATE TABLE traffic_observations (
 scope TEXT NOT NULL,
 subject_id INTEGER NOT NULL,
 at_ns INTEGER NOT NULL,
 payload TEXT NOT NULL,
 PRIMARY KEY(scope,subject_id)
) WITHOUT ROWID;
CREATE TABLE traffic_observation_journal (
 scope TEXT NOT NULL,
 subject_id INTEGER NOT NULL,
 at_ns INTEGER NOT NULL,
 payload TEXT NOT NULL,
 PRIMARY KEY(at_ns,scope,subject_id)
) WITHOUT ROWID;


CREATE TABLE traffic_owner_generation (
 device_id INTEGER PRIMARY KEY,
 generation INTEGER NOT NULL
);
CREATE TRIGGER traffic_owner_generation_change AFTER UPDATE OF user_id ON devices
WHEN old.user_id<>new.user_id BEGIN
 INSERT INTO traffic_owner_generation VALUES(new.id,1)
 ON CONFLICT(device_id) DO UPDATE SET generation=generation+1;
END;
CREATE TABLE traffic_observed_days (
 day_ns INTEGER NOT NULL,
 end_ns INTEGER NOT NULL,
 device_id INTEGER NOT NULL,
 user_id INTEGER NOT NULL,
 generation INTEGER NOT NULL,
 bytes INTEGER NOT NULL DEFAULT 0,
 budget_bytes INTEGER NOT NULL DEFAULT 0,
 duration_ns INTEGER NOT NULL DEFAULT 0,
 budget_duration_ns INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(day_ns,device_id,user_id,generation)
) WITHOUT ROWID;
-- Drop the baseline even when an administrative change is reverted between polls.
CREATE TRIGGER traffic_device_baseline_change AFTER UPDATE OF user_id,interface_id,public_key,address,status,deleted_at ON devices
WHEN old.user_id<>new.user_id OR old.interface_id<>new.interface_id OR old.public_key<>new.public_key OR old.address<>new.address OR old.status<>new.status OR old.deleted_at IS NOT new.deleted_at BEGIN
 DELETE FROM traffic_sample_binding WHERE device_id=new.id;
END;
CREATE INDEX traffic_sample_binding_device ON traffic_sample_binding(device_id);
CREATE INDEX traffic_sample_binding_owner ON traffic_sample_binding(user_id);
CREATE TRIGGER traffic_user_baseline_change AFTER UPDATE OF status,deleted_at,expires_at ON users
WHEN old.status<>new.status OR old.deleted_at IS NOT new.deleted_at OR old.expires_at IS NOT new.expires_at BEGIN
 DELETE FROM traffic_sample_binding WHERE user_id=new.id;
END;

-- Identity high-water marks prevent SQLite rowid reuse after permanent purge.
CREATE TABLE traffic_identity_highwater (
 scope TEXT PRIMARY KEY,
 max_id INTEGER NOT NULL
) WITHOUT ROWID;
INSERT INTO traffic_identity_highwater SELECT 'device',COALESCE(MAX(id),0) FROM devices;
INSERT INTO traffic_identity_highwater SELECT 'user',COALESCE(MAX(id),0) FROM users;
CREATE TRIGGER traffic_identity_highwater_device AFTER INSERT ON devices BEGIN
 UPDATE traffic_identity_highwater SET max_id=MAX(max_id,new.id) WHERE scope='device';
END;
CREATE TRIGGER traffic_identity_highwater_user AFTER INSERT ON users BEGIN
 UPDATE traffic_identity_highwater SET max_id=MAX(max_id,new.id) WHERE scope='user';
END;
