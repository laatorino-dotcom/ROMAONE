import { Router } from 'express';
import { db, now } from '../db';
import { publicUser, requireAuth, isBlockedBetween } from '../auth';
import { HttpError, parseId, extractHashtags, cleanText, jsonParse, rateLimit } from '../util';
import { notify, awardTask } from '../economy';
import { pushChannel, pushUser } from '../realtime';

const router = Router();

const REACTIONS = ['like', 'love', 'haha', 'wow', 'sad', 'angry'];

function authorSummary(id: number) {
  const u = db
    .prepare('SELECT id, first_name, last_name, username, avatar, is_verified, role FROM users WHERE id = ?')
    .get(id) as any;
  if (!u) return null;
  const cp = db.prepare('SELECT points FROM creator_points WHERE user_id = ?').get(id) as any;
  const lvl = db
    .prepare('SELECT level, rank_name, color FROM creator_levels WHERE points_required <= ? ORDER BY points_required DESC LIMIT 1')
    .get(cp?.points || 0) as any;
  return { ...u, creator_level: lvl?.level || 0, creator_rank: lvl?.rank_name || 'New Creator', creator_color: lvl?.color || '#8899aa' };
}

export function canViewPost(post: any, viewerId?: number): boolean {
  if (post.is_hidden) return false;
  if (viewerId && post.user_id === viewerId) return true;
  if (viewerId && isBlockedBetween(viewerId, post.user_id)) return false;
  if (post.group_id) {
    if (!viewerId) return false;
    return !!db.prepare("SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ? AND status = 'active'").get(post.group_id, viewerId);
  }
  if (post.privacy === 'public') {
    const author = db.prepare('SELECT is_private FROM users WHERE id = ?').get(post.user_id) as any;
    if (author?.is_private && viewerId) {
      const f = db
        .prepare("SELECT 1 FROM friendships WHERE status='accepted' AND ((requester_id=? AND addressee_id=?) OR (requester_id=? AND addressee_id=?))")
        .get(viewerId, post.user_id, post.user_id, viewerId);
      if (!f) return false;
    }
    return true;
  }
  if (!viewerId) return false;
  if (post.privacy === 'friends') {
    return !!db
      .prepare("SELECT 1 FROM friendships WHERE status='accepted' AND ((requester_id=? AND addressee_id=?) OR (requester_id=? AND addressee_id=?))")
      .get(viewerId, post.user_id, post.user_id, viewerId);
  }
  if (post.privacy === 'followers') {
    return !!db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?').get(viewerId, post.user_id);
  }
  return false;
}

export function postView(post: any, viewerId?: number) {
  const author = authorSummary(post.user_id);
  const reactions = db.prepare('SELECT type, COUNT(*) c FROM post_reactions WHERE post_id = ? GROUP BY type').all(post.id) as any[];
  const reactionCounts: Record<string, number> = {};
  reactions.forEach((r) => (reactionCounts[r.type] = r.c));
  const myReaction = viewerId
    ? ((db.prepare('SELECT type FROM post_reactions WHERE post_id = ? AND user_id = ?').get(post.id, viewerId) as any)?.type || null)
    : null;
  const commentCount = (db.prepare('SELECT COUNT(*) c FROM comments WHERE post_id = ? AND is_hidden = 0').get(post.id) as any).c;
  const shareCount = (db.prepare('SELECT COUNT(*) c FROM posts WHERE shared_from_id = ?').get(post.id) as any).c;
  const saved = viewerId ? !!db.prepare('SELECT 1 FROM saved_posts WHERE user_id = ? AND post_id = ?').get(viewerId, post.id) : false;
  const sharedFrom = post.shared_from_id
    ? db.prepare('SELECT * FROM posts WHERE id = ?').get(post.shared_from_id) as any
    : null;
  return {
    id: post.id,
    user_id: post.user_id,
    author,
    content: post.content,
    media: jsonParse<any[]>(post.media, []),
    privacy: post.privacy,
    location: post.location,
    tagged: jsonParse<number[]>(post.tagged, []),
    group_id: post.group_id,
    shared_from_id: post.shared_from_id,
    shared_from: sharedFrom
      ? {
          id: sharedFrom.id,
          author: authorSummary(sharedFrom.user_id),
          content: sharedFrom.content,
          media: jsonParse<any[]>(sharedFrom.media, []),
          created_at: sharedFrom.created_at,
        }
      : null,
    reactions: reactionCounts,
    reaction_total: Object.values(reactionCounts).reduce((a, b) => a + b, 0),
    my_reaction: myReaction,
    comments_count: commentCount,
    shares: shareCount,
    saved,
    hashtags: (db.prepare('SELECT tag FROM post_hashtags WHERE post_id = ?').all(post.id) as any[]).map((h) => h.tag),
    created_at: post.created_at,
    edited: !!post.updated_at,
    is_mine: viewerId === post.user_id,
  };
}

// ---------- Feed ----------
router.get('/posts', (req, res) => {
  const viewerId = req.user?.id;
  const category = String(req.query.category || 'recent');
  const limit = Math.min(50, Math.max(1, Number(req.query.limit || 20)));
  const cursor = Number(req.query.cursor || 0);
  const userId = req.query.user_id ? Number(req.query.user_id) : null;
  const hashtag = req.query.hashtag ? String(req.query.hashtag).toLowerCase() : null;
  const groupId = req.query.group_id ? Number(req.query.group_id) : null;

  let order = 'p.created_at DESC';
  if (category === 'popular') order = '(SELECT COUNT(*) FROM post_reactions pr WHERE pr.post_id = p.id) DESC, p.created_at DESC';

  if (groupId) {
    if (!viewerId) throw new HttpError(401, 'Login required');
    const member = db.prepare("SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ? AND status = 'active'").get(groupId, viewerId);
    const grp = db.prepare('SELECT is_private FROM groups WHERE id = ?').get(groupId) as any;
    if (!grp) throw new HttpError(404, 'Group not found');
    if (grp.is_private && !member) throw new HttpError(403, 'This group is private');
    const rows = db
      .prepare('SELECT * FROM group_posts WHERE group_id = ? AND id < ? ORDER BY created_at DESC LIMIT ?')
      .all(groupId, cursor || 1e12, limit) as any[];
    return res.json({
      posts: rows.map((gp) => ({
        ...postView({ ...gp, media: gp.media, privacy: 'group', group_id: groupId, tagged: '[]' }, viewerId),
        group_post_id: gp.id,
      })),
      next_cursor: rows.length === limit ? rows[rows.length - 1].id : null,
    });
  }

  let rows: any[] = [];
  if (category === 'following' || category === 'friends') {
    if (!viewerId) throw new HttpError(401, 'Login required');
    const ids =
      category === 'following'
        ? (db.prepare('SELECT following_id id FROM follows WHERE follower_id = ?').all(viewerId) as any[]).map((r) => r.id)
        : (db
            .prepare("SELECT CASE WHEN requester_id = ? THEN addressee_id ELSE requester_id END id FROM friendships WHERE status='accepted' AND (requester_id = ? OR addressee_id = ?)")
            .all(viewerId, viewerId, viewerId) as any[]).map((r) => r.id);
    const all = [...new Set([...ids, viewerId])];
    const ph = all.map(() => '?').join(',');
    rows = db
      .prepare(`SELECT p.* FROM posts p WHERE p.id < ? AND p.is_hidden = 0 AND p.shared_from_id IS NULL AND p.user_id IN (${ph}) ORDER BY ${order} LIMIT ?`)
      .all(cursor || 1e12, ...all, limit * 3) as any[];
  } else {
    rows = db
      .prepare(`SELECT p.* FROM posts p WHERE p.id < ? AND p.is_hidden = 0 AND p.shared_from_id IS NULL ORDER BY ${order} LIMIT ?`)
      .all(cursor || 1e12, limit * 4) as any[];
  }

  if (userId) rows = rows.filter((p) => p.user_id === userId);
  if (hashtag) {
    rows = rows.filter((p) => !!db.prepare('SELECT 1 FROM post_hashtags WHERE post_id = ? AND tag = ?').get(p.id, hashtag));
  }
  // Save a cursor snapshot before filtering by visibility so pagination stays stable.
  const cursorSnapshot = rows.length ? rows[rows.length - 1].id : null;
  rows = rows.filter((p) => canViewPost(p, viewerId)).slice(0, limit);
  res.json({
    posts: rows.map((p) => postView(p, viewerId)),
    next_cursor: rows.length === limit ? cursorSnapshot : null,
  });
});

