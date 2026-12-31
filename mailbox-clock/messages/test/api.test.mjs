import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

const PORT = 8799, BASE = `http://localhost:${PORT}`;
const store = mkdtempSync(join(tmpdir(), 'mailbox-'));
const wrangler = join('node_modules', '.bin', 'wrangler');
let server, cookie;

before(async () => {
  const setup = spawnSync(wrangler, ['d1', 'migrations', 'apply', 'mailbox-clock', '--local', '--persist-to', store], { encoding: 'utf8', env: { ...process.env, CI: '1' } });
  assert.equal(setup.status, 0, setup.stderr);
  server = spawn(wrangler, ['dev', '--port', String(PORT), '--persist-to', store,
    '--var', 'APP_PASSWORD:open-sesame', '--var', 'SESSION_SECRET:test-secret', '--var', 'DEVICE_TOKEN:house-token'],
  { stdio: 'ignore', detached: true });
  for (let i = 0; i < 80; i++) {
    try { await fetch(`${BASE}/api/messages`); return; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  throw new Error('wrangler dev did not start');
});
after(() => { if (server) process.kill(-server.pid); rmSync(store, { recursive: true, force: true }); });

const login = (password) => fetch(`${BASE}/api/login`, { method: 'POST', body: JSON.stringify({ password }) });
const me = (path, options = {}) => fetch(BASE + path, { ...options, headers: { Cookie: cookie, ...options.headers } });
const house = (path, method = 'GET', token = 'house-token') => fetch(BASE + path, { method, headers: { Authorization: `Bearer ${token}` } });
const send = (fields) => {
  const form = new FormData();
  for (const [key, value] of Object.entries({ id: crypto.randomUUID(), ...fields })) form.set(key, value);
  return me('/api/messages', { method: 'POST', body: form });
};
// Only the header parts of a JPEG, which is all the server reads.
const jpeg = (width, height, marker = 0xc0) => new Blob([new Uint8Array([
  0xff, 0xd8, 0xff, marker, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0, 0xff, 0xd9,
])], { type: 'image/jpeg' });

test('nothing is readable without signing in', async () => {
  assert.equal((await fetch(`${BASE}/api/messages`)).status, 401);
  assert.equal((await fetch(`${BASE}/api/messages`, { headers: { Cookie: 'mailbox=9999999999999.abc' } })).status, 401);
  assert.equal((await house('/api/house/messages', 'GET', 'wrong')).status, 401);
  assert.equal((await fetch(`${BASE}/api/messages`, { headers: { Authorization: 'Bearer house-token' } })).status, 401);
});

test('signing in needs the right password', async () => {
  assert.equal((await login('nope')).status, 401);
  const response = await login('open-sesame');
  assert.equal(response.status, 200);
  const header = response.headers.get('set-cookie');
  assert.match(header, /HttpOnly; SameSite=Strict/);
  cookie = header.split(';')[0];
  assert.equal((await me('/api/messages')).status, 200);
});

test('other sites cannot send letters', async () => {
  const response = await me('/api/messages', { method: 'POST', body: new FormData(), headers: { Origin: 'https://evil.example' } });
  assert.equal(response.status, 403);
});

test('a letter goes from sent to delivered to read', async () => {
  const { message } = await (await send({ text: '  Good morning! \u{1F431}  ', photo: jpeg(320, 480) })).json();
  assert.equal(message.text, 'Good morning! \u{1F431}');
  assert.deepEqual(message.photo, { width: 320, height: 480 });

  const waiting = await (await house('/api/house/messages')).json();
  assert.deepEqual(waiting.messages.map((m) => m.id), [message.id]);
  const photo = await house(`/api/house/messages/${message.id}/photo`);
  assert.equal(photo.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(new Uint8Array(await photo.arrayBuffer()), new Uint8Array(await jpeg(320, 480).arrayBuffer()));

  assert.equal((await (await me('/api/messages')).json()).flagUp, false);
  await house(`/api/house/messages/${message.id}/delivered`, 'POST');
  let list = await (await me('/api/messages')).json();
  assert.ok(list.messages[0].deliveredAt && !list.messages[0].readAt);
  assert.equal(list.flagUp, true);
  assert.ok(list.houseSeenAt);

  await house(`/api/house/messages/${message.id}/read`, 'POST');
  list = await (await me('/api/messages')).json();
  assert.ok(list.messages[0].readAt);
  assert.equal(list.flagUp, false);
  assert.equal((await (await house('/api/house/messages')).json()).messages.length, 0);
  assert.equal((await me(`/api/messages/${message.id}`, { method: 'DELETE' })).status, 409);
});

test('retrying the same letter sends it once', async () => {
  const id = crypto.randomUUID();
  await send({ id, text: 'Once' });
  await send({ id, text: 'Once' });
  const { messages } = await (await house('/api/house/messages')).json();
  assert.equal(messages.filter((m) => m.text === 'Once').length, 1);
  assert.equal((await me(`/api/messages/${id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await house(`/api/house/messages/${id}/read`, 'POST')).status, 404);
});

test('letters the clock cannot show are refused', async () => {
  assert.equal((await send({ text: '   ' })).status, 400);
  assert.equal((await send({ text: 'x'.repeat(241) })).status, 400);
  assert.equal((await send({ text: Array(8).fill('hi').join('\n') })).status, 400);
  assert.equal((await send({ text: 'hi', photo: jpeg(801, 480) })).status, 400);
  assert.equal((await send({ text: 'hi', photo: jpeg(100, 100, 0xc2) })).status, 400);
  assert.equal((await send({ text: 'hi', photo: new Blob(['<svg/>']) })).status, 400);
  assert.equal((await send({ text: 'hi', photo: new Blob([new Uint8Array(400 * 1024)]) })).status, 413);
  assert.equal((await send({ id: 'x', text: 'hi' })).status, 400);
});

test('guessing the password is slowed down', async () => {
  let last;
  for (let i = 0; i < 9; i++) last = await login('guess');
  assert.equal(last.status, 429);
  assert.equal((await login('open-sesame')).status, 429);
});
