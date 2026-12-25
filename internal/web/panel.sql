-- Один SELECT фиксирует и момент расчёта, и версию базы. Сырые замеры
-- остаются на хабе. Дельты tx/rx меняем местами для взгляда с устройства.
WITH
clock AS (
  SELECT unixepoch() AS t, unixepoch() / 3600 * 3600 - 3600 AS cut,
    (unixepoch()-86400+3599)/3600*3600 AS full_start,
    unixepoch() / 86400 * 86400 - 29*86400 AS first
),
fleet AS (
  SELECT s.id,s.slug,s.title,lower(s.country) AS flag,s.transport,s.reboot_required,s.awgdash_version,
    h.ts,h.cpu,h.mem_used,h.mem_total,h.disk_used,h.disk_total,h.net_rx_bps,h.net_tx_bps,h.load1
  FROM servers s LEFT JOIN host_metrics h ON h.server_id=s.id AND h.ts=(
    SELECT max(m.ts) FROM host_metrics m WHERE m.server_id=s.id)
  WHERE s.retired_at IS NULL AND s.enabled=1 ORDER BY s.id
),
-- Данные «Парка» отделены от карточек «Сегодня». В историю интерфейса
-- входят все его пиры, в том числе снятые и не привязанные к устройству.
park_nodes AS (
  SELECT * FROM servers WHERE enabled=1 OR retired_at IS NOT NULL
),
park_links AS (
  SELECT i.*, CASE WHEN json_valid(last_verify) THEN last_verify ELSE '{}' END AS verified
  FROM interfaces i JOIN park_nodes n ON n.id=i.server_id WHERE :slug='' OR n.slug=:slug
),
-- Край скользящих суток берём с точностью до секунды, последние
-- два часа из исходных дельт, завершённые часы из штатного rollup.
-- На новом хабе до первого rollup остаётся только исходный ряд.
subjects AS MATERIALIZED (
  SELECT p.id AS peer, p.interface_id AS link, d.id AS device
  FROM peers p LEFT JOIN gear d ON d.id=p.device_id
  WHERE (:view='node' AND p.interface_id IN (SELECT id FROM park_links))
    OR (:view<>'node' AND d.id IS NOT NULL AND (:owner=0 OR d.user_id=:owner))
),
day_points AS MATERIALIZED (
  SELECT peer,link,device,r.ts,r.tx,r.rx FROM clock c CROSS JOIN subjects o
  CROSS JOIN traffic_raw r ON r.peer_id=o.peer AND r.ts>=c.t-86400 AND r.ts<c.full_start
  WHERE :view<>'profile'
  UNION ALL
  SELECT peer,link,device,h.bucket,h.tx,h.rx FROM clock c CROSS JOIN subjects o
  CROSS JOIN traffic_1h h ON h.peer_id=o.peer AND h.bucket>=c.full_start AND h.bucket<c.cut
  WHERE :view<>'profile'
  UNION ALL
  SELECT peer,link,device,r.ts,r.tx,r.rx FROM clock c CROSS JOIN subjects o
  CROSS JOIN traffic_raw r ON r.peer_id=o.peer AND r.ts>=
    CASE WHEN :view='profile' THEN c.t-60
      WHEN EXISTS (SELECT 1 FROM traffic_1h h WHERE h.peer_id=o.peer AND h.bucket>=c.full_start AND h.bucket<c.cut)
      THEN c.cut ELSE c.full_start END AND r.ts<=c.t
),
park_recent AS (
  SELECT link,CASE WHEN ts>=t-3600 THEN ts ELSE ts/3600*3600 END AS slot,
    sum(tx) AS down,sum(rx) AS up
  FROM day_points,clock GROUP BY 1,2
),
park_hours AS (
  SELECT link,h.bucket AS slot,sum(h.tx) AS down,sum(h.rx) AS up
  FROM clock CROSS JOIN subjects o CROSS JOIN traffic_1h h
    ON h.peer_id=o.peer AND h.bucket>=first AND h.bucket<cut GROUP BY 1,2
),
park_peer_day AS (
  SELECT peer AS peer_id,sum(tx) AS down,sum(rx) AS up,
    sum(iif(ts>t-60,tx,0)) AS lastDown,sum(iif(ts>t-60,rx,0)) AS lastUp
  FROM clock,day_points GROUP BY peer
),
-- Из файла и последней проверки берём только известные поля.
park_params AS (
  SELECT i.id,j.key,j.value AS file,json_extract(i.verified,'$.runtime.'||j.key) AS runtime
  FROM park_links i,json_each(i.obfuscation) j
  WHERE j.key IN ('Jc','Jmin','Jmax','S1','S2','S3','S4','H1','H2','H3','H4','I1')
),
people AS (
  SELECT id,name,status,max_devices,expires_at,allowed_interfaces,
    EXISTS(SELECT 1 FROM user_links l WHERE l.user_id=u.id AND l.revoked_at IS NULL) AS shared
  FROM users u WHERE deleted_at IS NULL ORDER BY id
),
gear AS (
  SELECT d.id,
    d.name,
    replace(d.address,'/32','') AS address,
    d.user_id,d.interface_id,d.status
  FROM devices d JOIN people u ON u.id=d.user_id WHERE d.deleted_at IS NULL
),
owners AS (
  SELECT p.id AS peer, d.id AS device FROM peers p JOIN gear d ON d.id=p.device_id WHERE (:owner=0 OR d.user_id=:owner)
),
-- Время и объёмы одной и той же выборки для графика и списка.
hours AS (
  SELECT r.ts / 3600 * 3600 AS bucket,r.device,sum(r.tx) AS down,sum(r.rx) AS up,
    sum(iif(r.ts>c.t-60,r.tx,0)) AS lastDown,sum(iif(r.ts>c.t-60,r.rx,0)) AS lastUp
  FROM clock c,day_points r GROUP BY 1,2
),
-- Как в Store.UserTraffic, два последних часа дополняем из traffic_raw.
-- Строки до границы берём только из часовых агрегатов.
history AS (
  SELECT h.bucket,o.device,h.tx,h.rx FROM clock c CROSS JOIN owners o CROSS JOIN traffic_1h h
  ON h.peer_id=o.peer AND h.bucket>=iif(:owner=0,c.first,c.t/3600*3600-366*86400) AND h.bucket<c.cut
  UNION ALL
  SELECT bucket,device,down,up FROM hours,clock WHERE bucket>=cut
),
days AS (
  SELECT bucket/86400*86400 AS day,device,sum(tx) AS down,sum(rx) AS up
  FROM history,clock WHERE bucket>=first GROUP BY 1,2
),
links AS (
  SELECT i.id,i.name,i.mode,i.server_id,i.status,i.subnet,i.unit_active,i.last_verify_ok,
    i.last_seen_at,i.last_verified_at,count(p.id)-count(p.device_id) AS missing,
    count(*) FILTER (WHERE ps.last_handshake>=c.t-86400) AS recent,
    count(*) FILTER (WHERE ps.last_handshake>=c.t-180) AS online,
    max(ps.last_handshake) AS seen,max(ps.sampled_at) AS sample
  FROM interfaces i JOIN fleet s ON s.id=i.server_id CROSS JOIN clock c
  LEFT JOIN peers p ON p.interface_id=i.id AND p.removed_at IS NULL
  LEFT JOIN peer_state ps ON ps.peer_id=p.id
  WHERE i.status<>'archived' GROUP BY i.id
),
-- Свободный текст событий может содержать ключи, пути и адреса.
-- В обзор идут только тип, время, ссылки на объекты и числовое значение.
event_history AS (
  SELECT id,ts,kind,severity,server_id,interface_id,user_id,device_id,notified_at,
    CASE WHEN kind='traffic_spike' AND instr(message,'прокачало ') AND instr(message,' ГБ')
      THEN CAST(substr(message,instr(message,'прокачало ')+length('прокачало ')) AS REAL) END AS gb
  FROM events
),
recent AS (
  SELECT id,ts,kind,severity,server_id,interface_id,user_id,device_id,gb
  FROM event_history WHERE id IN (SELECT id FROM events ORDER BY ts DESC,id DESC LIMIT 5)
    OR id IN (SELECT id FROM (
      SELECT id,row_number() OVER (PARTITION BY server_id ORDER BY ts DESC,id DESC) AS rn
      FROM events WHERE server_id IN (SELECT id FROM fleet)
    ) WHERE rn<=5)
),
forecast AS (
  SELECT -row_number() OVER (ORDER BY j.at_ns DESC,j.scope,j.subject_id) AS id,
    j.at_ns/1000000000 AS ts,
    CASE WHEN json_extract(payload,'$.Decision.Action.Pause') THEN 'forecast_pause'
         WHEN json_extract(payload,'$.Decision.Action.Down') OR json_extract(payload,'$.Decision.Action.Up')
           THEN 'forecast_slow' ELSE 'forecast_warn' END AS kind,
    'forecast' AS severity,i.server_id,i.id AS interface_id,
    json_extract(payload,'$.UserID') AS user_id,d.id AS device_id,
    json_extract(payload,'$.Decision.Usage.H24')/1e9 AS gb
  FROM traffic_observation_journal j LEFT JOIN gear d ON j.scope='device' AND j.subject_id=d.id
  LEFT JOIN links i ON i.id=d.interface_id
  WHERE json_extract(payload,'$.Decision.Action.Pause') OR json_extract(payload,'$.Decision.Action.Down')
     OR json_extract(payload,'$.Decision.Action.Up') OR json_extract(payload,'$.Decision.Warning')
     OR json_extract(payload,'$.Decision.Anomaly')
  ORDER BY ts DESC LIMIT 5
),
journal AS (SELECT * FROM recent UNION ALL SELECT * FROM forecast ORDER BY ts DESC,id DESC),
-- Разбираем детали на хабе. В снимок не попадают поля произвольного
-- содержания, полные IP, имена из старых записей и адресаты Telegram.
audit_source AS (
  SELECT a.id,a.ts,a.action,a.target_type,a.target_id,
    CASE WHEN a.actor IN ('admin','system') THEN a.actor
      WHEN a.actor LIKE 'user:%' THEN 'portal' ELSE 'unknown' END AS actor,
    CASE WHEN a.actor LIKE 'user:%' THEN CAST(substr(a.actor,6) AS INTEGER) END AS author,
    CASE WHEN a.ip='' THEN ''
      WHEN a.ip NOT GLOB '*[^0-9.]*' AND a.ip GLOB '*.*.*.*'
        THEN substr(a.ip,1,instr(a.ip,'.')+instr(substr(a.ip,instr(a.ip,'.')+1),'.'))||'×.×'
      WHEN instr(a.ip,':') THEN 'IPv6 · скрыт' ELSE 'Скрыт' END AS masked,
    CASE WHEN json_valid(a.details) THEN a.details ELSE '{}' END AS params,
    CASE WHEN a.target_type='user' THEN a.target_id ELSE d.user_id END AS owner,
    CASE WHEN a.target_type='device' THEN a.target_id END AS device
  FROM audit_log a LEFT JOIN devices d ON a.target_type='device' AND d.id=a.target_id
),
actions AS (
  SELECT *, (SELECT json_group_object(key,value) FROM json_each(params) WHERE
    (type IN ('integer','true','false') AND key IN ('devices','users','interfaces','peers','max_devices',
      'self_service','added','removed','updated','closed','keepalive','enabled','renamed','to_user_id','user_id'))
    OR (key='mode' AND value IN ('observe','own'))
    OR (key='preset' AND value IN ('phone','router','custom'))
    OR (key='kind' AND value IN ('config','full'))) AS changes
  FROM audit_source
),
observed AS (
  SELECT 1 AS current,scope,subject_id,at_ns,payload FROM traffic_observations
  UNION ALL SELECT 0,scope,subject_id,at_ns,payload FROM traffic_observation_journal
),
-- Рукопожатие может обнулиться при перезапуске интерфейса. Последний
-- трафик ищем на всех трёх горизонтах, как в Store.LastTrafficAt.
last_activity AS MATERIALIZED (
  SELECT peer AS peer_id,nullif(max(
    coalesce((SELECT ts FROM traffic_raw WHERE peer_id=o.peer AND rx+tx>0 ORDER BY ts DESC LIMIT 1),0),
    coalesce((SELECT bucket FROM traffic_5m WHERE peer_id=o.peer AND rx+tx>0 ORDER BY bucket DESC LIMIT 1),0),
    coalesce((SELECT bucket FROM traffic_1h WHERE peer_id=o.peer AND rx+tx>0 ORDER BY bucket DESC LIMIT 1),0)),0) AS ts,
    (SELECT sum(rx+tx) FROM traffic_raw WHERE peer_id=o.peer AND ts>t-300) AS growth
  FROM owners o,clock WHERE :view='profile'
),
device_stats AS (
  SELECT o.device,max(p.removed_at IS NULL) AS present,max(ps.sampled_at) AS sample,
    max(ps.first_handshake_at) AS connected,max(l.ts) AS lastTraffic,sum(l.growth) AS growth,
    sum(ps.tx_total) AS allDown,sum(ps.rx_total) AS allUp
  FROM owners o JOIN peers p ON p.id=o.peer
  LEFT JOIN peer_state ps ON ps.peer_id=p.id LEFT JOIN last_activity l ON l.peer_id=p.id
  GROUP BY o.device
)
SELECT json_object(
  'at',t,'midnight',first+29*86400,
  'brand',(SELECT value FROM settings WHERE key='brand'),
  -- Только состояние и даты. Строки ключей, сеансов и текст ошибок не покидают хаб.
  'preferences',CASE WHEN :view='settings' THEN json_object(
    'login',(SELECT json_object('last',last_login_at,'second',totp_enabled,
      'keys',(SELECT json_group_array(json_object('created',created_at,'used',last_used_at))
        FROM passkeys WHERE admin_id=a.id)) FROM admins a WHERE (SELECT count(*) FROM admins)=1),
    'notify',(SELECT json_object('enabled',json_extract(value,'$.enabled'),
      'quiet',json_extract(value,'$.quiet_enabled'),'from',json_extract(value,'$.quiet_from'),
      'to',json_extract(value,'$.quiet_to'),
      'off',(SELECT json_group_array(j.value) FROM json_each(s.value,'$.off') j
        WHERE j.value IN ('device_first_online','self_service_device','self_service_rename','self_service_delete',
          'device_created','device_deleted','user_created','user_deleted','traffic_spike','sample_gap','counters_reset','panel_started','purge')))
      FROM settings s WHERE key='notify'),
    'backup',(SELECT json_object('ts',ts,'ok',kind='backup_ok',
      'kind',CASE WHEN message LIKE 'копия config %' THEN 'config' WHEN message LIKE 'копия full %' THEN 'full' END)
      FROM events WHERE kind IN ('backup_ok','backup_failed') ORDER BY ts DESC,id DESC LIMIT 1),
    'scpError',(SELECT max(ts) FROM events WHERE kind='backup_scp_failed')) END,
  'system',coalesce((SELECT json_extract(config,'$.SystemUserID') FROM traffic_policy WHERE id=1),0),
  'thresholds',(SELECT json_object('disk',json_extract(value,'$.disk_high'),'mem',json_extract(value,'$.mem_high'),
    'load',json_extract(value,'$.load_high'),'drought',json_extract(value,'$.drought_min'),
    'spike',json_extract(value,'$.spike_gb')) FROM settings WHERE key='notify'),
  'nodes',(SELECT json_group_array(json_object(
    'id',id,'slug',slug,'title',title,'flag',flag,'hub',transport='local','reboot',reboot_required,
    'version',awgdash_version,'ts',ts,'cpu',round(cpu,1),'mem',round(100.*mem_used/mem_total,1),
    'disk',round(100.*disk_used/disk_total,1),'rx',net_rx_bps,'tx',net_tx_bps,'load',load1)) FROM fleet),
  'interfaces',(SELECT json_group_array(json_object('id',id,'name',name,'node',server_id,'mode',mode,
    'subnet',iif(mode='own',subnet,''),'status',status,'active',unit_active,'ok',last_verify_ok,
    'online',online,'missing',missing,'seen',seen,'recent',recent,'sample',sample,'checked',last_verified_at)) FROM links),
  'users',CASE WHEN :view IN ('pulse','history','profile','settings') THEN json('[]') ELSE (SELECT json_group_array(json_object('id',id,'name',name,'status',status,'max',max_devices,
    'expires',expires_at,'allowed',allowed_interfaces,'shared',shared)) FROM people) END,
  'logbook',CASE WHEN :view='journal' THEN json_object(
    'events',(SELECT json_group_array(json_object('id',id,'ts',ts,'kind',kind,'severity',severity,
      'node',server_id,'interface',interface_id,'user',user_id,'device',device_id,'gb',gb,'processed',notified_at,
      'delivery',(SELECT json_group_array(json_object('outcome',outcome,'attempts',attempts,'ts',changed_at,
        'retry',next_try,'code',api_code)) FROM telegram_delivery WHERE event_id=e.id)))
      FROM (SELECT * FROM event_history ORDER BY ts DESC,id DESC) e),
    'actions',(SELECT json_group_array(json_object('id',id,'ts',ts,'kind',action,'actor',actor,'author',author,
      'object',target_type,'target',target_id,'user',owner,'masked',masked,'changes',json(changes)))
      FROM (SELECT * FROM actions ORDER BY ts DESC,id DESC))
  ) END,
  -- Поля для поиска и фильтров остаются за пределами обзора «Сегодня».
  'park',CASE WHEN :view IN ('journal','observations') THEN json_object(
    'nodes',(SELECT json_group_array(json_object('id',id,'slug',slug,'title',title,'retired',retired_at)) FROM park_nodes),
    'links',(SELECT json_group_array(json_object('id',id,'node',server_id,'name',name)) FROM park_links))
    WHEN :view='node' THEN json_object(
    'nodes',(SELECT json_group_array(json_object(
      'id',s.id,'slug',s.slug,'title',s.title,'flag',lower(s.country),'hub',s.transport='local',
      'reboot',s.reboot_required,'version',s.awgdash_version,'kernel',s.kernel,
      'awg',rtrim(substr(s.awg_version,1,instr(s.awg_version||'http','http')-1),' -'),
      'retired',s.retired_at,'contact',s.last_seen_at,
      'db',CASE WHEN s.transport='local' THEN (SELECT page_size*page_count FROM pragma_page_size,pragma_page_count) END,
      'peerCount',(SELECT count(*) FROM peers p JOIN interfaces i ON i.id=p.interface_id WHERE i.server_id=s.id),
      'trashed',(SELECT count(*) FROM devices d JOIN interfaces i ON i.id=d.interface_id WHERE i.server_id=s.id AND d.deleted_at IS NOT NULL)))
      FROM park_nodes s),
    'metrics',(SELECT json_group_array(json_array(server_id,ts,round(cpu,2),mem_used,mem_total,
      disk_used,disk_total,net_rx_bps,net_tx_bps,round(load1,2))) FROM (
        SELECT * FROM host_metrics WHERE ts BETWEEN first AND t AND server_id=(SELECT id FROM servers WHERE slug=:slug) ORDER BY server_id,ts)),
    'links',(SELECT json_group_array(json_object(
      'id',i.id,'node',i.server_id,'name',i.name,'mode',i.mode,'status',i.status,'active',i.unit_active,
      'stack',i.stack,'subnet',i.subnet,'port',i.listen_port,'mtu',i.mtu,'address',i.server_address,
      'path',i.conf_path,'keyHint',i.server_public_key,
      'psk',i.psk_enabled,'save',i.save_config,'amnezia',i.is_awg,'seenAt',i.last_seen_at,
      'ok',i.last_verify_ok,'checked',i.last_verified_at,
      'matched',json_extract(i.verified,'$.matched'),'total',json_extract(i.verified,'$.total'),
      'fields',(SELECT json_group_object(key,json_array(
        file,
        runtime,
        EXISTS(SELECT 1 FROM json_each(i.verified,'$.diffs') x WHERE json_extract(x.value,'$.key')=a.key)))
        FROM park_params a WHERE a.id=i.id),
      'dns',i.default_dns,'keepalive',i.default_keepalive,'allowed',i.default_allowed_ips,
      'endpoints',(SELECT json_group_array(json_object(
        'label',json_extract(e.value,'$.label'),'host',json_extract(e.value,'$.host'),
        'primary',json_extract(e.value,'$.primary'),'port',json_extract(e.value,'$.port')))
        FROM json_each(i.endpoints) e),
      'lifetime',(SELECT sum(ps.tx_total+ps.rx_total) FROM peers p JOIN peer_state ps ON ps.peer_id=p.id WHERE p.interface_id=i.id)))
      FROM park_links i),
    'peers',(SELECT json_group_array(json_object('id',p.id,'link',p.interface_id,'device',p.device_id,
      'address',CASE WHEN p.allowed_ips NOT GLOB '*[^a-fA-F0-9:./, ]*' THEN p.allowed_ips ELSE '' END,
      'pub',iif(p.device_id IS NULL,p.public_key,NULL),'inFile',p.in_conf,'sameKey',p.public_key=d.public_key,'seen',ps.last_handshake,
      'first',ps.first_handshake_at,'sample',ps.sampled_at,'ever',ps.rx_total+ps.tx_total>0,
      'down',coalesce(b.down,0),'up',coalesce(b.up,0),'lastDown',coalesce(b.lastDown,0),'lastUp',coalesce(b.lastUp,0)))
      FROM peers p LEFT JOIN peer_state ps ON ps.peer_id=p.id LEFT JOIN devices d ON d.id=p.device_id
      LEFT JOIN park_peer_day b ON b.peer_id=p.id WHERE p.removed_at IS NULL AND p.interface_id IN (SELECT id FROM park_links)),
    'recent',(SELECT json_group_array(json_array(link,slot,down,up)) FROM park_recent),
    'hours',CASE WHEN :view='node' THEN (SELECT json_group_array(json_array(link,slot,down,up)) FROM park_hours) END
  ) END,
  'directory',CASE WHEN :view='users' THEN json_object(
    'profiles',(SELECT json_group_array(json_object('id',id,'self',self_service,'created',created_at,
      'note',note))
      FROM users WHERE deleted_at IS NULL),
    'seen',(SELECT json_group_object(device,latest) FROM (
      SELECT o.device,max(ps.last_handshake) AS latest FROM owners o
      JOIN peers p ON p.id=o.peer AND p.removed_at IS NULL
      JOIN peer_state ps ON ps.peer_id=o.peer GROUP BY o.device))
  ) END,
  'panel',CASE WHEN :view IN ('observations','profile','limits','history') THEN json_object(
    'observedSince',coalesce(json_extract(:policy,'$.SpeedSince')/1000000000,(SELECT min(at_ns)/1000000000 FROM traffic_observed_points)),
    'speed',CASE WHEN :view IN ('limits','profile') THEN json((SELECT value FROM settings WHERE key='speed_status')) END,
    'speedHistory',CASE WHEN :view='limits' THEN (SELECT json_group_array(json_object(
      'node',server_id,'id',id,'ts',ts,'device',device_id,'owner',user_id,'confirmed',1,
      'kind',CASE kind WHEN 'speed_set' THEN 'set' ELSE 'removed' END,
      'group',json_extract(payload,'$.group'),'down',json_extract(payload,'$.down'),'up',json_extract(payload,'$.up')))
      FROM (SELECT * FROM events WHERE kind IN ('speed_set','speed_removed') ORDER BY id DESC LIMIT 1000)) END,
    'defaults',CASE WHEN :view='profile' THEN (SELECT json_group_array(json_object(
      'id',i.id,'dns',i.default_dns,'mtu',i.mtu,'keepalive',i.default_keepalive,'allowed',i.default_allowed_ips,
      'port',i.listen_port,'endpoints',(SELECT json_group_array(json_object(
        'label',json_extract(e.value,'$.label'),'host',json_extract(e.value,'$.host'),'primary',json_extract(e.value,'$.primary'),'port',json_extract(e.value,'$.port')))
        FROM json_each(i.endpoints) e)))
      FROM interfaces i JOIN links l ON l.id=i.id) END,
    'devices',CASE WHEN :view IN ('profile','limits') THEN (SELECT json_group_array(json_object('id',d.id,'preset',d.preset,
      'canIssue',d.private_key<>'','iface',i.name,'host',i.server_id,
      'created',d.created_at,'issued',d.issued_at,'issues',d.issue_count,
      'dns',json_extract(d.overrides,'$.dns'),'allowed',json_extract(d.overrides,'$.allowed_ips'),
      'mtu',json_extract(d.overrides,'$.mtu'),'keepalive',json_extract(d.overrides,'$.keepalive'),
      'sample',s.sample,'present',s.present,'firstSeen',s.connected,'lastTraffic',s.lastTraffic,
      'allDown',s.allDown,'allUp',s.allUp,'growth',s.growth,
      'bound',EXISTS(SELECT 1 FROM peers p WHERE p.device_id=d.id AND p.interface_id=i.id
        AND p.public_key=d.public_key AND p.in_conf=1 AND p.removed_at IS NULL AND trim(p.allowed_ips)=d.address||'/32')))
      FROM devices d JOIN gear g ON g.id=d.id JOIN interfaces i ON i.id=d.interface_id
      LEFT JOIN device_stats s ON s.device=d.id) END,
    'policy',json(:policy),
    'exempt',CASE WHEN :view IN ('profile','limits') THEN (SELECT json_group_object(e.key,json_object('until',unixepoch(json_extract(e.value,'$.Until')),
      'always',json_extract(e.value,'$.UntilClear'),'budget',json_extract(e.value,'$.IncludeBudget'),
      'reason',json_extract(e.value,'$.Reason')))
      FROM traffic_policy t,json_each(t.config,'$.Exemptions') e) END,
    'observations',CASE WHEN :view IN ('observations','profile','limits') THEN (SELECT json_group_array(json_object(
      'current',current,'scope',scope,'id',subject_id,'ts',at_ns/1000000000,'ns',at_ns%1000000000,
      'owner',json_extract(payload,'$.UserID'),'quality',json_extract(payload,'$.Quality'),
      'usage',json_extract(payload,'$.Decision.Usage'),'action',json_extract(payload,'$.Decision.Action'),
      'warn',json_extract(payload,'$.Decision.Warning'),'anomaly',json_extract(payload,'$.Decision.Anomaly'),
      'reasons',json_extract(payload,'$.Decision.Reasons'),'review',unixepoch(json_extract(payload,'$.Decision.ReviewAt'))))
      FROM (SELECT * FROM observed WHERE current=1 OR :view IN ('journal','observations','profile') ORDER BY at_ns DESC)) END,
    'log',CASE WHEN :view='profile' THEN (SELECT json_group_array(json_object('ts',ts,'action',action,'owner',CAST(owner AS INTEGER),'device',device))
      FROM (SELECT * FROM actions WHERE owner IN (SELECT id FROM people) ORDER BY ts DESC)) END,
    'series',CASE WHEN :view='history' THEN (SELECT json_group_array(json_array(bucket,device,tx,rx)) FROM history) END,
    'alive',CASE WHEN :view='history' THEN (SELECT json_group_array(hour) FROM (
      SELECT DISTINCT h.ts/3600*3600 AS hour FROM host_metrics h JOIN fleet f ON h.server_id=f.id
      WHERE f.transport='local' AND h.ts BETWEEN t-366*86400 AND t)) END
  ) END,
  'devices',CASE WHEN :view IN ('pulse','history','profile','settings') THEN json('[]') ELSE (SELECT json_group_array(json_object('id',id,'name',name,'owner',user_id,
    'interface',interface_id,'address',address,'status',status)) FROM gear) END,
  'events',CASE WHEN :view='today' THEN (SELECT json_group_array(json_object('id',id,'ts',ts,'kind',kind,'severity',severity,
    'node',server_id,'interface',interface_id,'user',user_id,'device',device_id,'gb',gb)) FROM journal) END,
  'hours',CASE WHEN :view IN ('today','users','history','profile') THEN (SELECT json_group_array(json_array(bucket,device,down,up,lastDown,lastUp)) FROM hours) ELSE json('[]') END,
  'days',CASE WHEN :view='today' THEN (SELECT json_group_array(json_array(day,device,down,up)) FROM days) END,
  'heartbeat',CASE WHEN :view='today' THEN (SELECT json_group_array(hour) FROM (
    SELECT DISTINCT h.ts/3600*3600 AS hour FROM host_metrics h JOIN fleet f ON h.server_id=f.id
    WHERE f.transport='local' AND h.ts BETWEEN first AND t)) END
) FROM clock;
