import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { openDb } from "./db.js";
import { XClient } from "./x.js";
import { Writer, DEFAULT_MODEL } from "./ai.js";
import { Scheduler } from "./scheduler.js";
import { nextFreeSlot } from "./slots.js";
import { splitIntoThread, weightedLength, MAX_WEIGHTED } from "./tweet-text.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "..");
const PUBLIC = path.join(ROOT, "public");

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".png": "image/png",
};

export function createApp({ store, x, writer, scheduler, config }) {
  const routes = [];
  const route = (method, pattern, handler) => {
    const keys = [];
    const re = new RegExp("^" + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), "([^/]+)")) + "$");
    routes.push({ method, re, keys, handler });
  };

  const settings = () => ({
    timezone: store.getSetting("timezone", config.timezone),
    voice: store.getSetting("voice", ""),
    numbered: store.getSetting("numbered", false),
  });

  const validParts = (parts) => {
    if (!Array.isArray(parts) || !parts.length) throw new HttpError(400, "A post needs at least one part.");
    const clean = parts.map((p) => String(p ?? "").trim());
    clean.forEach((p, i) => {
      if (!p) throw new HttpError(400, `Part ${i + 1} is empty.`);
      if (weightedLength(p) > MAX_WEIGHTED) throw new HttpError(400, `Part ${i + 1} is over ${MAX_WEIGHTED} characters.`);
    });
    return clean;
  };

  const nextSlot = () => {
    const at = nextFreeSlot(store.listSlots(), { timeZone: settings().timezone, taken: store.scheduledTimes() });
    if (!at) throw new HttpError(400, "No free posting slot. Add slots on the Queue page, or pick a time.");
    return at.toISOString();
  };

  const futureIso = (value) => {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) throw new HttpError(400, "Invalid date.");
    if (d.getTime() < Date.now() - 60_000) throw new HttpError(400, "That time is in the past.");
    return d.toISOString();
  };

  // ---------- state & settings ----------
  route("GET", "/api/state", () => ({
    x: { configured: x.configured, connected: x.connected, user: store.getSetting("x_user") },
    ai: { model: writer.model },
    settings: settings(),
    limits: { maxWeighted: MAX_WEIGHTED },
  }));

  route("PUT", "/api/settings", ({ body }) => {
    if ("timezone" in body) {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: body.timezone });
      } catch {
        throw new HttpError(400, "Unknown time zone.");
      }
      store.setSetting("timezone", body.timezone);
    }
    if ("voice" in body) store.setSetting("voice", String(body.voice).slice(0, 4000));
    if ("numbered" in body) store.setSetting("numbered", Boolean(body.numbered));
    return settings();
  });

  // ---------- posts ----------
  route("GET", "/api/posts", ({ query }) => store.listPosts({ status: query.get("status") || undefined }));

  route("POST", "/api/posts", async ({ body }) => {
    const parts = validParts(body.parts);
    const action = body.action || "draft";
    if (action === "draft") return store.createPost({ parts });
    if (action === "queue") return store.createPost({ parts, status: "scheduled", scheduled_at: nextSlot() });
    if (action === "schedule") return store.createPost({ parts, status: "scheduled", scheduled_at: futureIso(body.scheduled_at) });
    if (action === "now") {
      if (!x.connected) throw new HttpError(400, "Connect your X account first (Settings).");
      const post = store.createPost({ parts, status: "publishing" });
      return scheduler.publish(post);
    }
    throw new HttpError(400, "Unknown action.");
  });

  const mustGet = (id) => {
    const p = store.getPost(Number(id));
    if (!p) throw new HttpError(404, "Post not found.");
    return p;
  };

  route("PATCH", "/api/posts/:id", ({ params, body }) => {
    const post = mustGet(params.id);
    if (post.status === "posted" || post.status === "publishing") throw new HttpError(409, "This post is already published.");
    const fields = {};
    if ("parts" in body) {
      if (post.x_ids.length) throw new HttpError(409, "Part of this thread is already on X; its text can't change.");
      fields.parts = validParts(body.parts);
    }
    if ("scheduled_at" in body) {
      fields.scheduled_at = body.scheduled_at ? futureIso(body.scheduled_at) : null;
      fields.status = body.scheduled_at ? "scheduled" : "draft";
      fields.error = null;
    }
    return store.updatePost(post.id, fields);
  });

  route("POST", "/api/posts/:id/queue", ({ params }) => {
    const post = mustGet(params.id);
    if (post.status === "posted" || post.status === "publishing") throw new HttpError(409, "This post is already published.");
    return store.updatePost(post.id, { status: "scheduled", scheduled_at: nextSlot(), error: null });
  });

  route("POST", "/api/posts/:id/unschedule", ({ params }) => {
    const post = mustGet(params.id);
    if (post.status !== "scheduled" && post.status !== "failed") throw new HttpError(409, "Only scheduled or failed posts can go back to drafts.");
    return store.updatePost(post.id, { status: "draft", scheduled_at: null, error: null });
  });

  route("POST", "/api/posts/:id/publish", async ({ params }) => {
    const post = mustGet(params.id);
    if (!x.connected) throw new HttpError(400, "Connect your X account first (Settings).");
    if (post.status === "posted" || post.status === "publishing") throw new HttpError(409, "This post is already published.");
    store.updatePost(post.id, { status: "publishing" });
    return scheduler.publish(store.getPost(post.id));
  });

  route("DELETE", "/api/posts/:id", ({ params }) => {
    const post = mustGet(params.id);
    if (post.status === "publishing") throw new HttpError(409, "This post is being published right now.");
    store.deletePost(post.id);
    return { ok: true };
  });

  route("GET", "/api/calendar", ({ query }) => {
    const from = new Date(query.get("from"));
    const to = new Date(query.get("to"));
    if (Number.isNaN(+from) || Number.isNaN(+to)) throw new HttpError(400, "from and to are required.");
    return store.postsBetween(from.toISOString(), to.toISOString());
  });

  // ---------- slots ----------
  route("GET", "/api/slots", () => store.listSlots());
  route("POST", "/api/slots", ({ body }) => {
    const days = Array.isArray(body.days) ? body.days : [body.day];
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(body.time || "")) throw new HttpError(400, "Time must be HH:MM (24-hour).");
    for (const d of days) {
      const day = Number(d);
      if (!Number.isInteger(day) || day < 0 || day > 6) throw new HttpError(400, "Day must be 0 (Sunday) to 6.");
      store.addSlot(day, body.time);
    }
    return store.listSlots();
  });
  route("DELETE", "/api/slots/:id", ({ params }) => store.deleteSlot(Number(params.id)));
  route("GET", "/api/slots/next", () => ({ at: nextFreeSlot(store.listSlots(), { timeZone: settings().timezone, taken: store.scheduledTimes() }) }));

  // ---------- library ----------
  route("GET", "/api/library", ({ query }) => store.listLibrary(query.get("q") || ""));
  route("POST", "/api/library", ({ body }) => {
    const text = String(body.text || "").trim();
    if (!text) throw new HttpError(400, "Text is required.");
    const likes = body.likes === "" || body.likes == null ? null : Number(body.likes);
    return store.addLibraryItem({
      text: text.slice(0, 10000),
      author: body.author ? String(body.author).replace(/^@/, "").slice(0, 100) : null,
      url: body.url && /^https?:\/\//.test(body.url) ? String(body.url) : null,
      tags: String(body.tags || "").slice(0, 300),
      likes: Number.isFinite(likes) ? likes : null,
    });
  });
  route("DELETE", "/api/library/:id", ({ params }) => {
    store.deleteLibraryItem(Number(params.id));
    return { ok: true };
  });

  // ---------- AI ----------
  route("POST", "/api/ai/:action", async ({ params, body }) => {
    const voice = settings().voice;
    const need = (k) => {
      const v = String(body[k] || "").trim();
      if (!v) throw new HttpError(400, `${k} is required.`);
      return v.slice(0, 20000);
    };
    switch (params.action) {
      case "rewrite":
        return { results: await writer.rewrite(need("text"), { instruction: String(body.instruction || ""), voice }) };
      case "thread":
        return { results: await writer.thread(need("text"), { length: Math.min(Math.max(Number(body.length) || 6, 2), 25), voice }) };
      case "hooks":
        return { results: await writer.hooks(need("text"), { voice }) };
      case "remix":
        return { results: await writer.remix(need("example"), need("topic"), { voice }) };
      case "ideas":
        return { results: await writer.ideas(need("text"), { voice }) };
      default:
        throw new HttpError(404, "Unknown AI action.");
    }
  });

  route("POST", "/api/tools/split", ({ body }) => ({
    parts: splitIntoThread(String(body.text || ""), { numbered: Boolean(body.numbered) }),
  }));

  // ---------- analytics ----------
  route("GET", "/api/analytics", () => {
    const rows = store.latestMetrics();
    const totals = rows.reduce(
      (t, r) => {
        for (const k of ["impressions", "likes", "reposts", "replies", "quotes", "bookmarks"]) t[k] += r[k];
        return t;
      },
      { impressions: 0, likes: 0, reposts: 0, replies: 0, quotes: 0, bookmarks: 0 }
    );
    const engagement = totals.likes + totals.reposts + totals.replies + totals.quotes + totals.bookmarks;
    return {
      totals: { ...totals, posts: rows.length, engagementRate: totals.impressions ? engagement / totals.impressions : 0 },
      posts: rows,
      postedCount: store.listPosts({ status: "posted" }).length,
    };
  });
  route("POST", "/api/analytics/refresh", async () => {
    if (!x.connected) throw new HttpError(400, "Connect your X account first (Settings).");
    return { updated: await scheduler.refreshMetrics() };
  });

  // ---------- X auth ----------
  route("GET", "/auth/x/start", () => {
    if (!x.configured) throw new HttpError(400, "Set X_CLIENT_ID in .env first. See README.");
    return { redirect: x.startAuth() };
  });
  route("GET", "/auth/x/callback", async ({ query }) => {
    if (query.get("error")) return { redirect: "/#settings?x=denied" };
    await x.finishAuth({ code: query.get("code"), state: query.get("state") });
    return { redirect: "/#settings?x=connected" };
  });
  route("POST", "/api/x/disconnect", () => {
    x.disconnect();
    return { ok: true };
  });

  // ---------- request handling ----------
  async function readJson(req) {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > 1_000_000) throw new HttpError(413, "Request too large.");
      chunks.push(c);
    }
    if (!chunks.length) return {};
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw new HttpError(400, "Invalid JSON.");
    }
  }

  function checkAuth(req) {
    if (!config.password) return true;
    const header = req.headers.authorization || "";
    const [scheme, encoded] = header.split(" ");
    if (scheme !== "Basic" || !encoded) return false;
    const pass = Buffer.from(encoded, "base64").toString().split(":").slice(1).join(":");
    const a = crypto.createHash("sha256").update(pass).digest();
    const b = crypto.createHash("sha256").update(config.password).digest();
    return crypto.timingSafeEqual(a, b);
  }

  // Pure modules shared with the browser so counting and slot maths match exactly.
  const SHARED = { "/lib/tweet-text.js": path.join(here, "tweet-text.js"), "/lib/slots.js": path.join(here, "slots.js") };

  function serveStatic(req, res, pathname) {
    const file = SHARED[pathname] || path.normalize(path.join(PUBLIC, pathname === "/" ? "index.html" : pathname));
    if (!SHARED[pathname] && !file.startsWith(PUBLIC + path.sep)) return false;
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return false;
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
      "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff",
    });
    fs.createReadStream(file).pipe(res);
    return true;
  }

  return async function handler(req, res) {
    const url = new URL(req.url, "http://localhost");
    const send = (status, data) => {
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify(data));
    };

    if (!checkAuth(req)) {
      res.writeHead(401, { "WWW-Authenticate": 'Basic realm="Threadsmith"' });
      return res.end("Authentication required");
    }

    try {
      const mutating = !["GET", "HEAD"].includes(req.method);
      if (mutating) {
        // CSRF guard: browsers can't send cross-site JSON without a CORS preflight we never approve.
        if (!(req.headers["content-type"] || "").startsWith("application/json")) throw new HttpError(415, "Send JSON.");
        const origin = req.headers.origin;
        if (origin && new URL(origin).host !== req.headers.host) throw new HttpError(403, "Cross-origin request refused.");
      }

      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = url.pathname.match(r.re);
        if (!m) continue;
        const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
        const body = mutating ? await readJson(req) : {};
        const out = await r.handler({ params, query: url.searchParams, body, req });
        if (out && out.redirect && url.pathname.startsWith("/auth/")) {
          res.writeHead(302, { Location: out.redirect });
          return res.end();
        }
        return send(200, out);
      }

      if (req.method === "GET" && !url.pathname.startsWith("/api/") && serveStatic(req, res, url.pathname)) return;
      throw new HttpError(404, "Not found.");
    } catch (err) {
      const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
      if (status === 500) console.error(err);
      if (url.pathname.startsWith("/auth/")) {
        res.writeHead(302, { Location: `/#settings?x=error&message=${encodeURIComponent(err.message)}` });
        return res.end();
      }
      send(status, { error: status === 500 ? "Internal error. See server log." : err.message });
    }
  };
}