router.post('/posts', requireAuth, rateLimit('post', 20, 60000), (req, res) => {
  const b = req.body || {};
  const content = cleanText(b.content, 5000).trim();
  const media = Array.isArray(b.media) ? b.media.slice(0, 10).filter((m: any) => typeof m?.url === 'string' && m.url.startsWith('/uploads/')) : [];
  if (!content && media.length === 0) throw new HttpError(400, 'Post must contain text or media');
  const privacy = ['public', 'friends', 'followers', 'only_me'].includes(b.privacy) ? b.privacy : 'public';
  const tagged = Array.isArray(b.tagged) ? b.tagged.map(Number).filter((n: number) => Number.isInteger(n) && n > 0).slice(0, 20) : [];
  const location = cleanText(b.location, 100);
  const sharedFrom = b.shared_from_id ? parseId(b.shared_from_id) : null;
  if (sharedFrom && !content && media.length === 0) {
    const orig = db.prepare('SELECT * FROM posts WHERE id = ?').get(sharedFrom) as any;
    if (!orig || !canViewPost(orig, req.user!.id)) throw new HttpError(404, 'Original post not found');
  }
  const ts = now();
  const info = db
    .prepare('INSERT INTO posts (user_id, content, media, privacy, location, tagged, shared_from_id, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(req.user!.id, content, JSON.stringify(media), privacy, location, JSON.stringify(tagged), sharedFrom, ts);
  const postId = Number(info.lastInsertRowid);
  const insTag = db.prepare('INSERT OR IGNORE INTO post_hashtags (post_id, tag) VALUES (?,?)');
  extractHashtags(content).forEach((t) => insTag.run(postId, t));

  tagged.forEach((tid: number) => notify(tid, 'tag', req.user!.id, postId, 'tagged you in a post'));
  // @mentions
  const mentionRe = /@([a-zA-Z0-9_.]{3,24})/g;
  let m: RegExpExecArray | null;
  const mentioned = new Set<number>();
  while ((m = mentionRe.exec(content))) {
    const u = db.prepare('SELECT id FROM users WHERE username = ?').get(m[1]) as any;
    if (u && u.id !== req.user!.id && !mentioned.has(u.id)) {
      mentioned.add(u.id);
      notify(u.id, 'mention', req.user!.id, postId, 'mentioned you in a post');
    }
  }
  if (sharedFrom) {
    const orig = db.prepare('SELECT user_id FROM posts WHERE id = ?').get(sharedFrom) as any;
    if (orig) notify(orig.user_id, 'share', req.user!.id, postId, 'shared your post');
  }
  awardTask(req.user!.id, 'daily_post');
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(postId) as any;
  const view = postView(post, req.user!.id);
  if (privacy === 'public') pushChannel('feed:public', { type: 'post:new', post: view }, req.user!.id);
  res.status(201).json({ post: view });
});

router.patch('/posts/:id', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(id) as any;
  if (!post || post.user_id !== req.user!.id) throw new HttpError(404, 'Post not found');
  const content = req.body?.content !== undefined ? cleanText(req.body.content, 5000) : post.content;
  const privacy = req.body?.privacy && ['public', 'friends', 'followers', 'only_me'].includes(req.body.privacy) ? req.body.privacy : post.privacy;
  db.prepare('UPDATE posts SET content = ?, privacy = ?, updated_at = ? WHERE id = ?').run(content, privacy, now(), id);
  db.prepare('DELETE FROM post_hashtags WHERE post_id = ?').run(id);
  const insTag = db.prepare('INSERT OR IGNORE INTO post_hashtags (post_id, tag) VALUES (?,?)');
  extractHashtags(content).forEach((t) => insTag.run(id, t));
  res.json({ post: postView(db.prepare('SELECT * FROM posts WHERE id = ?').get(id), req.user!.id) });
});

router.delete('/posts/:id', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(id) as any;
  if (!post) throw new HttpError(404, 'Post not found');
  if (post.user_id !== req.user!.id && req.user!.role !== 'admin') throw new HttpError(403, 'Not allowed');
  db.prepare('DELETE FROM posts WHERE id = ?').run(id);
  res.json({ ok: true });
});

router.post('/posts/:id/react', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const type = String(req.body?.type || 'like');
  if (!REACTIONS.includes(type)) throw new HttpError(400, 'Invalid reaction');
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(id) as any;
  if (!post || !canViewPost(post, req.user!.id)) throw new HttpError(404, 'Post not found');
  const existing = db.prepare('SELECT type FROM post_reactions WHERE post_id = ? AND user_id = ?').get(id, req.user!.id) as any;
  if (existing?.type === type) {
    db.prepare('DELETE FROM post_reactions WHERE post_id = ? AND user_id = ?').run(id, req.user!.id);
  } else {
    db.prepare(
      'INSERT INTO post_reactions (post_id, user_id, type, created_at) VALUES (?,?,?,?) ON CONFLICT(post_id, user_id) DO UPDATE SET type = excluded.type',
    ).run(id, req.user!.id, type, now());
    notify(post.user_id, 'reaction', req.user!.id, id, `reacted ${type} to your post`);
  }
  res.json({ post: postView(post, req.user!.id) });
});

router.get('/posts/:id/comments', (req, res) => {
  const id = parseId(req.params.id);
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(id) as any;
  if (!post || !canViewPost(post, req.user?.id)) throw new HttpError(404, 'Post not found');
  const rows = db
    .prepare('SELECT * FROM comments WHERE post_id = ? AND is_hidden = 0 ORDER BY created_at ASC LIMIT 300')
    .all(id) as any[];
  res.json({
    comments: rows.map((c) => ({
      ...c,
      author: authorSummary(c.user_id),
      is_mine: c.user_id === req.user?.id,
      replies: rows.filter((r) => r.parent_id === c.id),
    })).filter((c) => !c.parent_id),
  });
});

