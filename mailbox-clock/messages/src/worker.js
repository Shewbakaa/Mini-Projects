import { endSession, hasSession, isHouse, newSession, sameSecret } from './auth.js';
import { jpegInfo } from './jpeg.js';

const MAX_TEXT = 240;
const MAX_LINES = 7;
const MAX_PHOTO = 300 * 1024;
const MAX_BODY = MAX_PHOTO + 8 * 1024;
const LOGIN_WINDOW = 15 * 60 * 1000;
const LOGIN_TRIES = 8;
const PAGE = 30;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const json = (data, init = {}) =>
  Response.json(data, { ...init, headers: { 'Cache-Control': 'no-store', ...init.headers } });

const present = (row) => ({
  id: row.id,
  text: row.text,
  photo: row.photo_w ? { width: row.photo_w, height: row.photo_h } : null,
  sentAt: row.sent_at,
  deliveredAt: row.delivered_at,
  readAt: row.read_at,
});
const FIELDS = 'id, text, photo_w, photo_h, sent_at, delivered_at, read_at';

async function login(request, env, url) {
  const ip = request.headers.get('CF-Connecting-IP') ?? 'local';
  const now = Date.now();
  // Record the try before checking it, so parallel guesses all count.
  await env.DB.batch([
    env.DB.prepare('DELETE FROM login_attempts WHERE at < ?').bind(now - LOGIN_WINDOW),
    env.DB.prepare('INSERT INTO login_attempts (ip, at) VALUES (?, ?)').bind(ip, now),
  ]);
  const { tries } = await env.DB.prepare('SELECT COUNT(*) AS tries FROM login_attempts WHERE ip = ?').bind(ip).first();
  if (tries > LOGIN_TRIES) throw new HttpError(429, 'Too many tries. Wait 15 minutes, then try again.');

  const body = await request.json().catch(() => null);
  if (typeof body?.password !== 'string' || !(await sameSecret(body.password, env.APP_PASSWORD))) {
    throw new HttpError(401, 'That password is not right.');
  }
  await env.DB.prepare('DELETE FROM login_attempts WHERE ip = ?').bind(ip).run();
  return json({ ok: true }, { headers: { 'Set-Cookie': await newSession(env, url) } });
}

async function listMessages(env, url) {
  const before = Number(url.searchParams.get('before')) || Number.MAX_SAFE_INTEGER;
  const [list, house, raised] = await env.DB.batch([
    env.DB.prepare(`SELECT ${FIELDS} FROM messages WHERE sent_at < ? ORDER BY sent_at DESC LIMIT ?`).bind(before, PAGE + 1),
    env.DB.prepare('SELECT last_seen FROM house WHERE id = 1'),
    env.DB.prepare('SELECT COUNT(*) AS n FROM messages WHERE read_at IS NULL AND delivered_at IS NOT NULL'),
  ]);
  return json({
    messages: list.results.slice(0, PAGE).map(present),
    more: list.results.length > PAGE,
    flagUp: raised.results[0].n > 0,
    houseSeenAt: house.results[0]?.last_seen ?? null,
    now: Date.now(),
  });
}

