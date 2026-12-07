import { weightedLength, MAX_WEIGHTED } from "/lib/tweet-text.js";
import { zonedParts, zonedToUtc } from "/lib/slots.js";

// ---------- helpers ----------
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const view = $("#view");

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** Tagged template that escapes every interpolation unless wrapped in raw(). */
class Raw { constructor(s) { this.s = s; } }
const raw = (s) => new Raw(s);
function html(strings, ...vals) {
  return raw(strings.reduce((out, s, i) => {
    if (i === 0) return s;
    const v = vals[i - 1];
    const str = v instanceof Raw ? v.s : Array.isArray(v) ? v.map((x) => (x instanceof Raw ? x.s : esc(x))).join("") : esc(v);
    return out + str + s;
  }, ""));
}
const render = (node, tpl) => { node.innerHTML = tpl.s; };

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

let toastTimer;
function toast(msg, isErr = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = "show" + (isErr ? " err" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ""), isErr ? 6000 : 3000);
}

async function busy(btn, fn) {
  const label = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> ' + label;
  try {
    return await fn();
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
    btn.innerHTML = label;
  }
}

let state = null;
const tz = () => state?.settings.timezone || "UTC";

function fmtDate(iso, opts = {}) {
  return new Intl.DateTimeFormat(undefined, { timeZone: tz(), weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", ...opts }).format(new Date(iso));
}
const fmtNum = (n) => new Intl.NumberFormat(undefined, { notation: n >= 10000 ? "compact" : "standard" }).format(n);

/** "YYYY-MM-DDTHH:MM" in the configured zone, for <input type=datetime-local>. */
function toLocalInput(date) {
  const p = zonedParts(date, tz());
  const pad = (n) => String(n).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}
function fromLocalInput(value) {
  const [d, t] = value.split("T");
  const [year, month, day] = d.split("-").map(Number);
  const [hour, minute] = t.split(":").map(Number);
  return zonedToUtc({ year, month, day, hour, minute }, tz());
}

function avatar() {
  const u = state?.x.user;
  if (u?.profile_image_url) return html`<div class="avatar"><img src="${u.profile_image_url}" alt=""></div>`;
  return html`<div class="avatar">${(u?.name || "You")[0]}</div>`;
}

function ring(len) {
  const pct = Math.min(len / MAX_WEIGHTED, 1);
  const r = 7, c = 2 * Math.PI * r;
  const color = len > MAX_WEIGHTED ? "var(--danger)" : len > MAX_WEIGHTED - 20 ? "var(--gold)" : "var(--accent)";
  return `<svg class="ring" viewBox="0 0 18 18"><circle cx="9" cy="9" r="${r}" fill="none" stroke="var(--line)" stroke-width="2"/><circle cx="9" cy="9" r="${r}" fill="none" stroke="${color}" stroke-width="2" stroke-dasharray="${c * pct} ${c}" transform="rotate(-90 9 9)"/></svg>`;
}

// ---------- shell ----------
async function loadState() {
  state = await api("GET", "/api/state");
  const u = state.x.user;
  render($("#account"), state.x.connected && u
    ? html`${u.profile_image_url ? html`<img src="${u.profile_image_url}" alt="">` : ""}@${u.username}`
    : html`<a href="#settings">Connect X account</a>`);
  refreshQueueBadge();
}

async function refreshQueueBadge() {
  const q = await api("GET", "/api/posts?status=scheduled").catch(() => []);
  const b = $("#queue-count");
  b.textContent = q.length;
  b.hidden = !q.length;
}

const views = { compose, queue, calendar, library, analytics, settings };

async function route() {
  const [name, qs] = (location.hash.slice(1) || "compose").split("?");
  const params = new URLSearchParams(qs || "");
  const fn = views[name] || compose;
  $$("nav a").forEach((a) => a.classList.toggle("active", a.dataset.view === (views[name] ? name : "compose")));
  try {
    await fn(params);
  } catch (e) {
    render(view, html`<div class="card error">${e.message}</div>`);
  }
  view.focus({ preventScroll: true });
}

// ---------- compose ----------
let draft = { id: null, parts: [""] };

async function compose(params) {
  if (params.get("id")) {
    const posts = await api("GET", "/api/posts");
    const p = posts.find((x) => String(x.id) === params.get("id"));
    if (p) draft = { id: p.id, parts: [...p.parts], status: p.status, scheduled_at: p.scheduled_at };
    history.replaceState(null, "", "#compose");
  }
  if (params.get("text")) {
    draft = { id: null, parts: [params.get("text")] };
    history.replaceState(null, "", "#compose");
  }

  render(view, html`
    <h1>${draft.id ? "Edit post" : "Compose"}</h1>
    <p class="sub">Write a post or a thread. Press Ctrl+Enter to add it to the queue.</p>
    <div class="grid2">
      <div class="stack">
        <div class="card stack" id="editor"></div>
        <div class="row">
          <button id="add-part">+ Add post to thread</button>
          <button id="split" title="Split long text into posts">Auto-split</button>
          <label class="row" style="margin:0"><input type="checkbox" id="numbered" style="width:auto" ${state.settings.numbered ? "checked" : ""}> Number 1/n</label>
          <span class="spacer"></span>
          ${draft.id ? html`<button id="new">New post</button>` : ""}
        </div>
        <div class="card row">
          <button id="save">Save draft</button>
          <button id="queue-btn" class="primary">Add to queue</button>
          <input type="datetime-local" id="when" style="width:auto" value="${draft.scheduled_at ? toLocalInput(new Date(draft.scheduled_at)) : ""}">
          <button id="schedule">Schedule</button>
          <span class="spacer"></span>
          <button id="now" class="gold" ${state.x.connected ? "" : "disabled title='Connect X first'"}>Post now</button>
        </div>
        <div class="card">
          <h2>Preview</h2>
          <div class="preview" id="preview"></div>
        </div>
      </div>
      <div class="card stack" id="ai">
        <div class="tabs" role="tablist">
          <button data-tab="rewrite" class="active">Rewrite</button>
          <button data-tab="hooks">Hooks</button>
          <button data-tab="thread">Thread</button>
          <button data-tab="ideas">Ideas</button>
        </div>
        <div id="ai-form"></div>
        <div class="suggestions" id="suggestions"></div>
      </div>
    </div>`);

  drawEditor();
  $("#add-part").onclick = () => { draft.parts.push(""); drawEditor(true); };
  $("#numbered").onchange = (e) => api("PUT", "/api/settings", { numbered: e.target.checked }).then((s) => (state.settings = s));
  $("#split").onclick = async () => {
    const { parts } = await api("POST", "/api/tools/split", { text: draft.parts.join("\n\n"), numbered: $("#numbered").checked });
    if (parts.length) { draft.parts = parts; drawEditor(); toast(`Split into ${parts.length} post${parts.length > 1 ? "s" : ""}`); }
  };
  if ($("#new")) $("#new").onclick = () => { draft = { id: null, parts: [""] }; compose(new URLSearchParams()); };

  const submit = (action, extra = {}) => async (e) => {
    const btn = e?.currentTarget || $("#queue-btn");
    await busy(btn, async () => {
      const parts = draft.parts.map((p) => p.trim()).filter(Boolean);
      let post;
      if (draft.id) {
        post = await api("PATCH", `/api/posts/${draft.id}`, { parts });
        if (action === "queue") post = await api("POST", `/api/posts/${draft.id}/queue`, {});
        if (action === "schedule") post = await api("PATCH", `/api/posts/${draft.id}`, extra);
        if (action === "now") post = await api("POST", `/api/posts/${draft.id}/publish`, {});
      } else {
        post = await api("POST", "/api/posts", { parts, action, ...extra });
      }
      if (post.status === "failed") throw new Error(post.error || "Publishing failed.");
      const msgs = {
        draft: "Draft saved",
        queue: `Queued for ${fmtDate(post.scheduled_at)}`,
        schedule: `Scheduled for ${fmtDate(post.scheduled_at)}`,
        now: "Posted to X",
      };
      toast(msgs[action]);
      if (action === "draft") draft.id = post.id;
      else draft = { id: null, parts: [""] };
      refreshQueueBadge();
      compose(new URLSearchParams());
    });
  };
  $("#save").onclick = submit("draft");
  $("#queue-btn").onclick = submit("queue");
  $("#now").onclick = (e) => {
    if (confirmInline(e.currentTarget, "Post now?")) submit("now")(e);
  };
  $("#schedule").onclick = (e) => {
    const v = $("#when").value;
    if (!v) return toast("Pick a date and time first", true);
    submit("schedule", { scheduled_at: fromLocalInput(v).toISOString() })(e);
  };
  view.onkeydown = (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && e.target.closest("#editor")) { e.preventDefault(); $("#queue-btn").click(); }
  };

  setupAI();
}

/** Two-click confirmation without browser dialogs. */
function confirmInline(btn, label) {
  if (btn.dataset.armed) { delete btn.dataset.armed; return true; }
  const original = btn.innerHTML;
  btn.dataset.armed = "1";
  btn.textContent = label;
  setTimeout(() => { if (btn.dataset.armed) { delete btn.dataset.armed; btn.innerHTML = original; } }, 3000);
  return false;
}

function drawEditor(focusLast = false) {
  const ed = $("#editor");
  render(ed, html`${draft.parts.map((p, i) => html`
    <div class="part">
      <textarea data-i="${i}" placeholder="${i === 0 ? "What do you want to say?" : "Continue the thread…"}" aria-label="Post ${i + 1}">${p}</textarea>
      <div class="meta">
        <span class="count" data-c="${i}"></span>
        ${draft.parts.length > 1 ? html`<button data-up="${i}" title="Move up" aria-label="Move post ${i + 1} up">↑</button><button data-del="${i}" title="Remove" aria-label="Remove post ${i + 1}">✕</button>` : ""}
      </div>
    </div>`)}`);
  $$("textarea", ed).forEach((t) => {
    t.oninput = () => { draft.parts[t.dataset.i] = t.value; autosize(t); updateCounts(); drawPreview(); };
    autosize(t);
  });
  $$("[data-del]", ed).forEach((b) => (b.onclick = () => { draft.parts.splice(b.dataset.del, 1); drawEditor(); }));
  $$("[data-up]", ed).forEach((b) => (b.onclick = () => {
    const i = Number(b.dataset.up);
    if (i > 0) { [draft.parts[i - 1], draft.parts[i]] = [draft.parts[i], draft.parts[i - 1]]; drawEditor(); }
  }));
  updateCounts();
  drawPreview();
  if (focusLast) $$("textarea", ed).at(-1).focus();
}

function autosize(t) { t.style.height = "auto"; t.style.height = Math.max(96, t.scrollHeight + 2) + "px"; }

function updateCounts() {
  draft.parts.forEach((p, i) => {
    const el = $(`[data-c="${i}"]`);
    if (!el) return;
    const n = weightedLength(p);
    el.innerHTML = `${ring(n)} <span class="${n > MAX_WEIGHTED ? "over" : ""}">${MAX_WEIGHTED - n}</span>`;
  });
}

function drawPreview() {
  const u = state.x.user;
  const parts = draft.parts.filter((p) => p.trim());
  render($("#preview"), parts.length
    ? html`${parts.map((p) => html`<div class="tweet">${avatar()}<div><div class="who"><b>${u?.name || "Your name"}</b><span>@${u?.username || "handle"}</span></div><div class="body">${p}</div></div></div>`)}`
    : html`<div class="empty">Your post will appear here.</div>`);
}

function setupAI() {
  const forms = {
    rewrite: html`<label for="ai-in">Instruction (optional)</label><input id="ai-in" placeholder="e.g. punchier, more casual, add a question at the end"><div class="row" style="margin-top:8px"><button class="primary" id="ai-go">Rewrite post 1</button></div>`,
    hooks: html`<p class="sub" style="margin:0 0 8px">Suggests new opening lines for your first post.</p><button class="primary" id="ai-go">Suggest hooks</button>`,
    thread: html`<label for="ai-in">Topic or rough notes</label><textarea id="ai-in" placeholder="Paste notes, an outline or an idea"></textarea><div class="row" style="margin-top:8px"><label style="margin:0">Posts</label><input id="ai-len" type="number" min="2" max="25" value="6" style="width:70px"><button class="primary" id="ai-go">Write thread</button></div>`,
    ideas: html`<label for="ai-in">What do you write about?</label><input id="ai-in" placeholder="e.g. indie SaaS, product design, running"><div class="row" style="margin-top:8px"><button class="primary" id="ai-go">Get ideas</button></div>`,
  };
  let tab = "rewrite";
  const show = () => {
    $$("#ai .tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
    render($("#ai-form"), forms[tab]);
    render($("#suggestions"), html``);
    $("#ai-go").onclick = (e) => busy(e.currentTarget, run);
  };
  $$("#ai .tabs button").forEach((b) => (b.onclick = () => { tab = b.dataset.tab; show(); }));

  async function run() {
    const input = $("#ai-in")?.value || "";
    const first = draft.parts[0]?.trim();
    let results;
    if (tab === "rewrite" || tab === "hooks") {
      if (!first) throw new Error("Write something in the first post first.");
      ({ results } = await api("POST", `/api/ai/${tab}`, { text: first, instruction: input }));
    } else if (tab === "thread") {
      if (!input.trim()) throw new Error("Add a topic or notes.");
      ({ results } = await api("POST", "/api/ai/thread", { text: input, length: $("#ai-len").value }));
    } else {
      if (!input.trim()) throw new Error("Tell it what you write about.");
      ({ results } = await api("POST", "/api/ai/ideas", { text: input }));
    }
    drawSuggestions(results);
  }

  function drawSuggestions(results) {
    const box = $("#suggestions");
    if (tab === "thread") {
      render(box, html`<div class="suggestion">${results.map((r, i) => html`<div style="margin-bottom:8px"><b>${i + 1}.</b> ${r}</div>`)}<div class="row"><button class="small primary" id="use-thread">Use this thread</button></div></div>`);
      $("#use-thread").onclick = () => { draft.parts = results; drawEditor(); toast("Thread loaded into the editor"); };
      return;
    }
    render(box, html`${results.map((r, i) => html`<div class="suggestion">${r}<div class="row">
      ${tab === "ideas"
        ? html`<button class="small" data-draft="${i}">Draft this</button>`
        : tab === "hooks"
          ? html`<button class="small" data-hook="${i}">Use as first line</button>`
          : html`<button class="small" data-use="${i}">Use</button>`}
      <span class="spacer"></span><span class="count">${weightedLength(r)}</span></div></div>`)}`);
    $$("[data-use]", box).forEach((b) => (b.onclick = () => { draft.parts[0] = results[b.dataset.use]; drawEditor(); }));
    $$("[data-hook]", box).forEach((b) => (b.onclick = () => {
      const rest = draft.parts[0].split("\n").slice(1).join("\n");
      draft.parts[0] = results[b.dataset.hook] + (rest ? "\n" + rest : "");
      drawEditor();
    }));
    $$("[data-draft]", box).forEach((b) => (b.onclick = () => { tab = "thread"; show(); $("#ai-in").value = results[b.dataset.draft]; }));
  }
  show();
}

// ---------- queue ----------
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

async function queue() {
  const [all, slots] = await Promise.all([api("GET", "/api/posts"), api("GET", "/api/slots")]);
  const scheduled = all.filter((p) => p.status === "scheduled" || p.status === "publishing").sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at));
  const failed = all.filter((p) => p.status === "failed");
  const drafts = all.filter((p) => p.status === "draft");
  const posted = all.filter((p) => p.status === "posted").slice(0, 20);

  const item = (p) => html`
    <div class="card item">
      <div class="when">${p.status === "posted" ? html`<b>${fmtDate(p.posted_at)}</b>posted` : p.scheduled_at ? html`<b>${fmtDate(p.scheduled_at)}</b>` : html`<b>Draft</b>${fmtDate(p.created_at, { hour: undefined, minute: undefined })}`}
        <div><span class="status ${p.status}">${p.status}</span></div></div>
      <div class="text">${p.parts[0]}${p.parts.length > 1 ? html`<div class="more">+ ${p.parts.length - 1} more in thread</div>` : ""}
        ${p.error ? html`<div class="error">${p.error}</div>` : ""}</div>
      <div class="row">
        ${p.status === "posted"
          ? p.x_ids[0] && state.x.user ? html`<a class="btn small" href="https://x.com/${state.x.user.username}/status/${p.x_ids[0]}" target="_blank" rel="noopener">View</a>` : ""
          : html`
            ${p.status !== "publishing" && !p.x_ids.length ? html`<a class="btn small" href="#compose?id=${p.id}">Edit</a>` : ""}
            ${p.status === "draft" ? html`<button class="small" data-act="queue" data-id="${p.id}">Queue</button>` : ""}
            ${p.status === "scheduled" ? html`<button class="small" data-act="unschedule" data-id="${p.id}">Unschedule</button>` : ""}
            ${p.status === "failed" ? html`<button class="small" data-act="publish" data-id="${p.id}">Retry now</button>` : ""}
            ${p.status !== "publishing" ? html`<button class="small danger" data-act="delete" data-id="${p.id}">Delete</button>` : ""}`}
      </div>
    </div>`;

  render(view, html`
    <h1>Queue</h1>
    <p class="sub">Posts go out at your next free slot. Times are in ${tz()}.</p>
    <div class="card stack" style="margin-bottom:24px">
      <h2>Posting slots</h2>
      <div class="slots">${DAYS.map((d, i) => html`<div class="col"><div class="day">${d}</div>${slots.filter((s) => s.day === i).map((s) => html`<div class="chip">${s.time}<button data-slot="${s.id}" aria-label="Remove ${d} ${s.time}">✕</button></div>`)}</div>`)}</div>
      <form class="row" id="slot-form">
        <div class="days">${DAYS.map((d, i) => html`<label><input type="checkbox" value="${i}" ${i > 0 && i < 6 ? "checked" : ""}>${d}</label>`)}</div>
        <input type="time" id="slot-time" value="09:00" style="width:auto" required>
        <button class="primary">Add slot</button>
        ${slots.length ? "" : html`<button type="button" id="preset">Use a starter schedule</button>`}
      </form>
    </div>
    ${failed.length ? html`<h2>Needs attention</h2><div class="list" style="margin-bottom:24px">${failed.map(item)}</div>` : ""}
    <h2>Scheduled (${scheduled.length})</h2>
    <div class="list" style="margin-bottom:24px">${scheduled.length ? scheduled.map(item) : html`<div class="empty">Nothing scheduled. <a href="#compose">Write something</a>.</div>`}</div>
    <h2>Drafts (${drafts.length})</h2>
    <div class="list" style="margin-bottom:24px">${drafts.length ? drafts.map(item) : html`<div class="empty">No drafts.</div>`}</div>
    <h2>Recently posted</h2>
    <div class="list">${posted.length ? posted.map(item) : html`<div class="empty">Nothing posted yet.</div>`}</div>`);

  $("#slot-form").onsubmit = async (e) => {
    e.preventDefault();
    const days = $$(".days input:checked").map((i) => Number(i.value));
    if (!days.length) return toast("Pick at least one day", true);
    try { await api("POST", "/api/slots", { days, time: $("#slot-time").value }); queue(); } catch (err) { toast(err.message, true); }
  };
  if ($("#preset")) $("#preset").onclick = async () => {
    for (const time of ["08:30", "12:15", "17:45"]) await api("POST", "/api/slots", { days: [1, 2, 3, 4, 5], time });
    await api("POST", "/api/slots", { days: [0, 6], time: "10:00" });
    queue();
  };
  $$("[data-slot]").forEach((b) => (b.onclick = async () => { await api("DELETE", `/api/slots/${b.dataset.slot}`, {}); queue(); }));
  $$("[data-act]").forEach((b) => (b.onclick = (e) => {
    const { act, id } = b.dataset;
    if ((act === "delete" || act === "publish") && !confirmInline(b, act === "delete" ? "Confirm delete" : "Confirm post")) return;
    busy(e.currentTarget, async () => {
      if (act === "delete") await api("DELETE", `/api/posts/${id}`, {});
      else {
        const p = await api("POST", `/api/posts/${id}/${act}`, {});
        if (p.status === "failed") toast(p.error, true);
        else toast(act === "queue" ? `Queued for ${fmtDate(p.scheduled_at)}` : act === "publish" ? "Posted" : "Moved to drafts");
      }
      refreshQueueBadge();
      queue();
    });
  }));
}