router.post('/posts/:id/comments', requireAuth, rateLimit('comment', 40, 60000), (req, res) => {
  const id = parseId(req.params.id);
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(id) as any;
  if (!post || !canViewPost(post, req.user!.id)) throw new HttpError(404, 'Post not found');
  const content = cleanText(req.body?.content, 2000).trim();
  if (!content) throw new HttpError(400, 'Comment cannot be empty');
  const parentId = req.body?.parent_id ? parseId(req.body.parent_id) : null;
  if (parentId) {
    const parent = db.prepare('SELECT id, post_id, user_id FROM comments WHERE id = ?').get(parentId) as any;
    if (!parent || parent.post_id !== id) throw new HttpError(400, 'Invalid reply target');
  }
  const info = db.prepare('INSERT INTO comments (post_id, user_id, parent_id, content, created_at) VALUES (?,?,?,?,?)').run(
    id, req.user!.id, parentId, content, now(),
  );
  const commentId = Number(info.lastInsertRowid);
  if (parentId) {
    const parent = db.prepare('SELECT user_id FROM comments WHERE id = ?').get(parentId) as any;
    notify(parent.user_id, 'reply', req.user!.id, id, 'replied to your comment');
  }
  notify(post.user_id, 'comment', req.user!.id, id, parentId ? 'replied to a comment on your post' : 'commented on your post');
  const c = db.prepare('SELECT * FROM comments WHERE id = ?').get(commentId) as any;
  const payload = { ...c, author: authorSummary(c.user_id), is_mine: true };
  pushUser(post.user_id, { type: 'comment', post_id: id, comment: payload });
  res.status(201).json({ comment: payload });
});

router.delete('/comments/:id', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const c = db.prepare('SELECT * FROM comments WHERE id = ?').get(id) as any;
  if (!c) throw new HttpError(404, 'Comment not found');
  const post = db.prepare('SELECT user_id FROM posts WHERE id = ?').get(c.post_id) as any;
  if (c.user_id !== req.user!.id && post?.user_id !== req.user!.id && req.user!.role !== 'admin') throw new HttpError(403, 'Not allowed');
  db.prepare('DELETE FROM comments WHERE id = ? OR parent_id = ?').run(id, id);
  res.json({ ok: true });
});

router.post('/posts/:id/save', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(id) as any;
  if (!post || !canViewPost(post, req.user!.id)) throw new HttpError(404, 'Post not found');
  const existing = db.prepare('SELECT 1 FROM saved_posts WHERE user_id = ? AND post_id = ?').get(req.user!.id, id);
  if (existing) db.prepare('DELETE FROM saved_posts WHERE user_id = ? AND post_id = ?').run(req.user!.id, id);
  else db.prepare('INSERT INTO saved_posts (user_id, post_id, created_at) VALUES (?,?,?)').run(req.user!.id, id, now());
  res.json({ saved: !existing });
});

router.get('/saved', requireAuth, (req, res) => {
  const rows = db
    .prepare('SELECT p.* FROM saved_posts s JOIN posts p ON p.id = s.post_id WHERE s.user_id = ? ORDER BY s.created_at DESC LIMIT 100')
    .all(req.user!.id) as any[];
  res.json({ posts: rows.filter((p) => canViewPost(p, req.user!.id)).map((p) => postView(p, req.user!.id)) });
});

// ---------- Stories ----------
function storyView(s: any, viewerId?: number) {
  const views = (db.prepare('SELECT COUNT(*) c FROM story_views WHERE story_id = ?').get(s.id) as any).c;
  return {
    id: s.id,
    user_id: s.user_id,
    author: authorSummary(s.user_id),
    media_url: s.media_url,
    media_type: s.media_type,
    text: s.text,
    music: s.music ? jsonParse(s.music, null) : null,
    link: s.link,
    tagged: jsonParse<number[]>(s.tagged, []),
    privacy: s.privacy,
    created_at: s.created_at,
    expires_at: s.expires_at,
    views,
    viewed: viewerId ? !!db.prepare('SELECT 1 FROM story_views WHERE story_id = ? AND user_id = ?').get(s.id, viewerId) : false,
    is_mine: viewerId === s.user_id,
  };
}

router.get('/stories', (req, res) => {
  const viewerId = req.user?.id;
  const ts = now();
  let rows: any[] = [];
  if (viewerId) {
    const following = (db.prepare('SELECT following_id id FROM follows WHERE follower_id = ?').all(viewerId) as any[]).map((r) => r.id);
    const friends = (db
      .prepare("SELECT CASE WHEN requester_id = ? THEN addressee_id ELSE requester_id END id FROM friendships WHERE status='accepted' AND (requester_id = ? OR addressee_id = ?)")
      .all(viewerId, viewerId, viewerId) as any[]).map((r) => r.id);
    const ids = [...new Set([...following, ...friends, viewerId])];
    const ph = ids.map(() => '?').join(',');
    rows = db.prepare(`SELECT * FROM stories WHERE expires_at > ? AND user_id IN (${ph}) ORDER BY created_at DESC`).all(ts, ...ids) as any[];
  } else {
    rows = db.prepare("SELECT * FROM stories WHERE expires_at > ? AND privacy = 'public' ORDER BY created_at DESC LIMIT 60").all(ts) as any[];
  }
  rows = rows.filter((s) => {
    if (viewerId && s.user_id !== viewerId && isBlockedBetween(viewerId, s.user_id)) return false;
    if (s.privacy === 'only_me' && s.user_id !== viewerId) return false;
    if (s.privacy === 'friends' && viewerId && s.user_id !== viewerId) {
      const f = db
        .prepare("SELECT 1 FROM friendships WHERE status='accepted' AND ((requester_id=? AND addressee_id=?) OR (requester_id=? AND addressee_id=?))")
        .get(viewerId, s.user_id, s.user_id, viewerId);
      if (!f) return false;
    }
    return true;
  });
  const byUser = new Map<number, any[]>();
  rows.forEach((s) => {
    if (!byUser.has(s.user_id)) byUser.set(s.user_id, []);
    byUser.get(s.user_id)!.push(s);
  });
  res.json({
    groups: [...byUser.entries()].map(([userId, stories]) => ({
      user_id: userId,
      author: authorSummary(userId),
      stories: stories.map((s) => storyView(s, viewerId)),
      all_viewed: viewerId ? stories.every((s) => !!db.prepare('SELECT 1 FROM story_views WHERE story_id = ? AND user_id = ?').get(s.id, viewerId)) : false,
    })),
  });
});

