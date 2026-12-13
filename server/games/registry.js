const { HeadsUpGame } = require('./headsup');
const { StopClockGame } = require('./stop-clock');
const { PublicGoodsGame } = require('./public-goods');
const { WerewordsGame } = require('./werewords');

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
    id: 'precision-room',
    nameFa: 'مهندسی جمع',
    nameEn: 'Precision Room / 50-50 Split',
    emoji: '⚖️',
    mode: 'party',
    minPlayers: 4,
    maxPlayers: 16,
    status: 'planned',
    supportsMidGameJoin: true,
    descriptionFa: 'سوالات و چالش‌های جالب برای تقسیم جمع به دو نیمه دقیقاً ۵۰-۵۰ بدون هماهنگی قبلی!',
    create: null,
  },
  {
    id: 'werewords-insider',
    nameFa: 'کلمه مخفی / گرگینه',
    nameEn: 'Werewords × Insider',
    emoji: '🐺',
    mode: 'ffa',
    minPlayers: 4,
    maxPlayers: 16,
    status: 'live',
    supportsMidGameJoin: false,
    descriptionFa: 'سوال بله و نه بپرس تا کلمه رو پیدا کنی — ولی مراقب گرگینه‌ها و مرلین باش!',
    create: (room, broadcastFn, hooks) => new WerewordsGame(room, broadcastFn, hooks),
  },
  {
    id: 'fakin-it',
    nameFa: 'تابلو نشو!',
    nameEn: "Fakin' It (10p Living Room)",
    emoji: '🕵️',
    mode: 'living-room',
    minPlayers: 4,
    maxPlayers: 10,
    status: 'planned',
    supportsMidGameJoin: true,
    descriptionFa: 'همه دستور مخفی می‌گیرن جز یک نفر! کی داره الکی ادای بقیه رو درمیاره؟',
    create: null,
  },
  {
    id: 'public-goods',
    nameFa: 'صندوق مشترک و گلدن بالز',
    nameEn: 'Public Goods & Golden Balls',
    emoji: '💰',
    mode: 'ffa',
    minPlayers: 2,
    maxPlayers: 16,
    status: 'live',
    supportsMidGameJoin: true,
    descriptionFa: 'با ۲۰ سکه شروع کن! هدف صندوق هر دور بر اساس کل سکه‌های جمع بالا می‌ره؛ همکاری کن یا حرص بزن، و در آخر فینال تقسیم یا دزدی!',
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
    nameEn: 'Avalon Mobile',
    emoji: '⚔️',
    mode: 'social-deduction',
    minPlayers: 5,
    maxPlayers: 10,
    status: 'planned',
    supportsMidGameJoin: false,
    descriptionFa: 'نسخه موبایلی و سریع بازی نقش‌مخفی آوالون با رای‌گیری، ماموریت و نقش‌های کلاسیک!',
    create: null,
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