// ---------- calendar ----------
let calMonth = null;
async function calendar() {
  const now = zonedParts(new Date(), tz());
  calMonth ||= { year: now.year, month: now.month };
  const { year, month } = calMonth;
  const first = new Date(Date.UTC(year, month - 1, 1, 12));
  const startOffset = first.getUTCDay();
  const from = zonedToUtc({ year, month, day: 1 - startOffset, hour: 0, minute: 0 }, tz());
  const to = zonedToUtc({ year, month, day: 1 - startOffset + 42, hour: 0, minute: 0 }, tz());
  const posts = await api("GET", `/api/calendar?from=${from.toISOString()}&to=${to.toISOString()}`);

  const byDay = new Map();
  for (const p of posts) {
    const z = zonedParts(new Date(p.posted_at || p.scheduled_at), tz());
    const key = `${z.year}-${z.month}-${z.day}`;
    byDay.set(key, [...(byDay.get(key) || []), p]);
  }
  const cells = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(Date.UTC(year, month - 1, 1 - startOffset + i, 12));
    const key = `${d.getUTCFullYear()}-${d.getUTCMonth() + 1}-${d.getUTCDate()}`;
    const isToday = d.getUTCFullYear() === now.year && d.getUTCMonth() + 1 === now.month && d.getUTCDate() === now.day;
    cells.push(html`<div class="cell ${d.getUTCMonth() + 1 !== month ? "out" : ""} ${isToday ? "today" : ""}">
      <span class="num">${d.getUTCDate()}</span>
      ${(byDay.get(key) || []).map((p) => html`<div class="ev ${p.status}" data-id="${p.id}" data-status="${p.status}" title="${p.parts[0]}">${fmtDate(p.posted_at || p.scheduled_at, { weekday: undefined, month: undefined, day: undefined })} ${p.parts[0]}</div>`)}
    </div>`);
  }
  const title = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric", timeZone: "UTC" }).format(first);
  render(view, html`
    <div class="row" style="margin-bottom:16px"><h1 style="margin:0">${title}</h1><span class="spacer"></span>
      <button id="prev" aria-label="Previous month">←</button><button id="today">Today</button><button id="next" aria-label="Next month">→</button></div>
    <div class="cal">${DAYS.map((d) => html`<div class="h">${d}</div>`)}${cells}</div>
    <p class="sub" style="margin-top:12px">Click a scheduled post to edit it. Times are in ${tz()}.</p>`);
  const shift = (n) => { const d = new Date(Date.UTC(year, month - 1 + n, 1)); calMonth = { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 }; calendar(); };
  $("#prev").onclick = () => shift(-1);
  $("#next").onclick = () => shift(1);
  $("#today").onclick = () => { calMonth = null; calendar(); };
  $$(".ev").forEach((e) => (e.onclick = () => { if (e.dataset.status !== "posted") location.hash = `#compose?id=${e.dataset.id}`; else location.hash = "#analytics"; }));
}