router.post('/stories', requireAuth, rateLimit('story', 20, 60000), (req, res) => {
  const b = req.body || {};
  const mediaUrl = typeof b.media_url === 'string' && b.media_url.startsWith('/uploads/') ? b.media_url : null;
  const mediaType = mediaUrl ? (String(b.media_type || '').startsWith('video') ? 'video' : 'image') : null;
  const text = cleanText(b.text, 300);
  if (!mediaUrl && !text) throw new HttpError(400, 'Story needs a photo, video or text');
  const music = b.music && typeof b.music === 'object' ? JSON.stringify(b.music).slice(0, 2000) : null;
  const link = typeof b.link === 'string' && /^https?:\/\//.test(b.link) ? b.link.slice(0, 500) : null;
  const privacy = ['public', 'friends', 'followers', 'only_me'].includes(b.privacy) ? b.privacy : 'public';
  const tagged = Array.isArray(b.tagged) ? b.tagged.map(Number).filter((n: number) => Number.isInteger(n)).slice(0, 10) : [];
  const ts = now();
  const info = db
    .prepare('INSERT INTO stories (user_id, media_url, media_type, text, music, link, tagged, privacy, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(req.user!.id, mediaUrl, mediaType, text, music, link, JSON.stringify(tagged), privacy, ts, ts + 24 * 3600 * 1000);
  const story = db.prepare('SELECT * FROM stories WHERE id = ?').get(info.lastInsertRowid);
  awardTask(req.user!.id, 'daily_story');
  const view = storyView(story, req.user!.id);
  pushChannel('feed:stories', { type: 'story:new', story: view }, req.user!.id);
  res.status(201).json({ story: view });
});

router.get('/stories/:id', (req, res) => {
  const id = parseId(req.params.id);
  const s = db.prepare('SELECT * FROM stories WHERE id = ?').get(id) as any;
  if (!s) throw new HttpError(404, 'Story not found');
  const isOwner = req.user?.id === s.user_id;
  const viewers = isOwner
    ? db.prepare('SELECT u.id, u.username, u.first_name, u.last_name, u.avatar, sv.created_at FROM story_views sv JOIN users u ON u.id = sv.user_id WHERE sv.story_id = ? ORDER BY sv.created_at DESC').all(id)
    : undefined;
  const reactions = db.prepare('SELECT emoji, COUNT(*) c FROM story_reactions WHERE story_id = ? GROUP BY emoji').all(id);
  res.json({ story: storyView(s, req.user?.id), viewers, reactions });
});

router.post('/stories/:id/view', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const s = db.prepare('SELECT * FROM stories WHERE id = ?').get(id) as any;
  if (!s) throw new HttpError(404, 'Story not found');
  db.prepare('INSERT OR IGNORE INTO story_views (story_id, user_id, created_at) VALUES (?,?,?)').run(id, req.user!.id, now());
  res.json({ ok: true });
});

router.post('/stories/:id/react', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const emoji = String(req.body?.emoji || '❤️').slice(0, 8);
  const s = db.prepare('SELECT * FROM stories WHERE id = ?').get(id) as any;
  if (!s) throw new HttpError(404, 'Story not found');
  db.prepare('INSERT INTO story_reactions (story_id, user_id, emoji, created_at) VALUES (?,?,?,?)').run(id, req.user!.id, emoji, now());
  notify(s.user_id, 'story_reaction', req.user!.id, id, `reacted ${emoji} to your story`);
  res.json({ ok: true });
});

router.post('/stories/:id/reply', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const content = cleanText(req.body?.content, 500).trim();
  if (!content) throw new HttpError(400, 'Reply cannot be empty');
  const s = db.prepare('SELECT * FROM stories WHERE id = ?').get(id) as any;
  if (!s) throw new HttpError(404, 'Story not found');
  if (s.user_id === req.user!.id) throw new HttpError(400, 'You cannot reply to your own story');
  if (isBlockedBetween(req.user!.id, s.user_id)) throw new HttpError(403, 'This user is unavailable');
  let conv = db
    .prepare(
      `SELECT c.id FROM conversations c JOIN conversation_members m1 ON m1.conversation_id = c.id AND m1.user_id = ?
       JOIN conversation_members m2 ON m2.conversation_id = c.id AND m2.user_id = ? WHERE c.is_group = 0 LIMIT 1`,
    )
    .get(req.user!.id, s.user_id) as any;
  if (!conv) {
    const ts = now();
    const ci = db.prepare('INSERT INTO conversations (is_group, owner_id, created_at) VALUES (0, ?, ?)').run(req.user!.id, ts);
    conv = { id: Number(ci.lastInsertRowid) };
    db.prepare('INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?,?,?,?)').run(conv.id, req.user!.id, 'member', ts);
    db.prepare('INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?,?,?,?)').run(conv.id, s.user_id, 'member', ts);
  }
  const mi = db
    .prepare("INSERT INTO messages (conversation_id, sender_id, type, content, created_at) VALUES (?,?,'story_reply',?,?)")
    .run(conv.id, req.user!.id, content, now());
  notify(s.user_id, 'message', req.user!.id, conv.id, `replied to your story: ${content.slice(0, 60)}`);
  pushChannel(`conv:${conv.id}`, { type: 'message', message: db.prepare('SELECT * FROM messages WHERE id = ?').get(mi.lastInsertRowid) });
  res.json({ ok: true, conversation_id: conv.id });
});

router.delete('/stories/:id', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const s = db.prepare('SELECT * FROM stories WHERE id = ?').get(id) as any;
  if (!s) throw new HttpError(404, 'Story not found');
  if (s.user_id !== req.user!.id && req.user!.role !== 'admin') throw new HttpError(403, 'Not allowed');
  db.prepare('DELETE FROM stories WHERE id = ?').run(id);
  res.json({ ok: true });
});

// Story highlights
router.get('/users/:id/highlights', (req, res) => {
  const id = parseId(req.params.id);
  const rows = db.prepare('SELECT * FROM story_highlights WHERE user_id = ? ORDER BY created_at DESC').all(id) as any[];
  res.json({
    highlights: rows.map((h) => ({
      ...h,
      stories: db
        .prepare('SELECT s.* FROM story_highlight_items i JOIN stories s ON s.id = i.story_id WHERE i.highlight_id = ? ORDER BY s.created_at DESC')
        .all(h.id)
        .map((s) => storyView(s, req.user?.id)),
    })),
  });
});

router.post('/highlights', requireAuth, (req, res) => {
  const name = cleanText(req.body?.name, 60).trim();
  if (!name) throw new HttpError(400, 'Highlight name is required');
  const cover = typeof req.body?.cover === 'string' && req.body.cover.startsWith('/uploads/') ? req.body.cover : null;
  const storyIds: number[] = Array.isArray(req.body?.story_ids) ? req.body.story_ids.map(Number).filter((n: number) => Number.isInteger(n)) : [];
  const ts = now();
  const info = db.prepare('INSERT INTO story_highlights (user_id, name, cover, created_at) VALUES (?,?,?,?)').run(req.user!.id, name, cover, ts);
  const hid = Number(info.lastInsertRowid);
  for (const sid of storyIds) {
    const s = db.prepare('SELECT user_id, media_url FROM stories WHERE id = ?').get(sid) as any;
    if (s && s.user_id === req.user!.id) {
      db.prepare('INSERT OR IGNORE INTO story_highlight_items (highlight_id, story_id) VALUES (?,?)').run(hid, sid);
      if (!cover && s.media_url && req.body?.set_cover) db.prepare('UPDATE story_highlights SET cover = ? WHERE id = ?').run(s.media_url, hid);
    }
  }
  res.status(201).json({ highlight: db.prepare('SELECT * FROM story_highlights WHERE id = ?').get(hid) });
});

router.patch('/highlights/:id', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const h = db.prepare('SELECT * FROM story_highlights WHERE id = ?').get(id) as any;
  if (!h || h.user_id !== req.user!.id) throw new HttpError(404, 'Highlight not found');
  const name = req.body?.name !== undefined ? cleanText(req.body.name, 60).trim() || h.name : h.name;
  const cover = typeof req.body?.cover === 'string' && req.body.cover.startsWith('/uploads/') ? req.body.cover : h.cover;
  db.prepare('UPDATE story_highlights SET name = ?, cover = ? WHERE id = ?').run(name, cover, id);
  res.json({ highlight: db.prepare('SELECT * FROM story_highlights WHERE id = ?').get(id) });
});

