import { shrinkPhoto } from '/photo.js';

const MAX_TEXT = 240;
const MAX_LINES = 7;
const REFRESH_MS = 15_000;
const HOUSE_AWAY_MS = 2 * 60_000;
const DRAFT = 'mailbox-draft';
const $ = (id) => document.getElementById(id);

let photo = null;      // { blob, url } ready to send
let draftId = crypto.randomUUID();
let sent = [];         // newest first
let olderLoaded = false;
let timer;

const season = ['winter', 'winter', 'spring', 'spring', 'spring', 'summer', 'summer', 'summer', 'fall', 'fall', 'fall', 'winter'];
document.documentElement.dataset.season = season[new Date().getMonth()];

async function api(path, options) {
  let response;
  try { response = await fetch(path, options); } catch { throw new Error('No connection. Your letter is still here, so try again.'); }
  const body = await response.json().catch(() => ({}));
  if (response.status === 401 && path !== '/api/login') showSignIn();
  if (!response.ok) throw new Error(body.error ?? 'Something went wrong. Try again.');
  return body;
}

function showSignIn() {
  clearInterval(timer);
  $('app').hidden = true;
  $('signin').hidden = false;
  $('password').focus();
}

/* ---------- Preview and composer ---------- */

const text = () => $('text').value.trim();
const length = () => [...text()].length;
const lines = () => text().split('\n').length;

function drawPreview() {
  const words = text(), n = length(), letter = $('letter');
  letter.dataset.size = n > 110 || lines() > 4 ? 'l' : n > 40 || lines() > 2 ? 'm' : 's';
  if (photo) letter.dataset.photo = words ? 'with-text' : 'only'; else delete letter.dataset.photo;
  letter.classList.toggle('blank', !words && !photo);
  $('letter-text').textContent = words || 'Your letter shows here';
  $('letter-photo').hidden = !photo;
  if (photo) $('letter-photo').src = photo.url; else $('letter-photo').removeAttribute('src');
  $('photo-name').textContent = photo ? 'Change photo' : 'Add a photo';
  $('remove-photo').hidden = !photo;
  $('count').textContent = lines() > MAX_LINES ? `${lines()} / ${MAX_LINES} lines` : `${n} / ${MAX_TEXT}`;
  $('count').classList.toggle('over', n > MAX_TEXT || lines() > MAX_LINES);
  $('send').disabled = (!words && !photo) || n > MAX_TEXT || lines() > MAX_LINES;
}

function clearPhoto() {
  if (photo) URL.revokeObjectURL(photo.url);
  photo = null;
  $('photo').value = '';
}

$('text').addEventListener('input', () => {
  try { localStorage.setItem(DRAFT, $('text').value); } catch {}
  draftId = crypto.randomUUID();
  $('note').textContent = '';
  drawPreview();
});

$('photo').addEventListener('change', async () => {
  const file = $('photo').files[0];
  if (!file) return;
  $('note').textContent = '';
  try {
    const blob = await shrinkPhoto(file);
    clearPhoto();
    photo = { blob, url: URL.createObjectURL(blob) };
    draftId = crypto.randomUUID();
  } catch {
    $('photo').value = '';
    $('note').textContent = 'That photo could not be opened. Try a JPEG or PNG.';
  }
  drawPreview();
});

$('remove-photo').addEventListener('click', () => { clearPhoto(); draftId = crypto.randomUUID(); drawPreview(); $('photo').focus(); });

$('compose').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData();
  form.set('id', draftId);
  form.set('text', text());
  if (photo) form.set('photo', photo.blob, 'photo.jpg');
  $('send').disabled = $('text').readOnly = $('photo').disabled = $('remove-photo').disabled = true;
  $('send').textContent = 'Sending\u2026';
  $('note').textContent = '';
  try {
    const { message } = await api('/api/messages', { method: 'POST', body: form });
    sent = [message, ...sent.filter((m) => m.id !== message.id)];
    $('text').value = '';
    try { localStorage.removeItem(DRAFT); } catch {}
    clearPhoto();
    draftId = crypto.randomUUID();
    $('note').textContent = 'Sent. The flag goes up when the clock picks it up.';
    drawList();
  } catch (error) {
    $('note').textContent = error.message;
  } finally {
    $('text').readOnly = $('photo').disabled = $('remove-photo').disabled = false;
    $('send').textContent = 'Send to the clock';
    drawPreview();
  }
});

