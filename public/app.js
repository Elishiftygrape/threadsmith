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
    ? html`<a href="#settings" title="@${u.username}${state.x.needsReconnect ? " (sign in again to allow media)" : ""}" aria-label="Account @${u.username}">
        ${u.profile_image_url ? html`<img src="${u.profile_image_url}" alt="">` : html`<span class="initial">${(u.name || u.username || "?")[0]}</span>`}
        ${state.x.needsReconnect ? html`<span class="reconnect"></span>` : ""}</a>`
    : html`<a class="btn xbtn icon" href="${state.x.configured ? "/auth/x/start" : "#settings"}" title="Sign in with X" aria-label="Sign in with X">${raw(X_LOGO)}</a>`);
  refreshQueueBadge();
}

const X_LOGO = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M17.8 3h3.1l-6.8 7.7L22 21h-6.2l-4.9-6.3L5.3 21H2.2l7.3-8.3L2 3h6.4l4.4 5.8L17.8 3Zm-1.1 16.2h1.7L7.4 4.7H5.6l11.1 14.5Z"/></svg>';

/** Goes straight to X's sign-in page, or to the one-time setup if the app key isn't saved yet. */
function signInButton(extraClass = "") {
  return html`<a class="btn xbtn ${extraClass}" href="${state.x.configured ? "/auth/x/start" : "#settings"}">${raw(X_LOGO)} Sign in with X</a>`;
}

function signInBanner() {
  if (state.x.connected && !state.x.needsReconnect) return "";
  return html`<div class="card banner row">
    <div><b>${state.x.needsReconnect ? "Sign in again to post media" : "Sign in with X to post"}</b><br>
      <span class="sub">${state.x.configured ? "You'll approve Threadsmith on X's own page, then come straight back." : "There's a one-time setup first. It takes about 10 minutes."}</span></div>
    <span class="spacer"></span>${signInButton()}
  </div>`;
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
  $$(".rail a[data-view]").forEach((a) => a.classList.toggle("active", a.dataset.view === (views[name] ? name : "compose")));
  try {
    await fn(params);
  } catch (e) {
    render(view, html`<div class="card error">${e.message}</div>`);
  }
  view.focus({ preventScroll: true });
}

// ---------- getting started ----------
function onboarding({ slots, posts }) {
  if (localStorage.getItem("ts-onboard-hidden")) return "";
  const steps = [
    { done: state.x.connected, text: "Sign in with X", href: state.x.configured ? "/auth/x/start" : "#settings" },
    { done: slots > 0, text: "Pick your posting times", href: "#queue" },
    { done: Boolean(state.settings.voice), text: "Describe your voice for the AI", href: "#settings" },
    { done: posts > 0, text: "Schedule or post your first post", href: "#compose" },
  ];
  const n = steps.filter((s) => s.done).length;
  if (n === steps.length) return "";
  return html`<div class="card onboard">
    <div class="head"><b>Get set up</b><span class="sub">${n} of ${steps.length} done</span><span class="spacer"></span>
      <button class="icon-btn" id="hide-onboard" title="Hide" aria-label="Hide setup checklist">✕</button></div>
    <div class="bar"><span style="width:${Math.round((n / steps.length) * 100)}%"></span></div>
    <ul>${steps.map((s) => html`<li class="${s.done ? "done" : ""}"><span class="check"></span>${s.done ? html`<span>${s.text}</span>` : html`<a href="${s.href}">${s.text}</a>`}</li>`)}</ul>
  </div>`;
}
document.addEventListener("click", (e) => {
  if (e.target.closest("#hide-onboard")) { localStorage.setItem("ts-onboard-hidden", "1"); e.target.closest(".onboard").remove(); }
});

// ---------- compose ----------
const emptyDraft = () => ({ id: null, parts: [""], media: [[]] });
let draft = emptyDraft();