// ---------- library ----------
async function library(params) {
  const q = params.get("q") || "";
  const items = await api("GET", `/api/library?q=${encodeURIComponent(q)}`);
  render(view, html`
    <h1>Library</h1>
    <p class="sub">Save posts whose structure you want to learn from, then remix them into your own.</p>
    <div class="grid2" style="margin-bottom:24px">
      <form class="card stack" id="lib-form">
        <h2>Save a post</h2>
        <textarea name="text" placeholder="Paste the post text" required></textarea>
        <div class="row"><input name="author" placeholder="@author" style="flex:1"><input name="likes" type="number" min="0" placeholder="Likes" style="width:100px"></div>
        <input name="url" type="url" placeholder="Link (optional)">
        <input name="tags" placeholder="Tags, comma separated">
        <div><button class="primary">Save</button></div>
      </form>
      <div class="card stack">
        <h2>Search</h2>
        <form id="lib-search" class="row"><input name="q" value="${q}" placeholder="Text, author or tag" style="flex:1"><button>Search</button></form>
        <p class="sub" style="margin:0">${items.length} saved post${items.length === 1 ? "" : "s"}.</p>
      </div>
    </div>
    <div class="lib">${items.map((it) => html`
      <div class="card">
        <div class="text">${it.text}</div>
        <div class="by">${it.author ? "@" + it.author : ""} ${it.likes != null ? html`· ${fmtNum(it.likes)} likes` : ""} ${it.url ? html`· <a href="${it.url}" target="_blank" rel="noopener">source</a>` : ""}</div>
        ${it.tags ? html`<div class="row" style="margin-top:6px">${it.tags.split(",").map((t) => t.trim()).filter(Boolean).map((t) => html`<span class="tag">${t}</span>`)}</div>` : ""}
        <div class="row" style="margin-top:10px">
          <input placeholder="Your topic" data-topic="${it.id}" style="flex:1">
          <button class="small primary" data-remix="${it.id}">Remix</button>
          <button class="small danger" data-del="${it.id}">Delete</button>
        </div>
        <div class="suggestions" data-out="${it.id}" style="margin-top:8px"></div>
      </div>`)}</div>`);

  $("#lib-form").onsubmit = async (e) => {
    e.preventDefault();
    try { await api("POST", "/api/library", Object.fromEntries(new FormData(e.target))); toast("Saved"); library(params); } catch (err) { toast(err.message, true); }
  };
  $("#lib-search").onsubmit = (e) => { e.preventDefault(); location.hash = `#library?q=${encodeURIComponent(new FormData(e.target).get("q"))}`; };
  $$("[data-del]").forEach((b) => (b.onclick = async () => { if (!confirmInline(b, "Confirm")) return; await api("DELETE", `/api/library/${b.dataset.del}`, {}); library(params); }));
  $$("[data-remix]").forEach((b) => (b.onclick = (e) => busy(e.currentTarget, async () => {
    const id = b.dataset.remix;
    const topic = $(`[data-topic="${id}"]`).value.trim();
    if (!topic) throw new Error("Type the topic you want to write about.");
    const it = items.find((x) => String(x.id) === id);
    const { results } = await api("POST", "/api/ai/remix", { example: it.text, topic });
    const out = $(`[data-out="${id}"]`);
    render(out, html`${results.map((r) => html`<div class="suggestion">${r}<div class="row"><a class="btn small" href="#compose?text=${encodeURIComponent(r)}">Open in composer</a></div></div>`)}`);
  })));
}

