import { db, now, getSetting } from './db';
import { pushUser, pushChannel } from './realtime';
import { HttpError } from './util';

export type GiftContext = 'profile' | 'live' | 'battle';

export function notify(userId: number, type: string, actorId: number | null, refId: number | null, text: string, force = false) {
  if (!force && actorId === userId) return;
  const created = now();
  const info = db
    .prepare('INSERT INTO notifications (user_id, type, actor_id, ref_id, text, created_at) VALUES (?,?,?,?,?,?)')
    .run(userId, type, actorId ?? null, refId ?? null, text, created);
  const row = db.prepare('SELECT * FROM notifications WHERE id = ?').get(info.lastInsertRowid);
  pushUser(userId, { type: 'notification', notification: row });
  return row;
}

export function creditCoins(userId: number, amount: number, type: string, meta: any = {}) {
  if (!Number.isInteger(amount) || amount <= 0) throw new HttpError(400, 'Invalid amount');
  db.prepare('UPDATE users SET coin_balance = coin_balance + ? WHERE id = ?').run(amount, userId);
  db.prepare('INSERT INTO coin_transactions (user_id, amount, type, meta, created_at) VALUES (?,?,?,?,?)').run(
    userId,
    amount,
    type,
    JSON.stringify(meta),
    now(),
  );
  return (db.prepare('SELECT coin_balance FROM users WHERE id = ?').get(userId) as any).coin_balance;
}

export function dayKey(t = now()) {
  return new Date(t).toISOString().slice(0, 10);
}

/** Grants a daily task reward once per day per task. Automatic and idempotent. */
export function awardTask(userId: number, taskKey: string): number {
  const rewards = getSetting<Record<string, number>>('task_rewards', {});
  const reward = Number(rewards[taskKey] || 0);
  if (reward <= 0) return 0;
  const day = dayKey();
  const info = db
    .prepare('INSERT OR IGNORE INTO task_completions (user_id, task_key, day, reward, created_at) VALUES (?,?,?,?,?)')
    .run(userId, taskKey, day, reward, now());
  if (info.changes === 0) return 0;
  creditCoins(userId, reward, 'task', { task: taskKey });
  notify(userId, 'reward', null, null, `Task reward: +${reward} coins (${taskKey.replace(/_/g, ' ')})`, true);
  return reward;
}

type Awards = {
  creatorLevel: number;
  creatorRank: string;
  creatorColor: string;
  gifterLevel: number;
  gifterRank: string;
  gifterColor: string;
  newBadges: { code: string; name: string; icon: string; color: string }[];
  newPlayButtons: { code: string; name: string; color: string }[];
};

/**
 * Recomputes creator + gifter level, badges and play buttons for a user and awards
 * every newly unlocked item automatically. Must be called inside the gift transaction.
 */
function recomputeAwards(userId: number, kind: 'creator' | 'gifter'): Awards {
  const ts = now();
  const cp = db.prepare('SELECT points FROM creator_points WHERE user_id = ?').get(userId) as any;
  const gp = db.prepare('SELECT coins_spent FROM gifter_points WHERE user_id = ?').get(userId) as any;
  const points = cp?.points || 0;
  const spent = gp?.coins_spent || 0;

  const cLevelRow = (db
    .prepare('SELECT * FROM creator_levels WHERE points_required <= ? ORDER BY points_required DESC LIMIT 1')
    .get(points) as any) || { level: 0, rank_name: 'New Creator', color: '#8899aa' };
  const gLevelRow = (db
    .prepare('SELECT * FROM gifter_levels WHERE coins_required <= ? ORDER BY coins_required DESC LIMIT 1')
    .get(spent) as any) || { level: 0, rank_name: 'New Gifter', color: '#8899aa' };

  const newBadges: Awards['newBadges'] = [];
  const newPlayButtons: Awards['newPlayButtons'] = [];

  const awardBadge = (code: string) => {
    const info = db.prepare('INSERT OR IGNORE INTO user_badges (user_id, badge_code, awarded_at) VALUES (?,?,?)').run(userId, code, ts);
    if (info.changes > 0) {
      const b = db.prepare('SELECT code, name, icon, color FROM badges WHERE code = ?').get(code) as any;
      if (b) newBadges.push(b);
    }
  };

  const eligible = db.prepare('SELECT code FROM badges WHERE kind = ? AND level <= ?').all(
    kind === 'creator' ? 'creator_rank' : 'gifter_rank',
    kind === 'creator' ? cLevelRow.level : gLevelRow.level,
  ) as any[];
  eligible.forEach((b) => awardBadge(b.code));

  // Play buttons unlock automatically with creator level.
  const buttons = db.prepare('SELECT code, name, color FROM play_buttons WHERE level_required <= ?').all(cLevelRow.level) as any[];
  for (const btn of buttons) {
    const info = db
      .prepare('INSERT OR IGNORE INTO user_play_buttons (user_id, button_code, awarded_at) VALUES (?,?,?)')
      .run(userId, btn.code, ts);
    if (info.changes > 0) newPlayButtons.push(btn);
  }

  return {
    creatorLevel: cLevelRow.level,
    creatorRank: cLevelRow.rank_name,
    creatorColor: cLevelRow.color,
    gifterLevel: gLevelRow.level,
    gifterRank: gLevelRow.rank_name,
    gifterColor: gLevelRow.color,
    newBadges,
    newPlayButtons,
  };
}