async function compose(params) {
  if (params.get("id")) {
    const posts = await api("GET", "/api/posts");
    const p = posts.find((x) => String(x.id) === params.get("id"));
    if (p) draft = { id: p.id, parts: [...p.parts], media: p.media.map((m) => [...m]), status: p.status, scheduled_at: p.scheduled_at };
    history.replaceState(null, "", "#compose");
  }
  if (params.get("text")) {
    draft = { ...emptyDraft(), parts: [params.get("text")] };
    history.replaceState(null, "", "#compose");
  }

  const [slotList, allPosts] = await Promise.all([api("GET", "/api/slots"), api("GET", "/api/posts")]);

  render(view, html`
    ${onboarding({ slots: slotList.length, posts: allPosts.filter((p) => p.status !== "draft").length })}
    <h1>${draft.id ? html`Edit your <em>post</em>` : html`What's on your <em>mind?</em>`}</h1>
    <p class="sub">Write a post or a thread, add photos or a video, then post it now or schedule it.</p>
    ${signInBanner()}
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
        <div class="card stack">
          <div class="row">
            <button id="now" class="postnow">${raw(X_LOGO)} Post now</button>
            <span class="spacer"></span>
            <button id="save">Save draft</button>
            <button id="queue-btn" class="primary">Add to queue</button>
          </div>
          <div class="row">
            <label for="when" style="margin:0">Or pick a time:</label>
            <input type="datetime-local" id="when" style="width:auto" value="${draft.scheduled_at ? toLocalInput(new Date(draft.scheduled_at)) : ""}">
            <button id="schedule">Schedule</button>
          </div>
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
  $("#add-part").onclick = () => { draft.parts.push(""); draft.media.push([]); drawEditor(true); };
  $("#numbered").onchange = (e) => api("PUT", "/api/settings", { numbered: e.target.checked }).then((s) => (state.settings = s));
  $("#split").onclick = async () => {
    const { parts } = await api("POST", "/api/tools/split", { text: draft.parts.join("\n\n"), numbered: $("#numbered").checked });
    if (!parts.length) return;
    // Keep attachments in order: part i keeps its media if it still exists, extras go on the last part.
    const media = parts.map((_, i) => [...(draft.media[i] || [])]);
    draft.media.slice(parts.length).forEach((m) => media[parts.length - 1].push(...m));
    draft.parts = parts;
    draft.media = media;
    drawEditor();
    toast(`Split into ${parts.length} post${parts.length > 1 ? "s" : ""}`);
  };
  if ($("#new")) $("#new").onclick = () => { draft = emptyDraft(); compose(new URLSearchParams()); };

  const submit = (action, extra = {}) => async (e) => {
    const btn = e?.currentTarget || $("#queue-btn");
    await busy(btn, async () => {
      // Drop parts that have neither text nor media.
      const keep = draft.parts.map((p, i) => p.trim() || draft.media[i]?.length);
      const parts = draft.parts.filter((_, i) => keep[i]).map((p) => p.trim());
      const media = draft.media.filter((_, i) => keep[i]).map((list) => list.map((m) => m.id));
      if (!parts.length) throw new Error("Write something or add a photo first.");
      let post;
      if (draft.id) {
        post = await api("PATCH", `/api/posts/${draft.id}`, { parts, media });
        if (action === "queue") post = await api("POST", `/api/posts/${draft.id}/queue`, {});
        if (action === "schedule") post = await api("PATCH", `/api/posts/${draft.id}`, extra);
        if (action === "now") post = await api("POST", `/api/posts/${draft.id}/publish`, {});
      } else {
        post = await api("POST", "/api/posts", { parts, media, action, ...extra });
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
      else draft = emptyDraft();
      refreshQueueBadge();
      compose(new URLSearchParams());
    });
  };
  $("#save").onclick = submit("draft");
  $("#queue-btn").onclick = submit("queue");
  $("#now").onclick = (e) => {
    if (!state.x.connected) {
      toast("Sign in with X first. Your draft is kept.", true);
      $(".banner")?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    if (confirmInline(e.currentTarget, "Click again to post")) submit("now")(e);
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

const mediaUrl = (m) => `/media/${m.id}`;
const isVideo = (m) => m.mime.startsWith("video/");

function mediaThumb(m, { removable = false, i = 0, j = 0 } = {}) {
  return html`<div class="thumb">
    ${isVideo(m) ? html`<video src="${mediaUrl(m)}" muted preload="metadata"></video><span class="kind">Video</span>` : html`<img src="${mediaUrl(m)}" alt="">`}
    ${m.mime === "image/gif" ? html`<span class="kind">GIF</span>` : ""}
    ${removable ? html`<button type="button" data-rm="${i}:${j}" aria-label="Remove attachment">✕</button>` : ""}
  </div>`;
}

/** Media rule X enforces: up to 4 images, or exactly 1 GIF, or exactly 1 video. */
function mediaProblem(list, adding) {
  const all = [...list, ...adding];
  const single = all.filter((m) => isVideo(m) || m.mime === "image/gif").length;
  if (single && all.length > 1) return "A video or GIF has to be the only attachment on its post.";
  if (all.length > 4) return "X allows up to 4 photos per post.";
  return null;
}

const LIMITS = { "image/gif": 15, "video/mp4": 512, "video/quicktime": 512 };
async function uploadFiles(i, files) {
  const fake = files.map((f) => ({ mime: f.type || "application/octet-stream" }));
  const problem = mediaProblem(draft.media[i], fake);
  if (problem) return toast(problem, true);
  for (const f of files) {
    const maxMb = LIMITS[f.type] || 5;
    if (f.size > maxMb * 1024 * 1024) return toast(`${f.name} is too big. The limit is ${maxMb} MB.`, true);
  }
  const holder = $(`[data-media="${i}"]`);
  holder.insertAdjacentHTML("beforeend", '<div class="thumb loading"><span class="spinner"></span></div>');
  try {
    for (const f of files) {
      const res = await fetch("/api/media", { method: "POST", headers: { "Content-Type": f.type, "X-Threadsmith": "1" }, body: f });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Upload failed (${res.status})`);
      draft.media[i].push({ id: data.id, mime: data.mime, size: data.size });
    }
  } catch (e) {
    toast(e.message, true);
  }
  drawEditor();
}

function drawEditor(focusLast = false) {
  const ed = $("#editor");
  while (draft.media.length < draft.parts.length) draft.media.push([]);
  render(ed, html`${draft.parts.map((p, i) => html`
    <div class="part">
      <div class="ta-wrap">
        <textarea data-i="${i}" placeholder="${i === 0 ? "What do you want to say?" : "Continue the thread…"}" aria-label="Post ${i + 1}">${p}</textarea>
        <div class="meta">
          <span class="count" data-c="${i}"></span>
          ${draft.parts.length > 1 ? html`<button data-up="${i}" title="Move up" aria-label="Move post ${i + 1} up">↑</button><button data-del="${i}" title="Remove" aria-label="Remove post ${i + 1}">✕</button>` : ""}
        </div>
      </div>
      <div class="media-row" data-media="${i}">${draft.media[i].map((m, j) => mediaThumb(m, { removable: true, i, j }))}</div>
      <div class="drop-hint">
        <label class="btn small attach">📎 Add photo or video<input type="file" data-file="${i}" accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime" multiple hidden></label>
        <span class="sub">or drag files here</span>
      </div>
    </div>`)}`);
  $$("textarea", ed).forEach((t) => {
    t.oninput = () => { draft.parts[t.dataset.i] = t.value; autosize(t); updateCounts(); drawPreview(); };
    autosize(t);
  });
  $$("[data-file]", ed).forEach((input) => (input.onchange = () => {
    const files = [...input.files];
    input.value = "";
    if (files.length) uploadFiles(Number(input.dataset.file), files);
  }));
  $$(".part", ed).forEach((part, i) => {
    part.ondragover = (e) => { e.preventDefault(); part.classList.add("dragging"); };
    part.ondragleave = () => part.classList.remove("dragging");
    part.ondrop = (e) => {
      e.preventDefault();
      part.classList.remove("dragging");
      const files = [...e.dataTransfer.files];
      if (files.length) uploadFiles(i, files);
    };
  });
  $$("[data-rm]", ed).forEach((b) => (b.onclick = () => {
    const [i, j] = b.dataset.rm.split(":").map(Number);
    draft.media[i].splice(j, 1);
    drawEditor();
  }));
  $$("[data-del]", ed).forEach((b) => (b.onclick = () => {
    draft.parts.splice(b.dataset.del, 1);
    draft.media.splice(b.dataset.del, 1);
    drawEditor();
  }));
  $$("[data-up]", ed).forEach((b) => (b.onclick = () => {
    const i = Number(b.dataset.up);
    if (i > 0) {
      [draft.parts[i - 1], draft.parts[i]] = [draft.parts[i], draft.parts[i - 1]];
      [draft.media[i - 1], draft.media[i]] = [draft.media[i], draft.media[i - 1]];
      drawEditor();
    }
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
  const items = draft.parts.map((p, i) => ({ text: p.trim(), media: draft.media[i] || [] })).filter((x) => x.text || x.media.length);
  render($("#preview"), items.length
    ? html`${items.map((x) => html`<div class="tweet">${avatar()}<div><div class="who"><b>${u?.name || "Your name"}</b><span>@${u?.username || "handle"}</span></div>
        ${x.text ? html`<div class="body">${x.text}</div>` : ""}
        ${x.media.length ? html`<div class="preview-media n${x.media.length}">${x.media.map((m) => isVideo(m) ? html`<video src="${mediaUrl(m)}" controls muted preload="metadata"></video>` : html`<img src="${mediaUrl(m)}" alt="">`)}</div>` : ""}
      </div></div>`)}`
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
const ICONS = {
  send: '<svg viewBox="0 0 24 24"><path d="M4 12 20 4l-6 16-3-7-7-1Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16v4Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  queue: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  open: '<svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  clock: '<svg viewBox="0 0 24 24" width="16" height="16"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 7.5V12l3 2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
};
let queueTab = "scheduled";

/** "Today", "Tomorrow" or a weekday, plus the date, in the user's zone. */
function dayLabel(iso) {
  const key = (d) => { const p = zonedParts(d, tz()); return `${p.year}-${p.month}-${p.day}`; };
  const d = new Date(iso);
  const now = new Date();
  const date = new Intl.DateTimeFormat(undefined, { timeZone: tz(), month: "long", day: "numeric" }).format(d);
  if (key(d) === key(now)) return ["Today", date];
  if (key(d) === key(new Date(now.getTime() + 86_400_000))) return ["Tomorrow", date];
  if (key(d) === key(new Date(now.getTime() - 86_400_000))) return ["Yesterday", date];
  return [new Intl.DateTimeFormat(undefined, { timeZone: tz(), weekday: "long" }).format(d), date];
}
const timeOnly = (iso) => new Intl.DateTimeFormat(undefined, { timeZone: tz(), hour: "numeric", minute: "2-digit" }).format(new Date(iso));

async function queue() {
  const [all, slots] = await Promise.all([api("GET", "/api/posts"), api("GET", "/api/slots")]);
  const groups = {
    scheduled: all.filter((p) => p.status === "scheduled" || p.status === "publishing").sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at)),
    drafts: all.filter((p) => p.status === "draft"),
    posted: all.filter((p) => p.status === "posted").sort((a, b) => b.posted_at.localeCompare(a.posted_at)).slice(0, 50),
    failed: all.filter((p) => p.status === "failed"),
  };
  if (queueTab === "failed" && !groups.failed.length) queueTab = "scheduled";
  const list = groups[queueTab];

  const row = (p) => {
    const when = p.status === "posted" ? p.posted_at : p.scheduled_at;
    const files = p.media.flat();
    return html`<div class="qrow ${p.status}">
      <span class="time-pill">${when ? timeOnly(when) : "Draft"}</span>
      <span class="kinds">${p.parts.length > 1 ? html`<span title="Thread">🧵 ${p.parts.length}</span>` : ""}${files.length ? mediaThumb(files[0]) : ""}</span>
      <div class="snippet" title="${p.parts.join("\n\n")}">${p.parts[0] || (files.length ? "(photo or video only)" : "")}
        ${p.error ? html`<span class="err">${p.error}</span>` : ""}</div>
      <div class="actions">${rowActions(p)}</div>
    </div>`;
  };

  const grouped = [];
  if (queueTab === "drafts") {
    grouped.push(list.map(row));
  } else {
    let lastLabel = null;
    for (const p of list) {
      const when = p.status === "posted" ? p.posted_at : p.scheduled_at;
      const [label, date] = when ? dayLabel(when) : ["No time", ""];
      if (label + date !== lastLabel) {
        grouped.push(html`<div class="day-head">${label}<span>${date}</span></div>`);
        lastLabel = label + date;
      }
      grouped.push(row(p));
    }
  }

  const next = groups.scheduled[0];
  const last = groups.scheduled.at(-1);
  const summary = groups.failed.length
    ? html`<div class="summary warn"><span class="dot"></span>${groups.failed.length} post${groups.failed.length > 1 ? "s" : ""} couldn't be published. <a href="#queue" id="see-failed">Review</a></div>`
    : groups.scheduled.length
      ? html`<div class="summary"><span class="dot"></span><span>${groups.scheduled.length} post${groups.scheduled.length > 1 ? "s" : ""} scheduled. Next one goes out <b>${fmtDate(next.scheduled_at)}</b>${groups.scheduled.length > 1 ? html`, last one <b>${fmtDate(last.scheduled_at)}</b>` : ""}.</span></div>`
      : html`<div class="summary warn"><span class="dot"></span>Your queue is empty. <a href="#compose">Write something</a> and click "Add to queue".</div>`;

  const emptyText = {
    scheduled: "Nothing scheduled yet.",
    drafts: "No drafts. Click \"Save draft\" in the composer to keep one for later.",
    posted: "Nothing posted yet.",
    failed: "",
  }[queueTab];

  render(view, html`
    <div class="row" style="margin-bottom:4px"><h1 style="margin:0">Your <em>queue</em></h1><span class="spacer"></span>
      <a class="btn primary" href="#compose">${raw(ICONS.edit)} New post</a></div>
    <p class="sub">Posts go out at your posting times. Times are in ${tz()}.</p>
    ${signInBanner()}
    ${summary}
    <details class="card slots-panel" ${slots.length ? "" : "open"}>
      <summary class="row"><span style="display:inline-flex">${raw(ICONS.clock)}</span><b>Posting times</b>
        <span class="sub">${slots.length ? `${slots.length} per week` : "none yet: add some so \"Add to queue\" knows when to post"}</span>
        <span class="spacer"></span><span class="btn small">Edit</span></summary>
      <div class="slots">${DAYS.map((d, i) => html`<div class="col"><div class="day">${d}</div>${slots.filter((s) => s.day === i).map((s) => html`<div class="chip">${s.time}<button data-slot="${s.id}" aria-label="Remove ${d} ${s.time}">✕</button></div>`)}</div>`)}</div>
      <form class="row" id="slot-form" style="margin-top:14px">
        <div class="days">${DAYS.map((d, i) => html`<label><input type="checkbox" value="${i}" ${i > 0 && i < 6 ? "checked" : ""}>${d}</label>`)}</div>
        <input type="time" id="slot-time" value="09:00" style="width:auto" required>
        <button class="primary">Add time</button>
        ${slots.length ? "" : html`<button type="button" id="preset">Use a starter schedule</button>`}
      </form>
    </details>
    <div class="tabs" role="tablist">
      ${[["scheduled", "Scheduled"], ["drafts", "Drafts"], ["posted", "Posted"], ...(groups.failed.length ? [["failed", "Needs attention"]] : [])].map(
        ([k, l]) => html`<button role="tab" aria-selected="${queueTab === k}" class="${queueTab === k ? "active" : ""}" data-tab="${k}">${l} <span class="n">${groups[k].length}</span></button>`
      )}
    </div>
    <div>${list.length ? grouped : html`<div class="qrow empty-slot"><span></span><span></span><span>${emptyText}</span><span></span></div>`}</div>`);

  $$(".tabs [data-tab]").forEach((b) => (b.onclick = () => { queueTab = b.dataset.tab; queue(); }));
  if ($("#see-failed")) $("#see-failed").onclick = (e) => { e.preventDefault(); queueTab = "failed"; queue(); };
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
    if (act === "publish" && !state.x.connected) return toast("Sign in with X first.", true);
    if ((act === "delete" || act === "publish") && !b.dataset.armed) {
      // Two-click confirm on icon buttons: first click arms it and shows a hint.
      b.dataset.armed = "1";
      b.classList.add("armed");
      toast(act === "delete" ? "Click the bin again to delete" : "Click again to post now");
      setTimeout(() => { delete b.dataset.armed; b.classList.remove("armed"); }, 3000);
      return;
    }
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

function rowActions(p) {
  const btn = (act, icon, label, extra = "") => html`<button class="icon-btn ${extra}" data-act="${act}" data-id="${p.id}" title="${label}" aria-label="${label}">${raw(icon)}</button>`;
  if (p.status === "posted") {
    return p.x_ids[0] && state.x.user
      ? html`<a class="icon-btn btn" href="https://x.com/${state.x.user.username}/status/${p.x_ids[0]}" target="_blank" rel="noopener" title="View on X" aria-label="View on X">${raw(ICONS.open)}</a>`
      : "";
  }
  if (p.status === "publishing") return html`<span class="sub" style="font-size:13px">Posting…</span>`;
  return html`
    ${btn("publish", ICONS.send, p.status === "failed" ? "Retry now" : "Post now", "send")}
    ${!p.x_ids.length ? html`<a class="icon-btn btn" href="#compose?id=${p.id}" title="Edit" aria-label="Edit">${raw(ICONS.edit)}</a>` : ""}
    ${p.status === "draft" ? btn("queue", ICONS.queue, "Add to queue") : ""}
    ${p.status === "scheduled" || p.status === "failed" ? btn("unschedule", ICONS.back, "Move to drafts") : ""}
    ${btn("delete", ICONS.trash, "Delete", "danger")}`;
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
    <h1>Find <em>inspiration</em></h1>
    <p class="sub">Save posts whose structure you like. Type your own topic on any card and click Remix to get original posts in the same style.</p>
    <div class="feed-toolbar">
      <form id="lib-search" class="row"><input name="q" value="${q}" placeholder="Search saved posts by text, author or tag" style="flex:1"><button>Search</button></form>
      <button class="primary" id="add-toggle">+ Save a post</button>
    </div>
    <form class="card stack" id="lib-form" hidden style="margin-bottom:18px">
      <h2>Save a post</h2>
      <textarea name="text" placeholder="Paste the post text" required></textarea>
      <div class="row"><input name="author" placeholder="@author" style="flex:1"><input name="likes" type="number" min="0" placeholder="Likes" style="width:110px"></div>
      <input name="url" type="url" placeholder="Link (optional)">
      <input name="tags" placeholder="Tags, comma separated">
      <div class="row"><button class="primary">Save</button><button type="button" class="ghost" id="add-cancel">Cancel</button></div>
    </form>
    ${items.length ? "" : html`<div class="card empty">${q ? "Nothing matches that search." : "No saved posts yet. Click \"+ Save a post\" to add your first one."}</div>`}
    <div class="lib">${items.map((it) => html`
      <article class="card">
        <div class="post-head">
          <div class="avatar">${(it.author || "?")[0].toUpperCase()}</div>
          <div class="meta"><b>${it.author ? "@" + it.author : "Saved post"}</b><br><span>${fmtDate(it.created_at, { weekday: undefined, hour: undefined, minute: undefined })}</span></div>
          <span class="spacer"></span>
          ${it.url ? html`<a class="icon-btn btn" href="${it.url}" target="_blank" rel="noopener" title="Open original" aria-label="Open original">${raw(ICONS.open)}</a>` : ""}
        </div>
        <div class="text">${it.text}</div>
        ${it.likes != null || it.tags ? html`<div class="engage">${it.likes != null ? html`<span>♥ ${fmtNum(it.likes)}</span>` : ""}
          ${it.tags ? it.tags.split(",").map((t) => t.trim()).filter(Boolean).map((t) => html`<span class="tag">${t}</span>`) : ""}</div>` : ""}
        <div class="row">
          <input placeholder="Your topic" data-topic="${it.id}" style="flex:1">
          <button class="small primary" data-remix="${it.id}">Remix</button>
          <button class="icon-btn danger" data-del="${it.id}" title="Delete" aria-label="Delete saved post">${raw(ICONS.trash)}</button>
        </div>
        <div class="suggestions" data-out="${it.id}"></div>
      </article>`)}</div>`);

  const form = $("#lib-form");
  $("#add-toggle").onclick = () => { form.hidden = !form.hidden; if (!form.hidden) form.querySelector("textarea").focus(); };
  $("#add-cancel").onclick = () => { form.hidden = true; };
  form.onsubmit = async (e) => {
    e.preventDefault();
    try { await api("POST", "/api/library", Object.fromEntries(new FormData(e.target))); toast("Saved"); library(params); } catch (err) { toast(err.message, true); }
  };
  $("#lib-search").onsubmit = (e) => { e.preventDefault(); location.hash = `#library?q=${encodeURIComponent(new FormData(e.target).get("q"))}`; };
  $$("[data-del]").forEach((b) => (b.onclick = async () => {
    if (!b.dataset.armed) { b.dataset.armed = "1"; b.classList.add("armed"); toast("Click the bin again to delete"); setTimeout(() => { delete b.dataset.armed; b.classList.remove("armed"); }, 3000); return; }
    await api("DELETE", `/api/library/${b.dataset.del}`, {});
    library(params);
  }));
  $$("[data-remix]").forEach((b) => (b.onclick = (e) => busy(e.currentTarget, async () => {
    const id = b.dataset.remix;
    const topic = $(`[data-topic="${id}"]`).value.trim();
    if (!topic) throw new Error("Type the topic you want to write about.");
    const it = items.find((x) => String(x.id) === id);
    const { results } = await api("POST", "/api/ai/remix", { example: it.text, topic });
    render($(`[data-out="${id}"]`), html`${results.map((r) => html`<div class="suggestion">${r}<div class="row"><a class="btn small" href="#compose?text=${encodeURIComponent(r)}">Open in composer</a></div></div>`)}`);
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

// ---------- X one-time setup ----------
function xSetupForm() {
  return html`<form class="stack" id="x-app-form" style="margin-top:8px">
    <div><label for="x-client-id">Client ID</label><input id="x-client-id" name="clientId" autocomplete="off" spellcheck="false" required placeholder="Looks like: dGhpc2lzYW5leGFtcGxlOjE6Y2k"></div>
    <div><label for="x-client-secret">Client Secret (only if X showed you one)</label><input id="x-client-secret" name="clientSecret" type="password" autocomplete="off" spellcheck="false"></div>
    <div><button class="primary">Save and continue</button></div>
  </form>`;
}

function xSetupGuide() {
  return html`
    <p>X only lets an app post for you after you register it with them once. It's free and takes about 10 minutes. You only do this once.</p>
    <ol class="steps">
      <li>Open <a href="https://developer.x.com/en/portal/dashboard" target="_blank" rel="noopener">developer.x.com</a> and sign in with your X account. If asked, sign up for a developer account and describe your use as "posting to my own account".</li>
      <li>Open your <b>Project → App</b> (create one if there isn't one), then find <b>User authentication settings</b> and click <b>Set up</b> or <b>Edit</b>.</li>
      <li>Choose these options:
        <ul>
          <li>App permissions: <b>Read and write</b></li>
          <li>Type of App: <b>Native App</b></li>
          <li>Callback URI: <span class="copyline"><code id="cb-url">${state.x.callbackUrl}</code> <button type="button" class="small" id="copy-cb">Copy</button></span></li>
          <li>Website URL: any website of yours, for example your X profile link</li>
        </ul>
      </li>
      <li>Click <b>Save</b>. X then shows a <b>Client ID</b>. Copy it into the box below.</li>
    </ol>
    ${xSetupForm()}
    <p class="sub">Posting needs an X developer plan that allows creating posts. If X says your plan can't post, check the plan on that same site.</p>`;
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
      <div class="card stack" id="x-card">
        <h2>X account</h2>
        ${state.x.connected
          ? html`<div class="row">${avatar()}<div><b>${u?.name}</b><br><span class="sub">@${u?.username}</span></div><span class="spacer"></span>
              ${state.x.needsReconnect ? signInButton() : ""}<button id="disconnect" class="danger">Sign out</button></div>
              ${state.x.needsReconnect ? html`<p class="sub">Sign in again once so Threadsmith is allowed to upload photos and videos.</p>` : ""}`
          : state.x.configured
            ? html`<p>You're all set up. Click below, approve Threadsmith on X, and you'll come straight back here.</p><div>${signInButton("big")}</div>
                ${state.x.configuredFromEnv ? "" : html`<details><summary class="sub">Change the X app key</summary>${xSetupForm()}</details>`}`
            : xSetupGuide()}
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

  if ($("#copy-cb")) $("#copy-cb").onclick = async () => {
    try { await navigator.clipboard.writeText(state.x.callbackUrl); toast("Copied"); }
    catch { toast("Select the address and copy it by hand", true); }
  };
  if ($("#x-app-form")) $("#x-app-form").onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api("PUT", "/api/x/app", Object.fromEntries(new FormData(e.target)));
      await loadState();
      toast("Saved. Now click Sign in with X.");
      settings(new URLSearchParams());
    } catch (err) { toast(err.message, true); }
  };
  if ($("#disconnect")) $("#disconnect").onclick = async (e) => {
    if (!confirmInline(e.currentTarget, "Click again to sign out")) return;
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
