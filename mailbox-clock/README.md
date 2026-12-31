# Mailbox clock

A wooden house-shaped alarm clock with a touchscreen pet. When a letter arrives, a red flag on the side goes up. Work in progress: the hardware and its firmware are not here yet.

| Folder | What it is |
| --- | --- |
| [`preview/`](preview/index.html) | A clickable preview of the clock's screens and animations. Open `index.html` in a browser. |
| [`messages/`](messages/) | The private web page for sending letters and photos, and the API the clock reads them from. |

## Message page

A Cloudflare Worker with a D1 database. The clock asks it for new letters, so it works behind any home Wi-Fi without opening ports.

- Text up to 240 characters and 7 lines, a photo, or both, with a live preview of the clock's screen
- Shows whether each letter is waiting, delivered or read, and whether the clock is online
- An unread letter can be taken back
- Photos are shrunk in the browser to fit 800 × 480, which also removes their location data

### Run it locally

Needs Node 22 or newer.

```sh
cd messages
npm install
cp .dev.vars.example .dev.vars   # then change the values
npm run setup:local
npm run dev                      # http://localhost:8787
```

In a second terminal, pretend to be the clock. Use the token from `.dev.vars`:

```sh
DEVICE_TOKEN="another-long-random-string" npm run house
```

`npm test` runs the API tests against a temporary database.

### Put it online

Needs a Cloudflare account.

```sh
npx wrangler login
npx wrangler d1 create mailbox-clock     # copy its id into wrangler.jsonc
npx wrangler secret put APP_PASSWORD     # what you type to sign in; make it long
npx wrangler secret put SESSION_SECRET   # openssl rand -hex 32
npx wrangler secret put DEVICE_TOKEN     # openssl rand -hex 32, also goes in the clock
npm run deploy
```

Changing `APP_PASSWORD` signs out every browser. Never commit `.dev.vars` or real secrets.

### API for the clock

Every request sends `Authorization: Bearer <DEVICE_TOKEN>`.

| Request | Use |
| --- | --- |
| `GET /api/house/messages` | Up to 10 unread letters, oldest first, and the current time in `now`. Ask about every 15 seconds. |
| `GET /api/house/messages/:id/photo` | The photo, as a baseline JPEG no larger than 800 × 480 |
| `POST /api/house/messages/:id/delivered` | The clock has saved the letter and raised the flag |
| `POST /api/house/messages/:id/read` | The letter was opened and the flag is down. `404` means it was taken back. |
