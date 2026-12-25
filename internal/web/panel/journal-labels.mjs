// Публичные подписи общие для сводки, карточек и журнала.
export const levels={info:'Информация',warn:'Предупреждение',crit:'Проблема'};
export const actors={admin:'Администратор',portal:'Пользователь портала',system:'Система',local:'На стенде',unknown:'Неизвестно'};
export const objects={server:'Узел',interface:'Интерфейс',user:'Пользователь',device:'Устройство',
  admin:'Администратор',panel:'Панель',settings:'Настройки',backup:'Резервная копия',traffic:'Лимиты'};
export const eventLabels={
  backup_ok:'Резервная копия создана',backup_failed:'Ошибка резервного копирования',
  counters_reset:'Сброс счётчиков',device_first_online:'Первое подключение устройства',
  device_created:'Устройство добавлено',device_deleted:'Устройство удалено',device_orphaned:'Устройство без пира',
  device_keys_rotated:'Ключи устройства перевыпущены',self_service_device:'Устройство добавлено через портал',
  self_service_rename:'Устройство переименовано через портал',self_service_delete:'Устройство удалено через портал',
  user_created:'Пользователь создан',user_deleted:'Пользователь удалён',user_restored:'Пользователь восстановлен',
  users_merged:'Пользователи объединены',user_expired:'Срок доступа истёк',user_link_reissued:'Личная ссылка перевыпущена',
  panel_started:'Панель запущена',panel_stopped:'Панель остановлена',purge:'Корзина очищена',
  speed_set:'Скорость ограничена',speed_removed:'Ограничение скорости снято',speed_error:'Ошибка ограничения скорости',
  traffic_spike:'Всплеск трафика',sample_gap:'Пропуск измерений',node_down:'Узел недоступен',
  node_up:'Связь восстановлена',iface_down:'Интерфейс отключён',iface_up:'Интерфейс запущен',
  iface_endpoint:'Задан адрес входа по умолчанию',iface_gone:'Интерфейс исчез',interface_mode:'Режим интерфейса изменён',
  handshake_drought:'Нет новых подключений',handshake_drought_ok:'Подключения возобновились',
  forecast_warn:'Прогноз предупреждения',forecast_pause:'Прогноз паузы доступа',forecast_slow:'Прогноз снижения скорости',
  load_high:'Высокая нагрузка',load_ok:'Нагрузка в норме',disk_high:'Мало места на диске',disk_ok:'Места на диске достаточно',
  mem_high:'Мало свободной памяти',mem_ok:'Память в норме',guard:'Запись отклонена',
  verify_failed:'Параметры обфускации различаются',verify_ok:'Параметры обфускации совпадают',
  telegram_test:'Проверка Telegram',tg_stranger:'Посторонний запрос к боту',passkey_clone:'Необычный вход по ключу',
};
export const actionLabels={
  'user.create':'Пользователь создан','user.update':'Настройки пользователя изменены','user.delete':'Пользователь удалён',
  'user.active':'Пользователь включён','user.disabled':'Пользователь отключён','user.link':'Ссылка обновлена',
  'user.link_reissued':'Личная ссылка перевыпущена','user.restore':'Пользователь восстановлен',
  'user.merge':'Пользователи объединены','user.access':'Условия доступа изменены','user.limits':'Лимиты изменены',
  'user.unlimited_on':'Безлимит включён','user.unlimited_off':'Лимиты пользователя восстановлены',
  'device.create':'Устройство добавлено','device.config_issued':'Конфигурация выдана','device.update':'Устройство изменено',
  'device.move':'Устройство передано','device.adopt':'Пир привязан','device.delete':'Устройство удалено',
  'device.disabled':'Устройство отключено','device.active':'Устройство включено','device.rotate_keys':'Ключи перевыпущены',
  'device.restore':'Устройство восстановлено','device.limits':'Правила устройства изменены',
  'admin.create':'Администратор добавлен','admin.delete':'Администратор удалён','admin.login':'Вход в панель',
  'admin.login_failed':'Неудачная попытка входа','admin.logout':'Выход из панели','admin.passwd':'Пароль изменён',
  'admin.passkey_add':'Ключ входа добавлен','admin.passkey_delete':'Ключ входа удалён',
  'admin.sessions_revoked':'Сеансы завершены','admin.totp_enabled':'Второй фактор включён',
  'admin.totp_failed':'Второй фактор не подтверждён','admin.totp_new':'Начата настройка второго фактора',
  'admin.totp_reset':'Второй фактор выключен',
  'interface.archive':'Интерфейс в архиве','interface.restore':'Интерфейс возвращён из архива',
  'interface.defaults':'Параметры по умолчанию изменены','interface.endpoints':'Адреса входа изменены',
  'interface.forget':'Интерфейс удалён','interface.mode':'Режим интерфейса изменён','interface.reconcile':'Сверка интерфейса',
  'server.delete':'Узел удалён','server.retire':'Узел выведен из парка','server.return':'Узел возвращён в парк',
  'server.limits':'Общие лимиты сервера изменены','interface.connection':'Параметры подключения изменены',
  'backup.now':'Создание резервной копии','panel.brand':'Название панели изменено',
  'settings.notify':'Настройки оповещений изменены','trash.purge':'Корзина очищена',
};
export const reasons={stale_data:'Недостоверные замеры',burst_warning:'Предупреждение',short_throttle:'Короткое превышение',
  daily_throttle:'Суточное превышение',daily_pause:'Пауза',relative_anomaly:'Рост расхода',manual_exception:'Исключение',
  ineligible:'Профиль не подходит',invalid_policy:'Конфликт правил'};

