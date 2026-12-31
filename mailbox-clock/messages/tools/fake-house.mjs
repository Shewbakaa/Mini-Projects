// Pretends to be the clock, so the page can be tried before the hardware exists.
// Usage: DEVICE_TOKEN=... npm run house [-- http://localhost:8787]
const base = process.argv[2] ?? 'http://localhost:8787';
const token = process.env.DEVICE_TOKEN;
if (!token) { console.error('Set DEVICE_TOKEN first.'); process.exit(1); }
const call = async (path, method = 'GET') => {
  const response = await fetch(base + path, { method, headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status}`);
  return response;
};
const seen = new Set();
console.log('House is awake. It reads each letter 10 seconds after the flag goes up.');
for (;;) {
  try {
    const { messages } = await (await call('/api/house/messages')).json();
    for (const m of messages.filter((x) => !seen.has(x.id))) {
      seen.add(m.id);
      const bytes = m.photo ? (await (await call(`/api/house/messages/${m.id}/photo`)).arrayBuffer()).byteLength : 0;
      await call(`/api/house/messages/${m.id}/delivered`, 'POST');
      console.log(`Flag up: ${JSON.stringify(m.text)}${bytes ? ` + ${bytes} byte photo` : ''}`);
      setTimeout(() => call(`/api/house/messages/${m.id}/read`, 'POST').then(() => console.log('Read, flag down.'), (e) => console.log(e.message)), 10_000);
    }
  } catch (error) { console.log(error.message); }
  await new Promise((r) => setTimeout(r, 5000));
}