router.post('/highlights/:id/items', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const h = db.prepare('SELECT * FROM story_highlights WHERE id = ?').get(id) as any;
  if (!h || h.user_id !== req.user!.id) throw new HttpError(404, 'Highlight not found');
  const sid = parseId(req.body?.story_id);
  const s = db.prepare('SELECT user_id, media_url FROM stories WHERE id = ?').get(sid) as any;
  if (!s || s.user_id !== req.user!.id) throw new HttpError(404, 'Story not found');
  db.prepare('INSERT OR IGNORE INTO story_highlight_items (highlight_id, story_id) VALUES (?,?)').run(id, sid);
  if (!h.cover && s.media_url) db.prepare('UPDATE story_highlights SET cover = ? WHERE id = ?').run(s.media_url, id);
  res.json({ ok: true });
});

router.delete('/highlights/:id/items/:storyId', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const h = db.prepare('SELECT * FROM story_highlights WHERE id = ?').get(id) as any;
  if (!h || h.user_id !== req.user!.id) throw new HttpError(404, 'Highlight not found');
  db.prepare('DELETE FROM story_highlight_items WHERE highlight_id = ? AND story_id = ?').run(id, parseId(req.params.storyId));
  res.json({ ok: true });
});

router.delete('/highlights/:id', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const h = db.prepare('SELECT * FROM story_highlights WHERE id = ?').get(id) as any;
  if (!h || h.user_id !== req.user!.id) throw new HttpError(404, 'Highlight not found');
  db.prepare('DELETE FROM story_highlights WHERE id = ?').run(id);
  res.json({ ok: true });
});

// ---------- Music library ----------
router.get('/music', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const filter = String(req.query.filter || 'trending');
  let rows: any[];
  if (filter === 'favorites') {
    if (!req.user) return res.json({ tracks: [], provider_note: 'Login to see favorites' });
    rows = db
      .prepare('SELECT m.* FROM music_favorites f JOIN music_catalog m ON m.id = f.track_id WHERE f.user_id = ? ORDER BY f.created_at DESC')
      .all(req.user.id) as any[];
  } else if (filter === 'new') rows = db.prepare('SELECT * FROM music_catalog WHERE is_new = 1 ORDER BY created_at DESC').all() as any[];
  else if (filter === 'popular') rows = db.prepare('SELECT * FROM music_catalog ORDER BY duration_sec DESC').all() as any[];
  else rows = db.prepare('SELECT * FROM music_catalog WHERE trending = 1 ORDER BY created_at DESC').all() as any[];
  if (q) rows = rows.filter((r) => `${r.title} ${r.artist} ${r.album || ''}`.toLowerCase().includes(q));
  const favIds = new Set(req.user ? (db.prepare('SELECT track_id FROM music_favorites WHERE user_id = ?').all(req.user.id) as any[]).map((r) => r.track_id) : []);
  res.json({
    tracks: rows.map((t) => ({ ...t, favorite: favIds.has(t.id) })),
    provider_note:
      'ROMAONE music catalog supports licensed audio. Tracks without a licensed audio URL open official external links (Spotify/Apple Music/YouTube Music).',
  });
});

router.post('/music/:id/favorite', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  if (!db.prepare('SELECT 1 FROM music_catalog WHERE id = ?').get(id)) throw new HttpError(404, 'Track not found');
  const existing = db.prepare('SELECT 1 FROM music_favorites WHERE user_id = ? AND track_id = ?').get(req.user!.id, id);
  if (existing) db.prepare('DELETE FROM music_favorites WHERE user_id = ? AND track_id = ?').run(req.user!.id, id);
  else db.prepare('INSERT INTO music_favorites (user_id, track_id, created_at) VALUES (?,?,?)').run(req.user!.id, id, now());
  res.json({ favorite: !existing });
});

// ---------- Videos ----------
function videoView(v: any, viewerId?: number) {
  return {
    id: v.id,
    user_id: v.user_id,
    author: authorSummary(v.user_id),
    url: v.url,
    cover: v.cover,
    description: v.description,
    music: v.music ? jsonParse(v.music, null) : null,
    hashtags: jsonParse<string[]>(v.hashtags, []),
    tagged: jsonParse<number[]>(v.tagged, []),
    privacy: v.privacy,
    views: v.views,
    likes: (db.prepare('SELECT COUNT(*) c FROM video_likes WHERE video_id = ?').get(v.id) as any).c,
    comments_count: (db.prepare('SELECT COUNT(*) c FROM video_comments WHERE video_id = ? AND is_hidden = 0').get(v.id) as any).c,
    liked: viewerId ? !!db.prepare('SELECT 1 FROM video_likes WHERE video_id = ? AND user_id = ?').get(v.id, viewerId) : false,
    favorite: viewerId ? !!db.prepare('SELECT 1 FROM video_favorites WHERE video_id = ? AND user_id = ?').get(v.id, viewerId) : false,
    is_mine: viewerId === v.user_id,
    created_at: v.created_at,
  };
}

function canViewVideo(v: any, viewerId?: number) {
  if (viewerId === v.user_id) return true;
  if (viewerId && isBlockedBetween(viewerId, v.user_id)) return false;
  if (v.privacy === 'public') return true;
  if (!viewerId) return false;
  if (v.privacy === 'followers') return !!db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?').get(viewerId, v.user_id);
  if (v.privacy === 'friends') {
    return !!db
      .prepare("SELECT 1 FROM friendships WHERE status='accepted' AND ((requester_id=? AND addressee_id=?) OR (requester_id=? AND addressee_id=?))")
      .get(viewerId, v.user_id, v.user_id, viewerId);
  }
  return false;
}

router.get('/videos', (req, res) => {
  const viewerId = req.user?.id;
  const mode = String(req.query.mode || 'foryou');
  const limit = Math.min(30, Number(req.query.limit || 10));
  const cursor = Number(req.query.cursor || 0);
  let rows: any[];
  if (mode === 'following' || mode === 'friends') {
    if (!viewerId) throw new HttpError(401, 'Login required');
    const ids =
      mode === 'following'
        ? (db.prepare('SELECT following_id id FROM follows WHERE follower_id = ?').all(viewerId) as any[]).map((r) => r.id)
        : (db
            .prepare("SELECT CASE WHEN requester_id = ? THEN addressee_id ELSE requester_id END id FROM friendships WHERE status='accepted' AND (requester_id = ? OR addressee_id = ?)")
            .all(viewerId, viewerId, viewerId) as any[]).map((r) => r.id);
    const all = [...new Set([...ids, viewerId])];
    rows = db
      .prepare(`SELECT * FROM videos WHERE id < ? AND user_id IN (${all.map(() => '?').join(',')}) ORDER BY created_at DESC LIMIT ?`)
      .all(cursor || 1e12, ...all, limit * 3) as any[];
  } else if (mode === 'favorites') {
    if (!viewerId) throw new HttpError(401, 'Login required');
    rows = db
      .prepare('SELECT v.* FROM video_favorites f JOIN videos v ON v.id = f.video_id WHERE f.user_id = ? ORDER BY f.created_at DESC')
      .all(viewerId) as any[];
  } else if (mode === 'popular') {
    rows = db.prepare('SELECT * FROM videos WHERE id < ? ORDER BY views DESC, created_at DESC LIMIT ?').all(cursor || 1e12, limit * 4) as any[];
  } else {
    rows = db.prepare('SELECT * FROM videos WHERE id < ? ORDER BY created_at DESC LIMIT ?').all(cursor || 1e12, limit * 4) as any[];
  }
  if (req.query.user_id) rows = rows.filter((v) => v.user_id === Number(req.query.user_id));
  const snap = rows.length ? rows[rows.length - 1].id : null;
  rows = rows.filter((v) => canViewVideo(v, viewerId)).slice(0, limit);
  res.json({ videos: rows.map((v) => videoView(v, viewerId)), next_cursor: rows.length === limit ? snap : null });
});