export const explanations={
  traffic_spike:'Сумма скачанного и отданного за час достигла порога оповещения. Повторные замеры могут относиться к тому же всплеску.',
  sample_gap:'Между замерами был перерыв. Расход за этот промежуток не начислен.',
  counters_reset:'Счётчик стал меньше предыдущего значения. Для этого направления начат новый отсчёт.',
  handshake_drought:'Интерфейс работает, но ранее активные устройства перестали подключаться. Проверьте последние рукопожатия у пиров.',
  handshake_drought_ok:'Устройства снова устанавливают соединения с интерфейсом.',
  node_down:'Хаб не получил ответ узла. Проверьте состояние узла и связь с хабом.',
  node_up:'Хаб снова получает данные узла.',
  load_high:'Средняя нагрузка узла превысила порог оповещения.',
  verify_failed:'Значения в файле конфигурации и на работающем интерфейсе различаются.',
  device_first_online:'Панель впервые зафиксировала рукопожатие этого устройства.',
  backup_ok:'Создание копии завершилось успешно. Имя и содержимое файла скрыты.',
  'device.config_issued':'Записан факт выдачи. Содержимое конфигурации и ключи скрыты.',
  'admin.login_failed':'Вход не выполнен. Введённые данные скрыты.',
};
export const outcomes={sent:'Telegram принял сообщение',disabled:'Оповещение выключено',repeat:'Повтор пропущен',
  rejected:'Telegram отклонил сообщение',retry:'Ожидается повторная отправка'};
const changes={max_devices:'Лимит устройств',self_service:'Самообслуживание',enabled:'Оповещения',closed:'Закрыто сеансов',
  users:'Пользователей',devices:'Устройств',interfaces:'Интерфейсов',peers:'Пиров',added:'Добавлено пиров',
  removed:'Снято пиров',updated:'Изменено пиров',renamed:'Переименовано',keepalive:'Интервал проверки связи, с',
  to_user_id:'Новый владелец, №',user_id:'Владелец, №',mode:'Режим',preset:'Профиль',kind:'Вид копии'};
const variants={phone:'Телефон или ноутбук',router:'Роутер',custom:'Вручную',own:'Управление',observe:'Наблюдение',
  full:'Полная',config:'Конфигурация'};
export function visibleChanges(values) {
  return Object.entries(values||{}).filter(([key])=>Object.hasOwn(changes,key)).map(([key,value])=>{
    if (key==='enabled'||key==='self_service') value=value?'Включено':'Выключено';
    else if (!Number.isInteger(value)) value=Object.hasOwn(variants,value)?variants[value]:'Скрыто';
    return [changes[key],value];
  });
}