async function sendMessage(request, env) {
  if (Number(request.headers.get('Content-Length') ?? Infinity) > MAX_BODY) {
    throw new HttpError(413, 'That photo is too big.');
  }
  const form = await request.formData().catch(() => { throw new HttpError(400, 'The message could not be read.'); });
  const id = String(form.get('id') ?? '');
  const text = String(form.get('text') ?? '').replace(/\r\n/g, '\n').trim();
  const file = form.get('photo');
  if (!UUID.test(id)) throw new HttpError(400, 'The message has no valid id.');
  if ([...text].length > MAX_TEXT) throw new HttpError(400, `Keep it to ${MAX_TEXT} characters.`);

  if (text.split('\n').length > MAX_LINES) throw new HttpError(400, `Keep it to ${MAX_LINES} lines.`);

  let photo = null, info = null;
  if (file && typeof file !== 'string' && file.size) {
    if (file.size > MAX_PHOTO) throw new HttpError(413, 'That photo is too big.');
    photo = await file.arrayBuffer();
    info = jpegInfo(new Uint8Array(photo));
    if (!info?.baseline || !info.width || !info.height || info.width > 800 || info.height > 480) {
      throw new HttpError(400, 'The clock cannot show that photo.');
    }
  }
  if (!text && !photo) throw new HttpError(400, 'Write something or add a photo.');

  // The browser picks the id, so retrying after a dropped connection cannot send twice.
  await env.DB.prepare(
    'INSERT OR IGNORE INTO messages (id, text, photo, photo_w, photo_h, sent_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).bind(id, text, photo, info?.width ?? null, info?.height ?? null, Date.now()).run();
  const row = await env.DB.prepare(`SELECT ${FIELDS} FROM messages WHERE id = ?`).bind(id).first();
  return json({ message: present(row) }, { status: 201 });
}

async function photoOf(env, id) {
  const row = await env.DB.prepare('SELECT photo FROM messages WHERE id = ? AND photo IS NOT NULL').bind(id).first();
  if (!row) throw new HttpError(404, 'No photo here.');
  return new Response(new Uint8Array(row.photo), {
    headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' },
  });
}

// What the clock calls. It sends "Authorization: Bearer <DEVICE_TOKEN>".
async function houseApi(request, env, path) {
  if (!(await isHouse(request, env))) throw new HttpError(401, 'Unknown house.');
  const now = Date.now();
  const [, , , , id, action] = path.split('/'); // /api/house/messages/:id/:action

  if (request.method === 'GET' && path === '/api/house/messages') {
    const [, list] = await env.DB.batch([
      env.DB.prepare('UPDATE house SET last_seen = ? WHERE id = 1').bind(now),
      env.DB.prepare(`SELECT ${FIELDS} FROM messages WHERE read_at IS NULL ORDER BY sent_at LIMIT 10`),
    ]);
    return json({ messages: list.results.map(present), now });
  }
  if (request.method === 'GET' && action === 'photo') return photoOf(env, id);
  if (request.method === 'POST' && (action === 'delivered' || action === 'read')) {
    const read = action === 'read' ? now : null;
    const { meta } = await env.DB.prepare(
      'UPDATE messages SET delivered_at = COALESCE(delivered_at, ?), read_at = COALESCE(read_at, ?) WHERE id = ?',
    ).bind(now, read, id).run();
    if (!meta.changes) throw new HttpError(404, 'That message was taken back.');
    return json({ ok: true });
  }
  throw new HttpError(404, 'Not found.');
}

async function route(request, env) {
  for (const name of ['APP_PASSWORD', 'SESSION_SECRET', 'DEVICE_TOKEN']) {
    if (!env[name]) throw new HttpError(500, `${name} is not set.`);
  }
  const url = new URL(request.url);
  const path = url.pathname;
  if (path.startsWith('/api/house/')) return houseApi(request, env, path);

  if (request.method !== 'GET') {
    const origin = request.headers.get('Origin');
    if (origin && origin !== url.origin) throw new HttpError(403, 'Wrong site.');
  }
  if (request.method === 'POST' && path === '/api/login') return login(request, env, url);
  if (request.method === 'POST' && path === '/api/logout') return json({ ok: true }, { headers: { 'Set-Cookie': endSession(url) } });

  if (!path.startsWith('/api/')) throw new HttpError(404, 'Not found.');
  if (!(await hasSession(request, env))) throw new HttpError(401, 'Please sign in.');

  if (path === '/api/messages') {
    if (request.method === 'GET') return listMessages(env, url);
    if (request.method === 'POST') return sendMessage(request, env);
  }
  const [, , , id, action] = path.split('/'); // /api/messages/:id/:action
  if (request.method === 'GET' && action === 'photo') return photoOf(env, id);
  if (request.method === 'DELETE' && id && !action) {
    const { meta } = await env.DB.prepare('DELETE FROM messages WHERE id = ? AND read_at IS NULL').bind(id).run();
    if (!meta.changes) throw new HttpError(409, 'Too late, it has already been read.');
    return json({ ok: true });
  }
  throw new HttpError(404, 'Not found.');
}

export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, { status: error.status });
      console.error(error);
      return json({ error: 'Something went wrong. Try again.' }, { status: 500 });
    }
  },
};