router.post('/videos', requireAuth, rateLimit('video', 10, 60000), (req, res) => {
  const b = req.body || {};
  if (typeof b.url !== 'string' || !b.url.startsWith('/uploads/')) throw new HttpError(400, 'Upload a video first');
  const cover = typeof b.cover === 'string' && b.cover.startsWith('/uploads/') ? b.cover : null;
  const privacy = ['public', 'friends', 'followers', 'only_me'].includes(b.privacy) ? b.privacy : 'public';
  const music = b.music && typeof b.music === 'object' ? JSON.stringify(b.music).slice(0, 2000) : null;
  const hashtags = Array.isArray(b.hashtags)
    ? b.hashtags.map((h: any) => String(h).replace(/^#/, '').toLowerCase().slice(0, 50)).filter(Boolean).slice(0, 15)
    : extractHashtags(cleanText(b.description, 2200));
  const tagged = Array.isArray(b.tagged) ? b.tagged.map(Number).filter((n: number) => Number.isInteger(n)).slice(0, 20) : [];
  const info = db
    .prepare('INSERT INTO videos (user_id, url, cover, description, music, hashtags, tagged, privacy, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(req.user!.id, b.url, cover, cleanText(b.description, 2200), music, JSON.stringify(hashtags), JSON.stringify(tagged), privacy, now());
  const v = db.prepare('SELECT * FROM videos WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json({ video: videoView(v, req.user!.id) });
});

router.patch('/videos/:id', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const v = db.prepare('SELECT * FROM videos WHERE id = ?').get(id) as any;
  if (!v || v.user_id !== req.user!.id) throw new HttpError(404, 'Video not found');
  const desc = req.body?.description !== undefined ? cleanText(req.body.description, 2200) : v.description;
  const privacy = req.body?.privacy && ['public', 'friends', 'followers', 'only_me'].includes(req.body.privacy) ? req.body.privacy : v.privacy;
  db.prepare('UPDATE videos SET description = ?, privacy = ? WHERE id = ?').run(desc, privacy, id);
  res.json({ video: videoView(db.prepare('SELECT * FROM videos WHERE id = ?').get(id), req.user!.id) });
});

router.delete('/videos/:id', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const v = db.prepare('SELECT * FROM videos WHERE id = ?').get(id) as any;
  if (!v) throw new HttpError(404, 'Video not found');
  if (v.user_id !== req.user!.id && req.user!.role !== 'admin') throw new HttpError(403, 'Not allowed');
  db.prepare('DELETE FROM videos WHERE id = ?').run(id);
  res.json({ ok: true });
});

router.post('/videos/:id/view', (req, res) => {
  const id = parseId(req.params.id);
  const v = db.prepare('SELECT * FROM videos WHERE id = ?').get(id) as any;
  if (!v) throw new HttpError(404, 'Video not found');
  db.prepare('UPDATE videos SET views = views + 1 WHERE id = ?').run(id);
  res.json({ ok: true });
});

router.post('/videos/:id/like', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const v = db.prepare('SELECT * FROM videos WHERE id = ?').get(id) as any;
  if (!v || !canViewVideo(v, req.user!.id)) throw new HttpError(404, 'Video not found');
  const existing = db.prepare('SELECT 1 FROM video_likes WHERE video_id = ? AND user_id = ?').get(id, req.user!.id);
  if (existing) db.prepare('DELETE FROM video_likes WHERE video_id = ? AND user_id = ?').run(id, req.user!.id);
  else {
    db.prepare('INSERT INTO video_likes (video_id, user_id, created_at) VALUES (?,?,?)').run(id, req.user!.id, now());
    notify(v.user_id, 'like', req.user!.id, id, 'liked your video');
  }
  res.json({ video: videoView(v, req.user!.id) });
});

router.post('/videos/:id/favorite', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const v = db.prepare('SELECT * FROM videos WHERE id = ?').get(id) as any;
  if (!v || !canViewVideo(v, req.user!.id)) throw new HttpError(404, 'Video not found');
  const existing = db.prepare('SELECT 1 FROM video_favorites WHERE video_id = ? AND user_id = ?').get(id, req.user!.id);
  if (existing) db.prepare('DELETE FROM video_favorites WHERE video_id = ? AND user_id = ?').run(id, req.user!.id);
  else db.prepare('INSERT INTO video_favorites (video_id, user_id, created_at) VALUES (?,?,?)').run(id, req.user!.id, now());
  res.json({ video: videoView(v, req.user!.id) });
});

router.get('/videos/:id/comments', (req, res) => {
  const id = parseId(req.params.id);
  const rows = db.prepare('SELECT * FROM video_comments WHERE video_id = ? AND is_hidden = 0 ORDER BY created_at DESC LIMIT 200').all(id) as any[];
  res.json({ comments: rows.map((c) => ({ ...c, author: authorSummary(c.user_id), is_mine: c.user_id === req.user?.id })) });
});

router.post('/videos/:id/comments', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const v = db.prepare('SELECT * FROM videos WHERE id = ?').get(id) as any;
  if (!v || !canViewVideo(v, req.user!.id)) throw new HttpError(404, 'Video not found');
  const content = cleanText(req.body?.content, 1000).trim();
  if (!content) throw new HttpError(400, 'Comment cannot be empty');
  const info = db.prepare('INSERT INTO video_comments (video_id, user_id, content, created_at) VALUES (?,?,?,?)').run(id, req.user!.id, content, now());
  notify(v.user_id, 'comment', req.user!.id, id, 'commented on your video');
  const c = db.prepare('SELECT * FROM video_comments WHERE id = ?').get(info.lastInsertRowid) as any;
  res.status(201).json({ comment: { ...c, author: authorSummary(c.user_id), is_mine: true } });
});

// ---------- Groups ----------
function groupView(g: any, viewerId?: number) {
  const members = (db.prepare("SELECT COUNT(*) c FROM group_members WHERE group_id = ? AND status = 'active'").get(g.id) as any).c;
  const mine = viewerId ? (db.prepare('SELECT role, status FROM group_members WHERE group_id = ? AND user_id = ?').get(g.id, viewerId) as any) : null;
  return {
    ...g,
    is_private: !!g.is_private,
    conversation_id: g.owner_id && viewerId && mine?.status === 'active' ? g.conversation_id : undefined,
    members,
    my_role: mine?.role || null,
    my_status: mine?.status || null,
    is_member: mine?.status === 'active',
    members_list: db
      .prepare("SELECT u.id, u.username, u.first_name, u.last_name, u.avatar, gm.role FROM group_members gm JOIN users u ON u.id = gm.user_id WHERE gm.group_id = ? AND gm.status = 'active' LIMIT 200")
      .all(g.id),
  };
}

