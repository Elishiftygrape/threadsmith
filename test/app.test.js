import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDb } from "../src/db.js";
import { XClient } from "../src/x.js";
import { Scheduler } from "../src/scheduler.js";
import { createApp } from "../src/server.js";

// A fake X API so the full publish path runs without network access.
function fakeXFetch(log) {
  let n = 100;
  return async (url, opts = {}) => {
    const u = new URL(url);
    log.push(`${opts.method || "GET"} ${u.pathname}`);
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    // ---- media upload (simple + chunked) ----
    if (u.pathname === "/2/media/upload" && opts.method === "POST") {
      const form = opts.body;
      log.push({ upload: "simple", category: form.get("media_category"), bytes: (await form.get("media").arrayBuffer()).byteLength });
      return json(200, { data: { id: "9001", media_key: "3_9001", expires_after_secs: 86400 } });
    }
    if (u.pathname === "/2/media/upload/initialize") {
      log.push({ upload: "init", ...JSON.parse(opts.body) });
      return json(200, { data: { id: "7007", media_key: "7_7007", expires_after_secs: 86400 } });
    }
    if (/^\/2\/media\/upload\/7007\/append$/.test(u.pathname)) {
      log.push({ upload: "append", segment: opts.body.get("segment_index") });
      return new Response(null, { status: 204 });
    }
    if (u.pathname === "/2/media/upload/7007/finalize") {
      log.push({ upload: "finalize" });
      return json(200, { data: { id: "7007", processing_info: { state: "pending", check_after_secs: 1 } } });
    }
    if (u.pathname === "/2/media/upload" && u.searchParams.get("command") === "STATUS") {
      log.push({ upload: "status" });
      return json(200, { data: { id: "7007", processing_info: { state: "succeeded" } } });
    }
    if (u.pathname === "/2/tweets" && opts.method === "POST") {
      const body = JSON.parse(opts.body);
      if (body.text.includes("FAIL")) return json(403, { detail: "duplicate content" });
      log.push(body);
      return json(201, { data: { id: String(n++) } });
    }
    if (u.pathname === "/2/tweets") {
      const ids = u.searchParams.get("ids").split(",");
      return json(200, { data: ids.map((id) => ({ id, public_metrics: { impression_count: 1000, like_count: 10, retweet_count: 2, reply_count: 1, quote_count: 0, bookmark_count: 3 } })) });
    }
    if (u.pathname === "/2/oauth2/token") return json(200, { access_token: "new", refresh_token: "r2", expires_in: 7200 });
    return json(404, {});
  };
}

const fakeWriter = {
  model: "test-model",
  rewrite: async (t) => [`${t} (v1)`, `${t} (v2)`],
  thread: async () => ["a", "b"],
  hooks: async () => ["hook"],
  remix: async (e, topic) => [`about ${topic}`],
  ideas: async () => ["idea"],
};

let server, base, store, xlog, mediaDir;
before(async () => {
  store = openDb(":memory:");
  xlog = [];
  mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), "threadsmith-test-"));
  const x = new XClient({ clientId: "cid", redirectUri: "http://localhost/cb", store, fetch: fakeXFetch(xlog), sleep: async () => {} });
  store.setSetting("x_auth", { access_token: "tok", refresh_token: "r", expires_at: Date.now() + 3_600_000, scope: "tweet.read tweet.write users.read media.write offline.access" });
  store.setSetting("x_user", { username: "tester", name: "Tester" });
  const scheduler = new Scheduler({ store, x, mediaDir, log: { info() {}, error() {} } });
  server = http.createServer(createApp({ store, x, writer: fakeWriter, scheduler, config: { timezone: "UTC", password: "", mediaDir } }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  server.scheduler = scheduler;
});
after(() => {
  server.close();
  fs.rmSync(mediaDir, { recursive: true, force: true });
});

const upload = async (bytes, type) => {
  const res = await fetch(base + "/api/media", { method: "POST", headers: { "Content-Type": type, "X-Threadsmith": "1" }, body: bytes });
  return { status: res.status, body: await res.json() };
};

