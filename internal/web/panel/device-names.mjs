// Обе части в мужском роде. Сочетаний больше, чем устройств у одного владельца.
const adjectives = [
  'Умный', 'Ловкий', 'Быстрый', 'Мудрый', 'Смелый', 'Добрый', 'Зоркий', 'Яркий',
  'Лунный', 'Солнечный', 'Северный', 'Звёздный', 'Золотой', 'Рыжий', 'Снежный', 'Лесной',
  'Шустрый', 'Удачливый', 'Тихий', 'Важный', 'Бодрый', 'Славный', 'Могучий', 'Верный',
  'Сонный', 'Весёлый', 'Юркий', 'Отважный', 'Гордый', 'Спокойный', 'Ласковый', 'Дружелюбный',
];
const animals = [
  'Дикообраз', 'Енот', 'Бобр', 'Барсук', 'Медведь', 'Волк', 'Гепард', 'Тигр',
  'Кит', 'Дельфин', 'Тюлень', 'Пингвин', 'Олень', 'Заяц', 'Кролик', 'Ёж',
  'Филин', 'Орёл', 'Сокол', 'Снегирь', 'Пеликан', 'Журавль', 'Ястреб', 'Лебедь',
  'Лемур', 'Хомяк', 'Сурок', 'Бурундук', 'Соболь', 'Лис', 'Кот', 'Барс',
  'Лев', 'Лось', 'Верблюд', 'Слон', 'Носорог', 'Бизон', 'Ягуар', 'Бегемот',
];

export const normalizeName = value => value.trim().toLocaleLowerCase('ru').replaceAll('ё','е');

export function suggestDeviceName(owned, previous = '') {
  const used = new Set(owned.map(d => normalizeName(d.name)));
  used.add(normalizeName(previous));
  const count = adjectives.length * animals.length;
  const start = Math.floor(Math.random() * count);
  // Даже при большом числе занятых имён проверяем каждую пару максимум один раз.
  for (let offset = 0; offset < count; offset++) {
    const index = (start + offset) % count;
    const name = adjectives[Math.floor(index / animals.length)] + ' ' + animals[index % animals.length];
    if (!used.has(normalizeName(name))) return name;
  }
  return '';
}