// ---------- analytics ----------
async function analytics() {
  const data = await api("GET", "/api/analytics");
  const t = data.totals;
  render(view, html`
    <div class="row" style="margin-bottom:4px"><h1 style="margin:0">Analytics</h1><span class="spacer"></span>
      <button id="refresh" ${state.x.connected ? "" : "disabled"}>Refresh from X</button></div>
    <p class="sub">Numbers for posts published through Threadsmith. They refresh hourly while the server runs.</p>
    <div class="stats">
      <div class="card stat"><div class="k">Impressions</div><div class="v">${fmtNum(t.impressions)}</div></div>
      <div class="card stat"><div class="k">Likes</div><div class="v">${fmtNum(t.likes)}</div></div>
      <div class="card stat"><div class="k">Reposts + quotes</div><div class="v">${fmtNum(t.reposts + t.quotes)}</div></div>
      <div class="card stat"><div class="k">Engagement rate</div><div class="v">${(t.engagementRate * 100).toFixed(1)}%</div></div>
    </div>
    <div class="card chart" style="margin-bottom:20px"><h2>Impressions per post</h2><div id="chart"></div></div>
    <div class="card"><h2>Posts</h2><div id="table"></div></div>`);

  $("#refresh").onclick = (e) => busy(e.currentTarget, async () => { const r = await api("POST", "/api/analytics/refresh", {}); toast(`Updated ${r.updated} posts`); analytics(); });
  drawChart(data.posts);
  drawTable(data.posts, data.postedCount);
}

