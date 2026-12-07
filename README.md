# Threadsmith

An open-source, self-hosted toolkit for writing, scheduling and measuring posts on X.

- **Composer:** write single posts or threads. It counts characters the way X does (links count as 23, CJK and emoji as 2), shows a live preview, splits long text into a thread and can number the parts 1/n.
- **AI writing (Claude):** rewrite a draft, suggest opening lines, turn notes into a thread, or brainstorm post ideas. Everything follows a "voice" description you set once.
- **Queue and slots:** define weekly posting times. "Add to queue" takes the next free slot, or you can pick an exact time. Times follow your chosen time zone, including daylight saving.
- **Calendar:** a month view of scheduled and published posts.
- **Library:** save posts whose structure you like, search them, and "remix" one into original posts on your own topic.
- **Analytics:** impressions, likes, reposts, replies and bookmarks for everything published through the app. They refresh hourly. Includes a chart and a sortable table.
- **Safe publishing:** threads are posted as a reply chain. If a part fails, the parts already posted are recorded, and a retry continues from where it stopped instead of posting duplicates.

It runs on plain Node.js with one dependency (`@anthropic-ai/sdk`). Data lives in a single SQLite file using Node's built-in `node:sqlite`. There's no build step.

## Quick start

Requires **Node.js 22.13 or newer** (24+ recommended).

```bash
npm install
cp .env.example .env    # then edit it
npm start               # http://127.0.0.1:3000
```

### 1. Connect Claude (AI features)

Run `ant auth login` once on the machine (browser sign-in, no key to copy), **or** set `ANTHROPIC_API_KEY` in `.env`. The default model is `claude-opus-5-5`. Change it with `AI_MODEL`.

### 2. Connect X (posting and analytics)

1. Create a project and app at <https://developer.x.com>. Posting requires an API access tier that allows creating posts.
2. Under the app's **User authentication settings**:
   - App permissions: **Read and write**
   - Type of app: **Native App** (public client), or **Web App** if you want a client secret
   - Callback URI: `http://127.0.0.1:3000/auth/x/callback` (must match `BASE_URL`)
3. Copy the **OAuth 2.0 Client ID** (and the secret, for Web Apps) into `.env`.
4. Restart and click **Settings → Connect X account**.

Threadsmith requests the scopes `tweet.read tweet.write users.read offline.access`. The refresh token lets scheduled posts go out without you being there.

## Self-hosting

- The server only listens on `127.0.0.1` by default. To expose it, put it behind HTTPS (Caddy, nginx, a tunnel) and set `HOST=0.0.0.0`, `BASE_URL=https://your-domain` and **`APP_PASSWORD`**. Without a password, anyone who reaches the port can post as you.
- Scheduled posts go out only while the server is running. Run it under systemd, pm2, Docker or similar.
- Back up `data/threadsmith.db`. It holds your posts and your X tokens, which are stored unencrypted, so protect the file like a password.

Example systemd unit:

```ini
[Service]
WorkingDirectory=/opt/threadsmith
ExecStart=/usr/bin/node src/server.js
Restart=always
```

## Development

```bash
npm run dev   # restarts on file changes
npm test      # unit + HTTP tests; the X API is faked, no network needed
```

Layout:

| Path | What it does |
|---|---|
| `src/server.js` | HTTP server, JSON API, static files, startup |
| `src/db.js` | SQLite schema and queries |
| `src/x.js` | X API v2 client: OAuth 2.0 PKCE, token refresh, posting threads, metrics |
| `src/ai.js` | Claude prompts for rewrite, hooks, thread, remix and ideas |
| `src/scheduler.js` | Publishes due posts every 30 s and refreshes metrics hourly |
| `src/tweet-text.js` | Weighted character counting and thread splitting (shared with the browser) |
| `src/slots.js` | Time-zone-aware slot maths (shared with the browser) |
| `public/` | The web UI: vanilla JS with no framework |

### API

All endpoints take and return JSON. Write requests must send `Content-Type: application/json` and come from the same origin.

| Method | Path | |
|---|---|---|
| GET | `/api/state` | account, model, settings |
| PUT | `/api/settings` | `{timezone, voice, numbered}` |
| GET | `/api/posts?status=` | list posts |
| POST | `/api/posts` | `{parts: [..], action: draft\|queue\|schedule\|now, scheduled_at?}` |
| PATCH | `/api/posts/:id` | `{parts?, scheduled_at?}` |
| POST | `/api/posts/:id/queue` · `/unschedule` · `/publish` | |
| DELETE | `/api/posts/:id` | |
| GET | `/api/calendar?from=&to=` | posts in a time range |
| GET/POST/DELETE | `/api/slots` | posting slots `{days: [0-6], time: "HH:MM"}` |
| GET/POST/DELETE | `/api/library` | saved posts |
| POST | `/api/ai/rewrite` · `hooks` · `thread` · `remix` · `ideas` | AI writing |
| POST | `/api/tools/split` | `{text, numbered}` → `{parts}` |
| GET | `/api/analytics` · POST `/api/analytics/refresh` | metrics |

## Contributing

Issues and pull requests are welcome. Please keep the dependency count low and run `npm test` before you submit.

## License

MIT. See [LICENSE](LICENSE).

Threadsmith is an independent project. It is not affiliated with X Corp. or any other social-media tool.