const call = async (method, path, body) => {
  const res = await fetch(base + path, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
};

test("serves the UI and shared modules", async () => {
  for (const p of ["/", "/app.js", "/styles.css", "/lib/tweet-text.js", "/lib/slots.js"]) {
    const res = await fetch(base + p);
    assert.equal(res.status, 200, p);
  }
  assert.equal((await fetch(base + "/../package.json")).status, 404);
  assert.equal((await fetch(base + "/lib/db.js")).status, 404);
});

test("rejects non-JSON and cross-origin writes", async () => {
  const r1 = await fetch(base + "/api/posts", { method: "POST", body: "parts=x", headers: { "Content-Type": "application/x-www-form-urlencoded" } });
  assert.equal(r1.status, 415);
  const r2 = await fetch(base + "/api/posts", { method: "POST", body: "{}", headers: { "Content-Type": "application/json", Origin: "https://evil.example" } });
  assert.equal(r2.status, 403);
});

test("drafts, validation and queueing into slots", async () => {
  assert.equal((await call("POST", "/api/posts", { parts: ["x".repeat(281)] })).status, 400);
  assert.equal((await call("POST", "/api/posts", { parts: ["hi"], action: "queue" })).status, 400); // no slots yet

  const draft = (await call("POST", "/api/posts", { parts: ["hello world"] })).body;
  assert.equal(draft.status, "draft");

  await call("POST", "/api/slots", { days: [0, 1, 2, 3, 4, 5, 6], time: "09:00" });
  const q1 = (await call("POST", `/api/posts/${draft.id}/queue`, {})).body;
  const q2 = (await call("POST", "/api/posts", { parts: ["second"], action: "queue" })).body;
  assert.equal(q1.status, "scheduled");
  assert.notEqual(q1.scheduled_at, q2.scheduled_at, "two posts never share a slot");
  assert.ok(new Date(q2.scheduled_at) > new Date(q1.scheduled_at));

  const back = (await call("POST", `/api/posts/${q2.id}/unschedule`, {})).body;
  assert.equal(back.status, "draft");
  assert.equal(back.scheduled_at, null);
});

test("scheduler publishes due threads as replies and records metrics", async () => {
  const post = store.createPost({ parts: ["one", "two", "three"], status: "scheduled", scheduled_at: new Date(Date.now() - 1000).toISOString() });
  const results = await server.scheduler.publishDue();
  const done = results.find((p) => p.id === post.id);
  assert.equal(done.status, "posted");
  assert.equal(done.x_ids.length, 3);
  const bodies = xlog.filter((e) => typeof e === "object");
  const last = bodies.slice(-3);
  assert.equal(last[0].reply, undefined);
  assert.equal(last[1].reply.in_reply_to_tweet_id, done.x_ids[0]);
  assert.equal(last[2].reply.in_reply_to_tweet_id, done.x_ids[1]);

  // Running again doesn't double-post.
  assert.equal((await server.scheduler.publishDue()).length, 0);

  await call("POST", "/api/analytics/refresh", {});
  const a = (await call("GET", "/api/analytics")).body;
  assert.ok(a.totals.impressions >= 1000);
  assert.ok(a.posts.some((p) => p.post_id === post.id));
});

test("a failing thread keeps posted ids and retry resumes instead of duplicating", async () => {
  const post = (await call("POST", "/api/posts", { parts: ["start", "FAIL here"] })).body;
  const res = (await call("POST", `/api/posts/${post.id}/publish`, {})).body;
  assert.equal(res.status, "failed");
  assert.equal(res.x_ids.length, 1);
  assert.match(res.error, /duplicate content/);

  // Text of a partly-posted thread can't be edited.
  assert.equal((await call("PATCH", `/api/posts/${post.id}`, { parts: ["start", "fixed"] })).status, 409);

  const before = xlog.filter((e) => typeof e === "object").length;
  store.updatePost(post.id, { parts: ["start", "fixed now"] }); // simulate an out-of-band fix
  const retry = (await call("POST", `/api/posts/${post.id}/publish`, {})).body;
  assert.equal(retry.status, "posted");
  const sent = xlog.filter((e) => typeof e === "object").slice(before);
  assert.equal(sent.length, 1, "only the missing part is sent");
  assert.equal(sent[0].reply.in_reply_to_tweet_id, res.x_ids[0]);
});

test("expired tokens are refreshed before posting", async () => {
  store.setSetting("x_auth", { access_token: "old", refresh_token: "r", expires_at: Date.now() - 1 });
  const res = (await call("POST", "/api/posts", { parts: ["fresh"], action: "now" })).body;
  assert.equal(res.status, "posted");
  assert.equal(store.getSetting("x_auth").access_token, "new");
});

test("library and AI endpoints", async () => {
  const item = (await call("POST", "/api/library", { text: "A great post", author: "@someone", tags: "growth" })).body;
  assert.equal(item.author, "someone");
  assert.equal((await call("GET", "/api/library?q=growth")).body.length, 1);
  assert.equal((await call("GET", "/api/library?q=nomatch")).body.length, 0);
  assert.deepEqual((await call("POST", "/api/ai/remix", { example: "A great post", topic: "cats" })).body.results, ["about cats"]);
  assert.equal((await call("POST", "/api/ai/rewrite", {})).status, 400);
  assert.equal((await call("POST", "/api/ai/unknown", { text: "x" })).status, 404);
});

test("settings validate time zones", async () => {
  assert.equal((await call("PUT", "/api/settings", { timezone: "Mars/Base" })).status, 400);
  assert.equal((await call("PUT", "/api/settings", { timezone: "Europe/Paris" })).body.timezone, "Europe/Paris");
});

test("uploads media, enforces X's limits and serves previews", async () => {
  const png = (await upload(new Uint8Array([137, 80, 78, 71, 1, 2, 3]), "image/png")).body;
  assert.equal(png.mime, "image/png");
  assert.equal((await fetch(`${base}/media/${png.id}`)).headers.get("content-type"), "image/png");

  // Uploads need the custom header (blocks cross-site form posts) and an allowed type.
  assert.equal((await fetch(base + "/api/media", { method: "POST", headers: { "Content-Type": "image/png" }, body: "x" })).status, 415);
  assert.equal((await upload(new Uint8Array([1]), "application/pdf")).status, 415);
  assert.equal((await upload(new Uint8Array(5 * 1024 * 1024 + 1), "image/jpeg")).status, 413);

  const vid = (await upload(new Uint8Array(10), "video/mp4")).body;
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push((await upload(new Uint8Array([i + 1]), "image/jpeg")).body.id);
  assert.equal((await call("POST", "/api/posts", { parts: ["too many"], media: [ids] })).status, 400);
  assert.equal((await call("POST", "/api/posts", { parts: ["mixed"], media: [[png.id, vid.id]] })).status, 400);
  assert.equal((await call("POST", "/api/posts", { parts: ["ghost"], media: [["not-a-real-id"]] })).status, 400);

  // A media-only post (no text) is allowed.
  const ok = (await call("POST", "/api/posts", { parts: [""], media: [[png.id]] })).body;
  assert.equal(ok.status, "draft");
  assert.equal(ok.media[0][0].id, png.id);
});

test("post now uploads an image and a chunked video, then attaches them", async () => {
  const img = (await upload(new Uint8Array([1, 2, 3, 4]), "image/jpeg")).body;
  const vid = (await upload(new Uint8Array(9 * 1024 * 1024), "video/mp4")).body; // 3 chunks of up to 4 MB
  const start = xlog.length;
  const post = (await call("POST", "/api/posts", { parts: ["look at this", "and this video"], media: [[img.id], [vid.id]], action: "now" })).body;
  assert.equal(post.status, "posted", post.error);

  const events = xlog.slice(start).filter((e) => typeof e === "object");
  assert.deepEqual(events.find((e) => e.upload === "simple"), { upload: "simple", category: "tweet_image", bytes: 4 });
  const init = events.find((e) => e.upload === "init");
  assert.equal(init.media_category, "tweet_video");
  assert.equal(init.total_bytes, 9 * 1024 * 1024);
  assert.deepEqual(events.filter((e) => e.upload === "append").map((e) => e.segment), ["0", "1", "2"]);
  assert.ok(events.some((e) => e.upload === "status"), "waits for X to finish processing");

  const tweets = events.filter((e) => "text" in e);
  assert.deepEqual(tweets[0].media, { media_ids: ["9001"] });
  assert.deepEqual(tweets[1].media, { media_ids: ["7007"] });
  assert.equal(tweets[1].reply.in_reply_to_tweet_id, post.x_ids[0]);
});

test("post now works on a queued post and needs sign-in", async () => {
  await call("POST", "/api/slots", { days: [0, 1, 2, 3, 4, 5, 6], time: "10:00" });
  const queued = (await call("POST", "/api/posts", { parts: ["queued then posted early"], action: "queue" })).body;
  const done = (await call("POST", `/api/posts/${queued.id}/publish`, {})).body;
  assert.equal(done.status, "posted");
  assert.equal(done.scheduled_at, null);

  const auth = store.getSetting("x_auth");
  store.setSetting("x_auth", null);
  assert.equal((await call("POST", "/api/posts", { parts: ["hi"], action: "now" })).status, 400);
  store.setSetting("x_auth", auth);
});

test("X app key can be saved from Settings unless .env sets it", async () => {
  // This test app has clientId from the constructor (like .env), so saving is refused.
  assert.equal((await call("PUT", "/api/x/app", { clientId: "abcdefghijklmnop" })).status, 409);
  const s = (await call("GET", "/api/state")).body;
  assert.equal(s.x.configured, true);
  assert.equal(s.x.needsReconnect, false);
  assert.equal(s.x.callbackUrl, "http://localhost/cb");
});

test("app key from Settings is used for sign-in and old sign-ins ask to reconnect", () => {
  const st = openDb(":memory:");
  const x = new XClient({ clientId: "", redirectUri: "http://localhost/cb", store: st });
  assert.equal(x.configured, false);
  st.setSetting("x_app", { clientId: "pasted-client-id", clientSecret: "" });
  assert.equal(x.configured, true);
  const url = new URL(x.startAuth());
  assert.equal(url.searchParams.get("client_id"), "pasted-client-id");
  assert.ok(url.searchParams.get("scope").split(" ").includes("media.write"));
  st.setSetting("x_auth", { access_token: "a", expires_at: Date.now() + 1e6, scope: "tweet.read tweet.write users.read offline.access" });
  assert.equal(x.needsReconnect, true);
});