router.get('/groups', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const rows = db.prepare('SELECT * FROM groups ORDER BY created_at DESC LIMIT 100').all() as any[];
  const filtered = q ? rows.filter((g) => `${g.name} ${g.description}`.toLowerCase().includes(q)) : rows;
  res.json({ groups: filtered.map((g) => groupView(g, req.user?.id)) });
});

router.post('/groups', requireAuth, (req, res) => {
  const name = cleanText(req.body?.name, 80).trim();
  if (name.length < 2) throw new HttpError(400, 'Group name is required');
  const ts = now();
  const info = db
    .prepare('INSERT INTO groups (owner_id, name, description, cover, avatar, is_private, rules, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(
      req.user!.id,
      name,
      cleanText(req.body?.description, 1000),
      typeof req.body?.cover === 'string' && req.body.cover.startsWith('/uploads/') ? req.body.cover : null,
      typeof req.body?.avatar === 'string' && req.body.avatar.startsWith('/uploads/') ? req.body.avatar : null,
      req.body?.is_private ? 1 : 0,
      cleanText(req.body?.rules, 2000),
      ts,
    );
  const gid = Number(info.lastInsertRowid);
  const ci = db.prepare('INSERT INTO conversations (is_group, name, owner_id, created_at) VALUES (1, ?, ?, ?)').run(name, req.user!.id, ts);
  const cid = Number(ci.lastInsertRowid);
  db.prepare('UPDATE groups SET conversation_id = ? WHERE id = ?').run(cid, gid);
  db.prepare("INSERT INTO group_members (group_id, user_id, role, status, joined_at) VALUES (?,?,'owner','active',?)").run(gid, req.user!.id, ts);
  db.prepare("INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?,?,'admin',?)").run(cid, req.user!.id, ts);
  res.status(201).json({ group: groupView(db.prepare('SELECT * FROM groups WHERE id = ?').get(gid), req.user!.id) });
});

router.get('/groups/:id', (req, res) => {
  const id = parseId(req.params.id);
  const g = db.prepare('SELECT * FROM groups WHERE id = ?').get(id) as any;
  if (!g) throw new HttpError(404, 'Group not found');
  const view = groupView(g, req.user?.id);
  if (g.is_private && !view.is_member) return res.json({ group: { ...view, members_list: [] }, limited: true });
  res.json({ group: view, limited: false });
});

router.patch('/groups/:id', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const g = db.prepare('SELECT * FROM groups WHERE id = ?').get(id) as any;
  if (!g) throw new HttpError(404, 'Group not found');
  const role = (db.prepare("SELECT role FROM group_members WHERE group_id = ? AND user_id = ? AND status = 'active'").get(id, req.user!.id) as any)?.role;
  if (role !== 'owner' && role !== 'admin' && req.user!.role !== 'admin') throw new HttpError(403, 'Not allowed');
  const name = req.body?.name !== undefined ? cleanText(req.body.name, 80).trim() || g.name : g.name;
  const description = req.body?.description !== undefined ? cleanText(req.body.description, 1000) : g.description;
  const rules = req.body?.rules !== undefined ? cleanText(req.body.rules, 2000) : g.rules;
  const isPrivate = req.body?.is_private !== undefined ? (req.body.is_private ? 1 : 0) : g.is_private;
  const cover = typeof req.body?.cover === 'string' && req.body.cover.startsWith('/uploads/') ? req.body.cover : g.cover;
  const avatar = typeof req.body?.avatar === 'string' && req.body.avatar.startsWith('/uploads/') ? req.body.avatar : g.avatar;
  db.prepare('UPDATE groups SET name = ?, description = ?, rules = ?, is_private = ?, cover = ?, avatar = ? WHERE id = ?').run(
    name, description, rules, isPrivate, cover, avatar, id,
  );
  if (g.conversation_id) db.prepare('UPDATE conversations SET name = ? WHERE id = ?').run(name, g.conversation_id);
  res.json({ group: groupView(db.prepare('SELECT * FROM groups WHERE id = ?').get(id), req.user!.id) });
});

router.delete('/groups/:id', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const g = db.prepare('SELECT * FROM groups WHERE id = ?').get(id) as any;
  if (!g) throw new HttpError(404, 'Group not found');
  if (g.owner_id !== req.user!.id && req.user!.role !== 'admin') throw new HttpError(403, 'Only the owner can delete the group');
  if (g.conversation_id) db.prepare('DELETE FROM conversations WHERE id = ?').run(g.conversation_id);
  db.prepare('DELETE FROM groups WHERE id = ?').run(id);
  res.json({ ok: true });
});

router.post('/groups/:id/join', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const g = db.prepare('SELECT * FROM groups WHERE id = ?').get(id) as any;
  if (!g) throw new HttpError(404, 'Group not found');
  const existing = db.prepare('SELECT status FROM group_members WHERE group_id = ? AND user_id = ?').get(id, req.user!.id) as any;
  const ts = now();
  if (existing) {
    if (existing.status === 'active') return res.json({ group: groupView(g, req.user!.id) });
    if (g.is_private && existing.status === 'pending') return res.json({ group: groupView(g, req.user!.id), pending: true });
    db.prepare("UPDATE group_members SET status = 'active' WHERE group_id = ? AND user_id = ?").run(id, req.user!.id);
  } else {
    const status = g.is_private ? 'pending' : 'active';
    db.prepare("INSERT INTO group_members (group_id, user_id, role, status, joined_at) VALUES (?,?,'member',?,?)").run(id, req.user!.id, status, ts);
    if (status === 'pending') {
      notify(g.owner_id, 'group_join_request', req.user!.id, id, 'requested to join your group');
      return res.json({ group: groupView(g, req.user!.id), pending: true });
    }
  }
  if (g.conversation_id) {
    db.prepare('INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?,?,?,?)').run(g.conversation_id, req.user!.id, 'member', ts);
  }
  res.json({ group: groupView(g, req.user!.id) });
});

router.post('/groups/:id/leave', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const g = db.prepare('SELECT * FROM groups WHERE id = ?').get(id) as any;
  if (!g) throw new HttpError(404, 'Group not found');
  if (g.owner_id === req.user!.id) throw new HttpError(400, 'The owner must transfer or delete the group');
  db.prepare('DELETE FROM group_members WHERE group_id = ? AND user_id = ?').run(id, req.user!.id);
  if (g.conversation_id) db.prepare('DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?').run(g.conversation_id, req.user!.id);
  res.json({ ok: true });
});

router.post('/groups/:id/invite', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const g = db.prepare('SELECT * FROM groups WHERE id = ?').get(id) as any;
  if (!g) throw new HttpError(404, 'Group not found');
  const target = parseId(req.body?.user_id);
  const member = db.prepare("SELECT role FROM group_members WHERE group_id = ? AND user_id = ? AND status = 'active'").get(id, req.user!.id) as any;
  if (!member) throw new HttpError(403, 'Only members can invite');
  if (isBlockedBetween(req.user!.id, target)) throw new HttpError(403, 'This user is unavailable');
  const ts = now();
  const existing = db.prepare('SELECT status FROM group_members WHERE group_id = ? AND user_id = ?').get(id, target) as any;
  if (existing?.status === 'active') throw new HttpError(400, 'User is already a member');
  const isInvite = !g.is_private || g.owner_id === req.user!.id || member.role === 'admin';
  if (existing) db.prepare("UPDATE group_members SET status = ?, role = 'member' WHERE group_id = ? AND user_id = ?").run('pending', id, target);
  else db.prepare("INSERT INTO group_members (group_id, user_id, role, status, joined_at) VALUES (?,?,'member','pending',?)").run(id, target, ts);
  notify(target, 'group_invite', req.user!.id, id, `invited you to join ${g.name}`);
  if (g.conversation_id && !g.is_private && isInvite) {
    db.prepare('INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?,?,?,?)').run(g.conversation_id, target, 'member', ts);
    db.prepare("UPDATE group_members SET status = 'active' WHERE group_id = ? AND user_id = ?").run(id, target);
  }
  res.json({ ok: true });
});

