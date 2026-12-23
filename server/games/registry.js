const { HeadsUpGame } = require('./headsup');
const { StopClockGame } = require('./stop-clock');
const { PublicGoodsGame } = require('./public-goods');
const { WerewordsGame } = require('./werewords');
const { FakinItGame } = require('./fakin-it');
const { AvalonGame } = require('./avalon');
const { FishbowlGame } = require('./fishbowl');
const { DowrGame } = require('./dowr');

/**
 * Central catalog of all games in the Group Games Hub.
 * Dedicated game subagents add new games by dropping a module into `server/games/`
 * and registering its metadata + `create` factory here.
 */
const GAME_REGISTRY = [
  {
    id: 'headsup',
    nameFa: 'هدزآپ فارسی',
    nameEn: 'Farsi Heads Up!',
    emoji: '🎯',
    mode: 'teams | ffa | solo',
    minPlayers: 2,
    maxPlayers: 16,
    status: 'live',
    supportsMidGameJoin: true,
    descriptionFa: 'گوشی رو بذار روی پیشونیت و با راهنمایی دوستات و تکون دادن سر کلمه‌های فارسی رو حدس بزن!',
    create: (room, broadcastFn, hooks) => new HeadsUpGame(room, broadcastFn, hooks),
  },
  {
    id: 'stop-clock',
    nameFa: 'ساعت مخفی',
    nameEn: 'Stop Clock',
    emoji: '⏱️',
    mode: 'ffa',
    minPlayers: 2,
    maxPlayers: 16,
    status: 'live',
    supportsMidGameJoin: false,
    descriptionFa: 'شمارش معکوس پنهان! هر کی دیرتر بزنه حذف می‌شه و کمترین اختلاف زمان برنده است.',
    create: (room, broadcastFn, hooks) => new StopClockGame(room, broadcastFn, hooks),
  },
  {
    id: 'werewords-insider',
    nameFa: 'گرگینه کلمات',
    nameEn: 'Werewords',
    emoji: '🐺',
    mode: 'ffa',
    minPlayers: 4,
    maxPlayers: 16,
    status: 'live',
    supportsMidGameJoin: false,
    descriptionFa: 'با سوال بله و نه کلمه مخفی رو پیدا کن — مراقب گرگینه‌ها و مرلین باش!',
    create: (room, broadcastFn, hooks) => new WerewordsGame(room, broadcastFn, hooks),
  },
  {
    id: 'fakin-it',
    nameFa: 'تابلو نکن!',
    nameEn: "Fakin' It",
    emoji: '🕵️',
    mode: 'ffa',
    minPlayers: 1, // TEMP: lowered from 4 for solo/small testing
    maxPlayers: 16,
    status: 'live',
    supportsMidGameJoin: true,
    descriptionFa: 'همه همزمان یه حرکت حضوری انجام می‌دن جز جاسوس! کی داره از رو بقیه تقلید می‌کنه؟',
    create: (room, broadcastFn, hooks) => new FakinItGame(room, broadcastFn, hooks),
  },
  {
    id: 'public-goods',
    nameFa: 'صندوق حبابی و گلدن بالز',
    nameEn: 'Bubble Pot & Golden Balls',
    emoji: '💰',
    mode: 'ffa',
    minPlayers: 2,
    maxPlayers: 16,
    status: 'live',
    supportsMidGameJoin: true,
    descriptionFa: 'با ۲۰ سکه شروع کن! اگه کل صندوق بین کف و سقف بمونه سکه‌هات ۲× می‌شه؛ کم باشه مالیات رکود روی ۰ و زیاد باشه حباب می‌ترکه — آخرش فینال تقسیم یا دزدی!',
    create: (room, broadcastFn, hooks) => new PublicGoodsGame(room, broadcastFn, hooks),
  },
  {
    id: 'mind-lab',
    nameFa: 'آزمایشگاه ذهن',
    nameEn: 'Mind Lab Game-Theory Arena',
    emoji: '🧠',
    mode: 'game-theory',
    minPlayers: 4,
    maxPlayers: 16,
    status: 'planned',
    supportsMidGameJoin: true,
    descriptionFa: 'مینی‌گیم‌های نظریه بازی، حراج، مزایده و استراتژی جمعی برای ذهن‌های تیز!',
    create: null,
  },
  {
    id: 'avalon',
    nameFa: 'آوالون',
    nameEn: 'Avalon',
    emoji: '⚔️',
    mode: 'teams',
    minPlayers: 1, // TEMP: lowered from 5 for solo/small testing
    maxPlayers: 12,
    status: 'live',
    supportsMidGameJoin: false,
    descriptionFa: 'تیم خوب در برابر تیم بد! تیم ماموریت بساز، رای بده و حواست به مرلین و خرابکارها باشه.',
    create: (room, broadcastFn, hooks) => new AvalonGame(room, broadcastFn, hooks),
  },
  {
    id: 'fishbowl',
    nameFa: 'تنگ ماهی',
    nameEn: 'Fishbowl',
    emoji: '🐠',
    mode: 'teams',
    minPlayers: 2,
    maxPlayers: 16,
    status: 'live',
    supportsMidGameJoin: true,
    descriptionFa: 'همه کلمه‌های خودشون رو می‌ریزن تو تنگ ماهی! همون کلمه‌ها در ۳ دور خنده‌دار: توضیح آزاد، فقط ۱ کلمه، و پانتومیم!',
    create: (room, broadcastFn, hooks) => new FishbowlGame(room, broadcastFn, hooks),
  },
  {
    id: 'dowr',
    nameFa: 'دُور',
    nameEn: 'Dowr',
    emoji: '🔄',
    mode: 'teams',
    minPlayers: 2,
    maxPlayers: 16,
    status: 'live',
    supportsMidGameJoin: false,
    descriptionFa: 'تیم‌های دو نفره روبه‌روی هم تو دایره! کلمه رو توضیح بده، تایمر تیمت رو متوقف کن و نوبت رو بچرخون؛ تیمی که وقتش تموم شه حذف می‌شه!',
    create: (room, broadcastFn, hooks) => new DowrGame(room, broadcastFn, hooks),
  },
];