// ---------- boot ----------
function loadEnv() {
  const file = path.join(ROOT, ".env");
  if (fs.existsSync(file)) process.loadEnvFile(file);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  loadEnv();
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || "127.0.0.1";
  const baseUrl = process.env.BASE_URL || `http://${host === "0.0.0.0" ? "localhost" : host}:${port}`;
  const config = {
    timezone: process.env.TZ_DEFAULT || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    password: process.env.APP_PASSWORD || "",
  };
  if (host !== "127.0.0.1" && host !== "localhost" && !config.password) {
    console.warn("WARNING: listening on a public interface without APP_PASSWORD. Anyone who can reach this port can post as you.");
  }

  const store = openDb(path.resolve(ROOT, process.env.DB_PATH || "data/threadsmith.db"));
  const x = new XClient({
    clientId: process.env.X_CLIENT_ID || "",
    clientSecret: process.env.X_CLIENT_SECRET || "",
    redirectUri: `${baseUrl}/auth/x/callback`,
    store,
  });
  const writer = new Writer({ model: process.env.AI_MODEL || DEFAULT_MODEL });
  const scheduler = new Scheduler({ store, x });
  const server = http.createServer(createApp({ store, x, writer, scheduler, config }));
  server.listen(port, host, () => {
    console.log(`Threadsmith running at ${baseUrl}`);
    scheduler.start();
  });
}