router.post('/groups/:id/requests/:userId/respond', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const uid = parseId(req.params.userId);
  const g = db.prepare('SELECT * FROM groups WHERE id = ?').get(id) as any;
  if (!g) throw new HttpError(404, 'Group not found');
  const role = (db.prepare("SELECT role FROM group_members WHERE group_id = ? AND user_id = ? AND status = 'active'").get(id, req.user!.id) as any)?.role;
  if (g.owner_id !== req.user!.id && role !== 'admin') throw new HttpError(403, 'Not allowed');
  if (req.body?.action === 'accept') {
    db.prepare("UPDATE group_members SET status = 'active' WHERE group_id = ? AND user_id = ?").run(id, uid);
    if (g.conversation_id) db.prepare('INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?,?,?,?)').run(g.conversation_id, uid, 'member', now());
    notify(uid, 'group_accepted', req.user!.id, id, `approved your request to join ${g.name}`);
  } else db.prepare('DELETE FROM group_members WHERE group_id = ? AND user_id = ?').run(id, uid);
  res.json({ ok: true });
});

router.post('/groups/:id/members/:userId/remove', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const uid = parseId(req.params.userId);
  const g = db.prepare('SELECT * FROM groups WHERE id = ?').get(id) as any;
  if (!g) throw new HttpError(404, 'Group not found');
  const role = (db.prepare("SELECT role FROM group_members WHERE group_id = ? AND user_id = ? AND status = 'active'").get(id, req.user!.id) as any)?.role;
  if (g.owner_id !== req.user!.id && role !== 'admin') throw new HttpError(403, 'Not allowed');
  if (uid === g.owner_id) throw new HttpError(400, 'Cannot remove the owner');
  db.prepare('DELETE FROM group_members WHERE group_id = ? AND user_id = ?').run(id, uid);
  if (g.conversation_id) db.prepare('DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?').run(g.conversation_id, uid);
  res.json({ ok: true });
});

router.patch('/groups/:id/members/:userId', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const uid = parseId(req.params.userId);
  const g = db.prepare('SELECT * FROM groups WHERE id = ?').get(id) as any;
  if (!g) throw new HttpError(404, 'Group not found');
  if (g.owner_id !== req.user!.id) throw new HttpError(403, 'Only the owner can change roles');
  const role = req.body?.role === 'admin' ? 'admin' : 'member';
  if (uid === g.owner_id) throw new HttpError(400, 'Cannot change the owner role');
  db.prepare('UPDATE group_members SET role = ? WHERE group_id = ? AND user_id = ?').run(role, id, uid);
  if (g.conversation_id) db.prepare('UPDATE conversation_members SET role = ? WHERE conversation_id = ? AND user_id = ?').run(role === 'admin' ? 'admin' : 'member', g.conversation_id, uid);
  res.json({ ok: true });
});

router.post('/groups/:id/posts', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const g = db.prepare('SELECT * FROM groups WHERE id = ?').get(id) as any;
  if (!g) throw new HttpError(404, 'Group not found');
  const member = db.prepare("SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ? AND status = 'active'").get(id, req.user!.id);
  if (!member) throw new HttpError(403, 'Join the group to post');
  const content = cleanText(req.body?.content, 5000).trim();
  const media = Array.isArray(req.body?.media) ? req.body.media.slice(0, 10).filter((m: any) => typeof m?.url === 'string' && m.url.startsWith('/uploads/')) : [];
  if (!content && !media.length) throw new HttpError(400, 'Post cannot be empty');
  const info = db.prepare('INSERT INTO group_posts (group_id, user_id, content, media, created_at) VALUES (?,?,?,?,?)').run(id, req.user!.id, content, JSON.stringify(media), now());
  const gp = db.prepare('SELECT * FROM group_posts WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json({ post: postView({ ...(gp as any), privacy: 'group', group_id: id, tagged: '[]' }, req.user!.id) });
});

router.delete('/group-posts/:id', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  const gp = db.prepare('SELECT * FROM group_posts WHERE id = ?').get(id) as any;
  if (!gp) throw new HttpError(404, 'Post not found');
  const g = db.prepare('SELECT owner_id FROM groups WHERE id = ?').get(gp.group_id) as any;
  if (gp.user_id !== req.user!.id && g?.owner_id !== req.user!.id && req.user!.role !== 'admin') throw new HttpError(403, 'Not allowed');
  db.prepare('DELETE FROM group_posts WHERE id = ?').run(id);
  res.json({ ok: true });
});

// ---------- Global search ----------
router.get('/search', (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 1) return res.json({ users: [], posts: [], videos: [], hashtags: [], groups: [], live: [], music: [] });
  const like = `%${q.replace(/[%_]/g, '')}%`;
  const viewerId = req.user?.id;
  const tag = q.replace(/^#/, '').toLowerCase();
  res.json({
    users: (db.prepare('SELECT * FROM users WHERE status = ? AND (username LIKE ? OR first_name LIKE ? OR last_name LIKE ?) LIMIT 20').all('active', like, like, like) as any[]).map((u) => publicUser(u, viewerId)),
    posts: (db
      .prepare('SELECT p.* FROM posts p WHERE p.is_hidden = 0 AND p.group_id IS NULL AND (p.content LIKE ? OR p.id IN (SELECT post_id FROM post_hashtags WHERE tag LIKE ?)) ORDER BY p.created_at DESC LIMIT 20')
      .all(like, `%${tag}%`) as any[])
      .filter((p) => canViewPost(p, viewerId))
      .map((p) => postView(p, viewerId)),
    videos: (db.prepare('SELECT * FROM videos WHERE description LIKE ? OR hashtags LIKE ? ORDER BY views DESC LIMIT 20').all(like, `%${tag}%`) as any[])
      .filter((v) => canViewVideo(v, viewerId))
      .map((v) => videoView(v, viewerId)),
    hashtags: (db.prepare('SELECT tag, COUNT(*) c FROM post_hashtags WHERE tag LIKE ? GROUP BY tag ORDER BY c DESC LIMIT 15').all(`%${tag}%`) as any[]),
    groups: (db.prepare('SELECT * FROM groups WHERE name LIKE ? OR description LIKE ? LIMIT 15').all(like, like) as any[]).map((g) => groupView(g, viewerId)),
    live: db.prepare("SELECT * FROM live_streams WHERE status = 'live' AND (title LIKE ? OR description LIKE ?) LIMIT 10").all(like, like),
    music: db.prepare('SELECT * FROM music_catalog WHERE title LIKE ? OR artist LIKE ? OR album LIKE ? LIMIT 15').all(like, like, like),
  });
});

export default router;