export type GiftResult = {
  duplicate: boolean;
  transactionId: number;
  gift: { id: number; name: string; icon: string; coin_price: number; animation: string };
  quantity: number;
  coinCost: number;
  senderCoins: number;
  receiverBalance: number;
  awards: Awards;
  levelUps: { creator?: number; gifter?: number };
};

export function sendGift(input: {
  senderId: number;
  receiverId: number;
  giftId: number;
  quantity?: number;
  context?: GiftContext;
  streamId?: number | null;
  battleId?: number | null;
  idempotencyKey: string;
}): GiftResult {
  const quantity = Math.max(1, Math.min(100, Number(input.quantity || 1)));
  if (!input.idempotencyKey || input.idempotencyKey.length < 8) throw new HttpError(400, 'Missing idempotency key');
  if (input.senderId === input.receiverId) throw new HttpError(400, 'You cannot send a gift to yourself');
  if (input.receiverId && input.receiverId === input.senderId) throw new HttpError(400, 'Invalid recipient');

  const run = db.transaction((): GiftResult => {
    const existing = db.prepare('SELECT * FROM gift_transactions WHERE idempotency_key = ?').get(input.idempotencyKey) as any;
    if (existing) {
      const gift = db.prepare('SELECT * FROM gifts WHERE id = ?').get(existing.gift_id) as any;
      const sender = db.prepare('SELECT coin_balance FROM users WHERE id = ?').get(existing.sender_id) as any;
      const bal = db.prepare('SELECT total_balance FROM creator_balances WHERE user_id = ?').get(existing.receiver_id) as any;
      return {
        duplicate: true,
        transactionId: existing.id,
        gift,
        quantity: existing.quantity,
        coinCost: existing.coin_cost,
        senderCoins: sender?.coin_balance || 0,
        receiverBalance: bal?.total_balance || 0,
        awards: recomputeAwards(input.receiverId, 'creator'),
        levelUps: {},
      };
    }

    const gift = db.prepare('SELECT * FROM gifts WHERE id = ?').get(input.giftId) as any;
    if (!gift) throw new HttpError(404, 'Gift not found');
    const receiver = db.prepare('SELECT id, status FROM users WHERE id = ?').get(input.receiverId) as any;
    if (!receiver) throw new HttpError(404, 'Recipient not found');
    if (receiver.status === 'banned' || receiver.status === 'deactivated') throw new HttpError(400, 'Recipient is unavailable');
    const sender = db.prepare('SELECT id, status, coin_balance FROM users WHERE id = ?').get(input.senderId) as any;
    if (!sender || sender.status !== 'active') throw new HttpError(403, 'Your account cannot send gifts');

    const cost = gift.coin_price * quantity;
    const ts = now();

    // Atomic balance check + deduction (server-side only)
    const upd = db
      .prepare('UPDATE users SET coin_balance = coin_balance - ? WHERE id = ? AND coin_balance >= ?')
      .run(cost, input.senderId, cost);
    if (upd.changes === 0) throw new HttpError(400, 'Not enough coins for this gift', 'INSUFFICIENT_COINS');

    db.prepare(
      `INSERT INTO gift_transactions (idempotency_key, sender_id, receiver_id, gift_id, quantity, coin_cost, context, stream_id, battle_id, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ).run(input.idempotencyKey, input.senderId, input.receiverId, gift.id, quantity, cost, input.context || 'profile', input.streamId ?? null, input.battleId ?? null, ts);
    const txId = Number((db.prepare('SELECT last_insert_rowid() id').get() as any).id);

    db.prepare('INSERT INTO coin_transactions (user_id, amount, type, meta, created_at) VALUES (?,?,?,?,?)').run(
      input.senderId,
      -cost,
      'gift_sent',
      JSON.stringify({ gift: gift.name, receiverId: input.receiverId, transactionId: txId }),
      ts,
    );

    // Receiver creator balance
    db.prepare(
      `INSERT INTO creator_balances (user_id, total_balance, available_balance, updated_at) VALUES (?,?,?,?)
       ON CONFLICT(user_id) DO UPDATE SET total_balance = total_balance + excluded.total_balance,
       available_balance = available_balance + excluded.available_balance, updated_at = excluded.updated_at`,
    ).run(input.receiverId, cost, cost, ts);

    const beforeC = (db.prepare('SELECT points FROM creator_points WHERE user_id = ?').get(input.receiverId) as any)?.points || 0;
    db.prepare(
      `INSERT INTO creator_points (user_id, points) VALUES (?,?)
       ON CONFLICT(user_id) DO UPDATE SET points = points + excluded.points`,
    ).run(input.receiverId, cost);
    const beforeG = (db.prepare('SELECT coins_spent FROM gifter_points WHERE user_id = ?').get(input.senderId) as any)?.coins_spent || 0;
    db.prepare(
      `INSERT INTO gifter_points (user_id, coins_spent) VALUES (?,?)
       ON CONFLICT(user_id) DO UPDATE SET coins_spent = coins_spent + excluded.coins_spent`,
    ).run(input.senderId, cost);

    const beforeCreatorLevel = levelOf('creator', beforeC);
    const beforeGifterLevel = levelOf('gifter', beforeG);
    const awards = recomputeAwards(input.receiverId, 'creator');
    recomputeAwards(input.senderId, 'gifter');

    // Battle score (automatic, based on gift value and receiving side)
    if (input.battleId) {
      const battle = db.prepare('SELECT * FROM battles WHERE id = ?').get(input.battleId) as any;
      if (battle && battle.status === 'live') {
        if (battle.host_id === input.receiverId) {
          db.prepare('UPDATE battles SET host_score = host_score + ? WHERE id = ?').run(cost, battle.id);
        } else if (battle.opponent_id === input.receiverId) {
          db.prepare('UPDATE battles SET opponent_score = opponent_score + ? WHERE id = ?').run(cost, battle.id);
        }
      }
    }
    if (input.streamId) {
      db.prepare('UPDATE live_streams SET gifts_received = gifts_received + ?, points = points + ? WHERE id = ?').run(cost, cost, input.streamId);
    }

    // Level up notifications (automatic)
    if (awards.creatorLevel > beforeCreatorLevel) {
      notify(
        input.receiverId,
        'level_up',
        null,
        txId,
        `Creator Level ${awards.creatorLevel} reached — ${awards.creatorRank}!`,
        true,
      );
    }
    if (awards.gifterLevel > beforeGifterLevel) {
      notify(
        input.senderId,
        'level_up',
        null,
        txId,
        `Gifter Level ${awards.gifterLevel} reached — ${awards.gifterRank}!`,
        true,
      );
    }
    awards.newBadges.forEach((b) => notify(input.receiverId, 'badge', null, txId, `New badge unlocked: ${b.icon} ${b.name}`, true));
    awards.newPlayButtons.forEach((b) => notify(input.receiverId, 'award', null, txId, `New ROMAONE award unlocked: ${b.name}`, true));

    const senderCoins = (db.prepare('SELECT coin_balance FROM users WHERE id = ?').get(input.senderId) as any).coin_balance;
    const receiverBalance = (db.prepare('SELECT total_balance FROM creator_balances WHERE user_id = ?').get(input.receiverId) as any).total_balance;

    notify(input.receiverId, 'gift', input.senderId, txId, `sent you ${quantity > 1 ? quantity + '× ' : ''}${gift.icon} ${gift.name}`);
    awardTask(input.senderId, 'first_gift');

    return {
      duplicate: false,
      transactionId: txId,
      gift,
      quantity,
      coinCost: cost,
      senderCoins,
      receiverBalance,
      awards,
      levelUps: {
        ...(awards.creatorLevel > beforeCreatorLevel ? { creator: awards.creatorLevel } : {}),
        ...(awards.gifterLevel > beforeGifterLevel ? { gifter: awards.gifterLevel } : {}),
      },
    };
  });

  const result = run();
  if (!result.duplicate) {
    pushUser(input.receiverId, { type: 'gift', gift: result.gift, quantity: result.quantity, senderId: input.senderId, transactionId: result.transactionId });
    pushUser(input.senderId, { type: 'gift:sent', result });
    if (input.streamId) {
      pushChannel(`live:${input.streamId}`, {
        type: 'live:gift',
        gift: result.gift,
        quantity: result.quantity,
        senderId: input.senderId,
        receiverId: input.receiverId,
        coinCost: result.coinCost,
      });
    }
    if (input.battleId) {
      const battle = db.prepare('SELECT * FROM battles WHERE id = ?').get(input.battleId) as any;
      if (battle) pushChannel(`battle:${input.battleId}`, { type: 'battle:score', battle });
    }
  }
  return result;
}

function levelOf(kind: 'creator' | 'gifter', v: number): number {
  const row =
    kind === 'creator'
      ? db.prepare('SELECT level FROM creator_levels WHERE points_required <= ? ORDER BY points_required DESC LIMIT 1').get(v)
      : db.prepare('SELECT level FROM gifter_levels WHERE coins_required <= ? ORDER BY coins_required DESC LIMIT 1').get(v);
  return (row as any)?.level || 0;
}

/** Re-evaluates every user after an admin changes thresholds. Levels/badges are granted automatically. */
export function recomputeAllAwards() {
  const users = db.prepare('SELECT id FROM users').all() as any[];
  const run = db.transaction(() => {
    for (const u of users) {
      recomputeAwards(u.id, 'creator');
      recomputeAwards(u.id, 'gifter');
    }
  });
  run();
  return users.length;
}

export function getAwards() {
  return {
    creatorLevels: db.prepare('SELECT * FROM creator_levels ORDER BY level').all(),
    gifterLevels: db.prepare('SELECT * FROM gifter_levels ORDER BY level').all(),
    badges: db.prepare('SELECT * FROM badges').all(),
    playButtons: db.prepare('SELECT * FROM play_buttons ORDER BY level_required').all(),
  };
}
