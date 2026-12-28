import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

export const db = new Database(path.join(DATA_DIR, 'romaone.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

const schema = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  first_name TEXT NOT NULL, last_name TEXT NOT NULL,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  dob TEXT, avatar TEXT, cover TEXT, bio TEXT DEFAULT '', location TEXT DEFAULT '',
  is_private INTEGER DEFAULT 0,
  role TEXT DEFAULT 'user', status TEXT DEFAULT 'active',
  email_verified INTEGER DEFAULT 0, verify_code TEXT, verify_expires INTEGER,
  reset_code TEXT, reset_expires INTEGER,
  coin_balance INTEGER DEFAULT 0,
  is_verified INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL, last_login_at INTEGER
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  remember INTEGER DEFAULT 0, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL,
  ua TEXT, ip TEXT
);
CREATE TABLE IF NOT EXISTS user_settings (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  theme TEXT DEFAULT 'dark', language TEXT DEFAULT 'en', font_size TEXT DEFAULT 'normal',
  notify_messages INTEGER DEFAULT 1, notify_calls INTEGER DEFAULT 1, notify_likes INTEGER DEFAULT 1,
  notify_comments INTEGER DEFAULT 1, notify_followers INTEGER DEFAULT 1, notify_live INTEGER DEFAULT 1,
  notify_gifts INTEGER DEFAULT 1, notify_battle INTEGER DEFAULT 1,
  who_can_message TEXT DEFAULT 'everyone', who_can_call TEXT DEFAULT 'everyone',
  who_can_see_posts TEXT DEFAULT 'everyone', who_can_see_friends TEXT DEFAULT 'everyone',
  two_factor INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS email_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT, to_email TEXT, subject TEXT, code TEXT, purpose TEXT,
  delivery TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS friendships (
  id INTEGER PRIMARY KEY AUTOINCREMENT, requester_id INTEGER NOT NULL, addressee_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL,
  UNIQUE(requester_id, addressee_id)
);
CREATE TABLE IF NOT EXISTS follows (
  id INTEGER PRIMARY KEY AUTOINCREMENT, follower_id INTEGER NOT NULL, following_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL, UNIQUE(follower_id, following_id)
);
CREATE TABLE IF NOT EXISTS blocks (
  id INTEGER PRIMARY KEY AUTOINCREMENT, blocker_id INTEGER NOT NULL, blocked_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL, UNIQUE(blocker_id, blocked_id)
);
CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content TEXT DEFAULT '', media TEXT DEFAULT '[]', privacy TEXT DEFAULT 'public',
  location TEXT DEFAULT '', tagged TEXT DEFAULT '[]', group_id INTEGER, shared_from_id INTEGER,
  is_hidden INTEGER DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS post_hashtags (post_id INTEGER NOT NULL, tag TEXT NOT NULL, UNIQUE(post_id, tag));
CREATE TABLE IF NOT EXISTS post_reactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL, type TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE(post_id, user_id)
);
CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT, post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL, parent_id INTEGER, content TEXT NOT NULL, is_hidden INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS saved_posts (
  user_id INTEGER NOT NULL, post_id INTEGER NOT NULL, created_at INTEGER NOT NULL, UNIQUE(user_id, post_id)
);
CREATE TABLE IF NOT EXISTS stories (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  media_url TEXT, media_type TEXT, text TEXT DEFAULT '', music TEXT, link TEXT,
  tagged TEXT DEFAULT '[]', privacy TEXT DEFAULT 'public', created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS story_views (
  story_id INTEGER NOT NULL, user_id INTEGER NOT NULL, created_at INTEGER NOT NULL, UNIQUE(story_id, user_id)
);
CREATE TABLE IF NOT EXISTS story_reactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, story_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
  emoji TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS story_highlights (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, cover TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS story_highlight_items (
  highlight_id INTEGER NOT NULL, story_id INTEGER NOT NULL, UNIQUE(highlight_id, story_id)
);
CREATE TABLE IF NOT EXISTS videos (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  url TEXT NOT NULL, cover TEXT, description TEXT DEFAULT '', music TEXT, hashtags TEXT DEFAULT '[]',
  tagged TEXT DEFAULT '[]', privacy TEXT DEFAULT 'public', views INTEGER DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS video_likes (video_id INTEGER NOT NULL, user_id INTEGER NOT NULL, created_at INTEGER NOT NULL, UNIQUE(video_id, user_id));
CREATE TABLE IF NOT EXISTS video_favorites (video_id INTEGER NOT NULL, user_id INTEGER NOT NULL, created_at INTEGER NOT NULL, UNIQUE(video_id, user_id));
CREATE TABLE IF NOT EXISTS video_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT, video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL, content TEXT NOT NULL, is_hidden INTEGER DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS music_catalog (
  id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, artist TEXT NOT NULL, album TEXT,
  cover TEXT, duration_sec INTEGER DEFAULT 30, preview_url TEXT, external_url TEXT,
  source TEXT DEFAULT 'external', license TEXT DEFAULT 'link-only', trending INTEGER DEFAULT 0,
  is_new INTEGER DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS music_favorites (
  user_id INTEGER NOT NULL, track_id INTEGER NOT NULL, created_at INTEGER NOT NULL, UNIQUE(user_id, track_id)
);
CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT, is_group INTEGER DEFAULT 0, name TEXT, avatar TEXT,
  owner_id INTEGER, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS conversation_members (
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL, role TEXT DEFAULT 'member', muted INTEGER DEFAULT 0,
  last_read_at INTEGER DEFAULT 0, joined_at INTEGER NOT NULL, UNIQUE(conversation_id, user_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id INTEGER NOT NULL, type TEXT DEFAULT 'text', content TEXT DEFAULT '', media_url TEXT,
  reply_to INTEGER, pinned INTEGER DEFAULT 0, edited_at INTEGER, deleted_for_all INTEGER DEFAULT 0,
  deleted_for_all_at INTEGER, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS message_reactions (
  message_id INTEGER NOT NULL, user_id INTEGER NOT NULL, emoji TEXT NOT NULL, created_at INTEGER NOT NULL,
  UNIQUE(message_id, user_id)
);
CREATE TABLE IF NOT EXISTS message_deletions (message_id INTEGER NOT NULL, user_id INTEGER NOT NULL, UNIQUE(message_id, user_id));
CREATE TABLE IF NOT EXISTS calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT, caller_id INTEGER NOT NULL, callee_id INTEGER, conversation_id INTEGER,
  type TEXT DEFAULT 'audio', is_group INTEGER DEFAULT 0, status TEXT DEFAULT 'ringing',
  started_at INTEGER NOT NULL, accepted_at INTEGER, ended_at INTEGER, duration_sec INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS call_participants (
  call_id INTEGER NOT NULL REFERENCES calls(id) ON DELETE CASCADE, user_id INTEGER NOT NULL,
  status TEXT DEFAULT 'invited', joined_at INTEGER, left_at INTEGER, UNIQUE(call_id, user_id)
);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, type TEXT NOT NULL,
  actor_id INTEGER, ref_id INTEGER, text TEXT DEFAULT '', is_read INTEGER DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id INTEGER NOT NULL, name TEXT NOT NULL, description TEXT DEFAULT '',
  cover TEXT, avatar TEXT, is_private INTEGER DEFAULT 0, rules TEXT DEFAULT '',
  conversation_id INTEGER, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS group_members (
  group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE, user_id INTEGER NOT NULL,
  role TEXT DEFAULT 'member', status TEXT DEFAULT 'active', joined_at INTEGER NOT NULL, UNIQUE(group_id, user_id)
);
CREATE TABLE IF NOT EXISTS group_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL, content TEXT NOT NULL, media TEXT DEFAULT '[]', created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS live_streams (
  id INTEGER PRIMARY KEY AUTOINCREMENT, host_id INTEGER NOT NULL, title TEXT NOT NULL, description TEXT DEFAULT '',
  cover TEXT, privacy TEXT DEFAULT 'public', allow_comments INTEGER DEFAULT 1, allow_guests INTEGER DEFAULT 1,
  status TEXT DEFAULT 'live', started_at INTEGER NOT NULL, ended_at INTEGER,
  peak_viewers INTEGER DEFAULT 0, total_viewers INTEGER DEFAULT 0, likes INTEGER DEFAULT 0,
  gifts_received INTEGER DEFAULT 0, points INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS live_viewers (
  stream_id INTEGER NOT NULL REFERENCES live_streams(id) ON DELETE CASCADE, user_id INTEGER NOT NULL,
  joined_at INTEGER NOT NULL, left_at INTEGER, UNIQUE(stream_id, user_id)
);
CREATE TABLE IF NOT EXISTS live_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT, stream_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
  content TEXT NOT NULL, deleted INTEGER DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS live_guests (
  id INTEGER PRIMARY KEY AUTOINCREMENT, stream_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
  status TEXT DEFAULT 'invited', created_at INTEGER NOT NULL, UNIQUE(stream_id, user_id)
);
CREATE TABLE IF NOT EXISTS live_likes (stream_id INTEGER NOT NULL, user_id INTEGER NOT NULL, created_at INTEGER NOT NULL, UNIQUE(stream_id, user_id));
CREATE TABLE IF NOT EXISTS live_moderators (stream_id INTEGER NOT NULL, user_id INTEGER NOT NULL, UNIQUE(stream_id, user_id));
CREATE TABLE IF NOT EXISTS live_muted (stream_id INTEGER NOT NULL, user_id INTEGER NOT NULL, UNIQUE(stream_id, user_id));
CREATE TABLE IF NOT EXISTS battles (
  id INTEGER PRIMARY KEY AUTOINCREMENT, host_id INTEGER NOT NULL, opponent_id INTEGER NOT NULL,
  stream_id INTEGER, status TEXT DEFAULT 'invited', host_score INTEGER DEFAULT 0, opponent_score INTEGER DEFAULT 0,
  winner_side TEXT, duration_sec INTEGER DEFAULT 300, created_at INTEGER NOT NULL, started_at INTEGER, ended_at INTEGER
);
CREATE TABLE IF NOT EXISTS gifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, icon TEXT NOT NULL, coin_price INTEGER NOT NULL,
  animation TEXT DEFAULT 'glow', description TEXT DEFAULT '', sort INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS gift_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, idempotency_key TEXT UNIQUE, sender_id INTEGER NOT NULL,
  receiver_id INTEGER NOT NULL, gift_id INTEGER NOT NULL, quantity INTEGER DEFAULT 1, coin_cost INTEGER NOT NULL,
  context TEXT DEFAULT 'profile', stream_id INTEGER, battle_id INTEGER, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS coin_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, amount INTEGER NOT NULL, type TEXT NOT NULL,
  meta TEXT DEFAULT '{}', created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS creator_balances (
  user_id INTEGER PRIMARY KEY, total_balance INTEGER DEFAULT 0, available_balance INTEGER DEFAULT 0, updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS creator_points (user_id INTEGER PRIMARY KEY, points INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS gifter_points (user_id INTEGER PRIMARY KEY, coins_spent INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS creator_levels (
  level INTEGER PRIMARY KEY, points_required INTEGER NOT NULL, rank_name TEXT NOT NULL,
  color TEXT NOT NULL, frame TEXT DEFAULT 'neon'
);
CREATE TABLE IF NOT EXISTS gifter_levels (
  level INTEGER PRIMARY KEY, coins_required INTEGER NOT NULL, rank_name TEXT NOT NULL, color TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS badges (
  code TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, level INTEGER DEFAULT 0,
  color TEXT NOT NULL, icon TEXT DEFAULT '★', description TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS user_badges (
  user_id INTEGER NOT NULL, badge_code TEXT NOT NULL, awarded_at INTEGER NOT NULL, UNIQUE(user_id, badge_code)
);
CREATE TABLE IF NOT EXISTS play_buttons (
  code TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL, level_required INTEGER NOT NULL,
  description TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS user_play_buttons (
  user_id INTEGER NOT NULL, button_code TEXT NOT NULL, awarded_at INTEGER NOT NULL, UNIQUE(user_id, button_code)
);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT, reporter_id INTEGER NOT NULL, target_type TEXT NOT NULL,
  target_id INTEGER NOT NULL, reason TEXT NOT NULL, details TEXT DEFAULT '', status TEXT DEFAULT 'open',
  resolved_by INTEGER, resolution_note TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, admin_id INTEGER NOT NULL, action TEXT NOT NULL,
  target_type TEXT, target_id INTEGER, details TEXT DEFAULT '{}', created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS admin_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS task_completions (
  user_id INTEGER NOT NULL, task_key TEXT NOT NULL, day TEXT NOT NULL, reward INTEGER NOT NULL,
  created_at INTEGER NOT NULL, UNIQUE(user_id, task_key, day)
);
CREATE TABLE IF NOT EXISTS login_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, ip TEXT, ua TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_posts_created ON posts(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_user ON posts(user_id);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, is_read);
CREATE INDEX IF NOT EXISTS idx_stories_exp ON stories(expires_at);
`;

db.exec(schema);
// Forward-compatible migrations for databases created by earlier builds.
for (const [table, col, def] of [
  ['messages', 'deleted_for_all_at', 'INTEGER'],
  ['users', 'verified_at', 'INTEGER'],
] as [string, string, string][]) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as any[];
  if (!cols.some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}

export const now = () => Date.now();

// ---------- SEEDS ----------
const seedGifts = [
  ['Rose', '🌹', 10, 'float', 'A classic neon rose'],
  ['Heart', '❤️', 20, 'pulse', 'A glowing heart'],
  ['Love', '💖', 50, 'sparkle', 'Sparkling love'],
  ['Crown', '👑', 100, 'crown', 'A royal crown'],
  ['Perfume', '🌸', 150, 'float', 'A luminous blossom'],
  ['Rocket', '🚀', 300, 'launch', 'Launch into the stars'],
  ['Sports Car', '🏎️', 500, 'speed', 'Neon speed machine'],
  ['Lion', '🦁', 800, 'roar', 'The lion of ROMAONE'],
  ['Galaxy', '🌌', 1200, 'galaxy', 'A whole galaxy'],
  ['Castle', '🏰', 2000, 'castle', 'A neon castle'],
  ['Diamond', '💎', 5000, 'shine', 'A priceless diamond'],
  ['Magic Gift', '✨', 10000, 'magic', 'The ultimate magic gift'],
];

function seed() {
  const giftCount = (db.prepare('SELECT COUNT(*) c FROM gifts').get() as any).c;
  if (!giftCount) {
    const ins = db.prepare('INSERT INTO gifts (name, icon, coin_price, animation, description, sort) VALUES (?,?,?,?,?,?)');
    seedGifts.forEach((g, i) => ins.run(g[0], g[1], g[2], g[3], g[4], i));
  }

  const creatorCount = (db.prepare('SELECT COUNT(*) c FROM creator_levels').get() as any).c;
  if (!creatorCount) {
    const ins = db.prepare('INSERT INTO creator_levels (level, points_required, rank_name, color, frame) VALUES (?,?,?,?,?)');
    const band = (lv: number) => {
      if (lv <= 4) return ['Bronze Creator', '#c47a3d'];
      if (lv <= 9) return ['Silver Creator', '#c9d6e8'];
      if (lv <= 19) return ['Gold Creator', '#ffcf4a'];
      if (lv <= 34) return ['Platinum Creator', '#4ff0ff'];
      if (lv <= 49) return ['Diamond Creator', '#6fd7ff'];
      if (lv <= 74) return ['Master Creator', '#ff5fa2'];
      return ['Legend Creator', '#ff3b3b'];
    };
    const tx = db.transaction(() => {
      for (let lv = 1; lv <= 100; lv++) {
        const r = band(lv) as string[];
        ins.run(lv, lv * 100, r[0], r[1], 'neon');
      }
    });
    tx();
  }

  const gifterCount = (db.prepare('SELECT COUNT(*) c FROM gifter_levels').get() as any).c;
  if (!gifterCount) {
    const ins = db.prepare('INSERT INTO gifter_levels (level, coins_required, rank_name, color) VALUES (?,?,?,?)');
    const rows: [number, number, string, string][] = [
      [1, 1000, 'Bronze Gifter', '#c47a3d'],
      [2, 2000, 'Bronze Gifter', '#c47a3d'],
      [3, 3000, 'Silver Gifter', '#c9d6e8'],
      [4, 5000, 'Silver Gifter', '#c9d6e8'],
      [5, 10000, 'Gold Gifter', '#ffcf4a'],
      [6, 20000, 'Gold Gifter', '#ffcf4a'],
      [7, 50000, 'Platinum Gifter', '#4ff0ff'],
      [8, 100000, 'Diamond Gifter', '#6fd7ff'],
      [9, 250000, 'Royal Gifter', '#ff5fa2'],
      [10, 500000, 'Legend Gifter', '#ff3b3b'],
    ];
    db.transaction(() => rows.forEach((r) => ins.run(...r)))();
  }

  const badgeCount = (db.prepare('SELECT COUNT(*) c FROM badges').get() as any).c;
  if (!badgeCount) {
    const ins = db.prepare('INSERT OR IGNORE INTO badges (code, name, kind, level, color, icon, description) VALUES (?,?,?,?,?,?,?)');
    const creatorRanks = [
      ['Bronze Creator', '#c47a3d', '🥉', 1],
      ['Silver Creator', '#c9d6e8', '🥈', 5],
      ['Gold Creator', '#ffcf4a', '🥇', 10],
      ['Platinum Creator', '#4ff0ff', '💠', 20],
      ['Diamond Creator', '#6fd7ff', '💎', 35],
      ['Master Creator', '#ff5fa2', '👑', 50],
      ['Legend Creator', '#ff3b3b', '🔥', 75],
    ] as const;
    const gifterRanks = [
      ['Bronze Gifter', '#c47a3d', '🥉', 1],
      ['Silver Gifter', '#c9d6e8', '🥈', 3],
      ['Gold Gifter', '#ffcf4a', '🥇', 5],
      ['Platinum Gifter', '#4ff0ff', '💠', 7],
      ['Diamond Gifter', '#6fd7ff', '💎', 8],
      ['Royal Gifter', '#ff5fa2', '👑', 9],
      ['Legend Gifter', '#ff3b3b', '🔥', 10],
    ] as const;
    db.transaction(() => {
      creatorRanks.forEach((r) =>
        ins.run(`creator_rank_${r[0].toLowerCase().replace(/\s+/g, '_')}`, r[0], 'creator_rank', r[3], r[1], r[2], `Reached ${r[0]} rank`),
      );
      gifterRanks.forEach((r) =>
        ins.run(`gifter_rank_${r[0].toLowerCase().replace(/\s+/g, '_')}`, r[0], 'gifter_rank', r[3], r[1], r[2], `Reached ${r[0]} rank`),
      );
      ins.run('founder', 'Founder', 'award', 0, '#4ff0ff', '👑', 'Early ROMAONE member');
    })();
  }

  const pbCount = (db.prepare('SELECT COUNT(*) c FROM play_buttons').get() as any).c;
  if (!pbCount) {
    const ins = db.prepare('INSERT OR IGNORE INTO play_buttons (code, name, color, level_required, description) VALUES (?,?,?,?,?)');
    const rows: [string, string, string, number, string][] = [
      ['bronze', 'Bronze Play Button', '#c47a3d', 3, 'Reach Creator Level 3'],
      ['silver', 'Silver Play Button', '#c9d6e8', 10, 'Reach Creator Level 10'],
      ['gold', 'Gold Play Button', '#ffcf4a', 20, 'Reach Creator Level 20'],
      ['platinum', 'Platinum Play Button', '#4ff0ff', 35, 'Reach Creator Level 35'],
      ['diamond', 'Diamond Play Button', '#6fd7ff', 50, 'Reach Creator Level 50'],
    ];
    db.transaction(() => rows.forEach((r) => ins.run(...r)))();
  }

  const musicCount = (db.prepare('SELECT COUNT(*) c FROM music_catalog').get() as any).c;
  if (!musicCount) {
    // The catalog stores metadata and official external search links only.
    // Full audio playback requires licensed/license-ready audio URLs provided by an admin
    // or an official provider API integration (Spotify / Apple Music / YouTube Music).
    const tracks = [
      ['Für Elise', 'Ludwig van Beethoven', 'Bagatelle No. 25', 30, 1, 0],
      ['Turkish March', 'Wolfgang Amadeus Mozart', 'Piano Sonata No. 11', 28, 1, 0],
      ['Clair de Lune', 'Claude Debussy', 'Suite bergamasque', 34, 0, 1],
      ['Canon in D', 'Johann Pachelbel', 'Canon', 32, 0, 0],
      ['Nocturne Op. 9 No. 2', 'Frédéric Chopin', 'Nocturnes', 33, 1, 0],
      ['Ode to Joy', 'Ludwig van Beethoven', 'Symphony No. 9', 25, 0, 0],
      ['The Four Seasons – Spring', 'Antonio Vivaldi', 'The Four Seasons', 36, 1, 0],
      ['Swan Lake Theme', 'Pyotr Ilyich Tchaikovsky', 'Swan Lake', 31, 0, 1],
      ['Hungarian Dance No. 5', 'Johannes Brahms', 'Hungarian Dances', 27, 0, 0],
      ['Moonlight Sonata', 'Ludwig van Beethoven', 'Piano Sonata No. 14', 35, 1, 0],
    ];
    const ins = db.prepare(
      `INSERT INTO music_catalog (title, artist, album, cover, duration_sec, preview_url, external_url, source, license, trending, is_new, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    const ts = now();
    db.transaction(() => {
      tracks.forEach((t: any) => {
        const q = encodeURIComponent(`${t[0]} ${t[1]}`);
        ins.run(
          t[0], t[1], t[2], null, t[3], null,
          `https://open.spotify.com/search/${q}`, 'Spotify (external search)', 'link-only', t[4], t[5], ts,
        );
      });
    })();
  }

  const settingKeys: [string, string][] = [
    ['daily_bonus', JSON.stringify({ amount: 100 })],
    ['task_rewards', JSON.stringify({ daily_post: 25, first_gift: 50, follow_user: 20 })],
    ['gift_animation', JSON.stringify({ enabled: true })],
    ['registration_bonus', JSON.stringify({ amount: 500 })],
    ['battle_duration', JSON.stringify({ seconds: 300 })],
    ['terms_version', JSON.stringify({ version: '1.0' })],
  ];
  const insSetting = db.prepare('INSERT OR IGNORE INTO admin_settings (key, value) VALUES (?,?)');
  settingKeys.forEach(([k, v]) => insSetting.run(k, v));
}
seed();

export function getSetting<T = any>(key: string, fallback: T): T {
  const row = db.prepare('SELECT value FROM admin_settings WHERE key = ?').get(key) as any;
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}

export function setSetting(key: string, value: any) {
  db.prepare('INSERT INTO admin_settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    key,
    JSON.stringify(value),
  );
}
