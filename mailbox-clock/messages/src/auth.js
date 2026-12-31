const enc = new TextEncoder();
const WEEK = 7 * 24 * 60 * 60 * 1000;
const SESSION_MS = 8 * WEEK;
const COOKIE = 'mailbox';

export async function sameSecret(a, b) {
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest('SHA-256', enc.encode(String(s)))));
  return crypto.subtle.timingSafeEqual(x, y);
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

// Signing with the password too means changing it signs every browser out.
async function sign(env, value) {
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(`${env.SESSION_SECRET}\n${env.APP_PASSWORD}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(value)));
}

function cookie(url, value, maxAge) {
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}

export async function newSession(env, url) {
  const expires = String(Date.now() + SESSION_MS);
  return cookie(url, `${expires}.${await sign(env, expires)}`, SESSION_MS / 1000);
}

export const endSession = (url) => cookie(url, '', 0);

export async function hasSession(request, env) {
  const raw = request.headers.get('Cookie') ?? '';
  const value = raw.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  const [expires, signature] = (value ?? '').split('.');
  if (!expires || !signature || !(Number(expires) > Date.now())) return false;
  return sameSecret(signature, await sign(env, expires));
}

export async function isHouse(request, env) {
  const header = request.headers.get('Authorization') ?? '';
  return header.startsWith('Bearer ') && sameSecret(header.slice(7), env.DEVICE_TOKEN);
}