function drawChart(posts) {
  const box = $("#chart");
  if (posts.length < 2) {
    render(box, html`<div class="empty">The chart appears once two posts have numbers.</div>`);
    return;
  }
  const W = 800, H = 220, P = { l: 48, r: 12, t: 10, b: 26 };
  const max = Math.max(...posts.map((p) => p.impressions), 1);
  const x = (i) => P.l + (i / (posts.length - 1)) * (W - P.l - P.r);
  const y = (v) => H - P.b - (v / max) * (H - P.t - P.b);
  const pts = posts.map((p, i) => `${x(i).toFixed(1)},${y(p.impressions).toFixed(1)}`);
  const ticks = [0, 0.5, 1].map((f) => Math.round(max * f));
  const labelEvery = Math.ceil(posts.length / 6);
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Impressions per post over time">
    ${ticks.map((v) => `<line class="axis" x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}"/><text class="lbl" x="${P.l - 6}" y="${y(v) + 4}" text-anchor="end">${esc(fmtNum(v))}</text>`).join("")}
    <path class="area" d="M${pts[0].split(",")[0]},${y(0)} L${pts.join(" L")} L${x(posts.length - 1)},${y(0)} Z"/>
    <polyline class="line" points="${pts.join(" ")}"/>
    ${posts.map((p, i) => `<circle class="dot" cx="${x(i)}" cy="${y(p.impressions)}" r="3"><title>${esc(fmtDate(p.posted_at))}: ${esc(fmtNum(p.impressions))} impressions\n${esc(p.parts[0].slice(0, 80))}</title></circle>`).join("")}
    ${posts.map((p, i) => (i % labelEvery === 0 ? `<text class="lbl" x="${x(i)}" y="${H - 6}" text-anchor="middle">${esc(fmtDate(p.posted_at, { weekday: undefined, hour: undefined, minute: undefined }))}</text>` : "")).join("")}
  </svg>`;
}

let sortKey = "impressions";
function drawTable(posts, postedCount) {
  const box = $("#table");
  if (!posts.length) {
    render(box, html`<div class="empty">${postedCount ? "Click “Refresh from X” to fetch numbers." : "Publish something and its numbers will show up here."}</div>`);
    return;
  }
  const cols = [["impressions", "Impr."], ["likes", "Likes"], ["reposts", "Reposts"], ["replies", "Replies"], ["bookmarks", "Saves"]];
  const rows = [...posts].sort((a, b) => (sortKey === "posted_at" ? b.posted_at.localeCompare(a.posted_at) : b[sortKey] - a[sortKey]));
  render(box, html`<table><thead><tr><th data-k="posted_at">Posted</th><th>Post</th>${cols.map(([k, l]) => html`<th class="num" data-k="${k}">${l}${sortKey === k ? " ↓" : ""}</th>`)}</tr></thead>
    <tbody>${rows.map((r) => html`<tr><td style="white-space:nowrap">${fmtDate(r.posted_at, { weekday: undefined })}</td><td>${r.parts[0].slice(0, 140)}${r.parts[0].length > 140 ? "…" : ""}</td>${cols.map(([k]) => html`<td class="num">${fmtNum(r[k])}</td>`)}</tr>`)}</tbody></table>`);
  $$("th[data-k]", box).forEach((th) => (th.onclick = () => { sortKey = th.dataset.k; drawTable(posts, postedCount); }));
}

// ---------- settings ----------
async function settings(params) {
  if (params.get("x") === "connected") toast("X account connected");
  if (params.get("x") === "denied") toast("X connection was cancelled", true);
  if (params.get("x") === "error") toast(params.get("message") || "Could not connect X", true);
  if (params.get("x")) { history.replaceState(null, "", "#settings"); await loadState(); }

  const zones = Intl.supportedValuesOf ? Intl.supportedValuesOf("timeZone") : [tz()];
  const u = state.x.user;
  render(view, html`
    <h1>Settings</h1>
    <p class="sub">Everything is stored in a local database on the machine running Threadsmith.</p>
    <div class="stack" style="max-width:640px">
      <div class="card stack">
        <h2>X account</h2>
        ${!state.x.configured
          ? html`<p>Add <code>X_CLIENT_ID</code> (and <code>X_CLIENT_SECRET</code> for confidential apps) to <code>.env</code>, then restart. See the README for how to create an X app.</p>`
          : state.x.connected
            ? html`<div class="row">${avatar()}<div><b>${u?.name}</b><br><span class="sub">@${u?.username}</span></div><span class="spacer"></span><button id="disconnect" class="danger">Disconnect</button></div>`
            : html`<div><a class="btn primary" href="/auth/x/start">Connect X account</a></div>`}
      </div>
      <form class="card stack" id="prefs">
        <h2>Preferences</h2>
        <div><label for="tz">Time zone for slots and the calendar</label>
          <select id="tz" name="timezone">${zones.map((z) => html`<option ${z === tz() ? "selected" : ""}>${z}</option>`)}</select></div>
        <div><label for="voice">Your voice (used by every AI action)</label>
          <textarea id="voice" name="voice" placeholder="Who you are, who you write for, words you like or avoid. Paste two or three of your own posts as samples.">${state.settings.voice}</textarea></div>
        <div><button class="primary">Save preferences</button></div>
      </form>
      <div class="card"><h2>AI</h2><p class="sub" style="margin:0">Model: <code>${state.ai.model}</code>. Change it with <code>AI_MODEL</code> in <code>.env</code>.</p></div>
    </div>`);

  if ($("#disconnect")) $("#disconnect").onclick = async (e) => {
    if (!confirmInline(e.currentTarget, "Confirm disconnect")) return;
    await api("POST", "/api/x/disconnect", {});
    await loadState();
    settings(new URLSearchParams());
  };
  $("#prefs").onsubmit = async (e) => {
    e.preventDefault();
    try {
      state.settings = await api("PUT", "/api/settings", { timezone: $("#tz").value, voice: $("#voice").value });
      toast("Preferences saved");
    } catch (err) { toast(err.message, true); }
  };
}

// ---------- boot ----------
window.addEventListener("hashchange", route);
loadState().then(route).catch((e) => render(view, html`<div class="card error">Could not reach the server: ${e.message}</div>`));