const REGISTRY_MAP = new Map(GAME_REGISTRY.map((g) => [g.id, g]));

function serializeGameMeta(entry) {
  return {
    id: entry.id,
    nameFa: entry.nameFa,
    nameEn: entry.nameEn,
    emoji: entry.emoji,
    mode: entry.mode,
    minPlayers: entry.minPlayers,
    maxPlayers: entry.maxPlayers,
    status: entry.status,
    supportsMidGameJoin: Boolean(entry.supportsMidGameJoin),
    descriptionFa: entry.descriptionFa,
  };
}

function getGameCatalog() {
  return GAME_REGISTRY.map(serializeGameMeta);
}

function getGameMeta(gameId) {
  const entry = REGISTRY_MAP.get(gameId);
  return entry ? serializeGameMeta(entry) : null;
}

function isPlayableGame(gameId) {
  const entry = REGISTRY_MAP.get(gameId);
  return Boolean(entry && entry.status === 'live' && typeof entry.create === 'function');
}

function supportsMidGameJoin(gameId) {
  const entry = REGISTRY_MAP.get(gameId);
  return Boolean(entry && entry.supportsMidGameJoin);
}

function createGameInstance(gameType, room, broadcastFn, hooks = {}) {
  const entry = REGISTRY_MAP.get(gameType);
  if (entry && entry.status === 'live' && typeof entry.create === 'function') {
    return entry.create(room, broadcastFn, hooks);
  }
  const fallback = REGISTRY_MAP.get('headsup');
  return fallback.create(room, broadcastFn, hooks);
}

module.exports = {
  GAME_REGISTRY,
  getGameCatalog,
  getGameMeta,
  isPlayableGame,
  supportsMidGameJoin,
  createGameInstance,
};