/* ---------- Sent letters ---------- */

const time = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function state(m) {
  if (m.readAt) return ['Read ' + time.format(m.readAt), ''];
  if (m.deliveredAt) return ['Flag is up, not read yet', 'waiting'];
  return ['Waiting for the clock', 'waiting'];
}

function drawList() {
  $('list').replaceChildren(...sent.map((m) => {
    const li = document.createElement('li'), words = document.createElement('p'), meta = document.createElement('div');
    words.textContent = m.text || 'Photo';
    meta.className = 'meta';
    const [label, kind] = state(m), status = document.createElement('span'), when = document.createElement('span');
    status.textContent = label; status.className = kind;
    when.textContent = 'Sent ' + time.format(m.sentAt);
    meta.append(when, status);
    if (!m.readAt) {
      const undo = document.createElement('button');
      undo.className = 'plain'; undo.textContent = 'Take back';
      undo.addEventListener('click', () => takeBack(m.id, undo));
      meta.append(undo);
    }
    li.append(words, meta);
    if (m.photo) {
      const img = document.createElement('img');
      Object.assign(img, { src: `/api/messages/${m.id}/photo`, width: m.photo.width, height: m.photo.height, alt: 'Photo in this letter', loading: 'lazy' });
      li.append(img);
    }
    return li;
  }));
  $('empty').hidden = sent.length > 0;
}

async function takeBack(id, button) {
  button.disabled = true;
  try {
    await api(`/api/messages/${id}`, { method: 'DELETE' });
    sent = sent.filter((m) => m.id !== id);
    $('note').textContent = 'Letter taken back.';
    drawList();
  } catch (error) { $('note').textContent = error.message; }
  refresh().catch(() => {});
}

let lastDrawn = '';
async function refresh() {
  const data = await api('/api/messages');
  const oldest = data.messages.at(-1)?.sentAt ?? Infinity;
  sent = olderLoaded ? [...data.messages, ...sent.filter((m) => m.sentAt < oldest)] : data.messages;
  if (!olderLoaded) $('older').hidden = !data.more;
  $('flag').classList.toggle('up', data.flagUp);
  const away = data.houseSeenAt === null ? null : data.now - data.houseSeenAt;
  $('status').textContent = away === null ? 'The clock has not connected yet.'
    : away < HOUSE_AWAY_MS ? 'The clock is online.'
    : `The clock was last online ${time.format(data.houseSeenAt)}. Letters will wait for it.`;
  // Redraw only on a change, so a button being pressed is not replaced.
  const now = JSON.stringify(sent);
  if (now !== lastDrawn) { lastDrawn = now; drawList(); }
}

$('older').addEventListener('click', async () => {
  try {
    const data = await api(`/api/messages?before=${sent.at(-1).sentAt}`);
    olderLoaded = true;
    sent = [...sent, ...data.messages];
    $('older').hidden = !data.more;
    drawList();
  } catch (error) { $('note').textContent = error.message; }
});

/* ---------- Sign in ---------- */

async function start() {
  await refresh();
  $('signin').hidden = true;
  $('app').hidden = false;
  clearInterval(timer);
  timer = setInterval(() => { if (!document.hidden) refresh().catch(() => {}); }, REFRESH_MS);
}

$('login').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('login-error').textContent = '';
  try {
    await api('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: $('password').value }) });
    $('password').value = '';
    await start();
  } catch (error) { $('login-error').textContent = error.message; }
});

$('logout').addEventListener('click', async () => {
  try { await api('/api/logout', { method: 'POST' }); } catch (error) { $('note').textContent = error.message; return; }
  sent = []; lastDrawn = ''; olderLoaded = false;
  showSignIn();
});

document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('app').hidden) refresh().catch(() => {}); });

try { $('text').value = localStorage.getItem(DRAFT) ?? ''; } catch {}
drawPreview();
start().catch((error) => { showSignIn(); if (!/sign in/i.test(error.message)) $('login-error').textContent = error.message; });
