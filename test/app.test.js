import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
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

let server, base, store, xlog;
before(async () => {
  store = openDb(":memory:");
  xlog = [];
  const x = new XClient({ clientId: "cid", redirectUri: "http://localhost/cb", store, fetch: fakeXFetch(xlog) });
  store.setSetting("x_auth", { access_token: "tok", refresh_token: "r", expires_at: Date.now() + 3_600_000 });
  store.setSetting("x_user", { username: "tester", name: "Tester" });
  const scheduler = new Scheduler({ store, x, log: { info() {}, error() {} } });
  server = http.createServer(createApp({ store, x, writer: fakeWriter, scheduler, config: { timezone: "UTC", password: "" } }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  server.scheduler = scheduler;
});
after(() => server.close());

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
