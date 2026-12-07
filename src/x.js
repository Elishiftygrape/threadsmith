// Minimal X (Twitter) API v2 client: OAuth 2.0 PKCE, posting, media upload, metrics.
import crypto from "node:crypto";
import fs from "node:fs/promises";

const AUTH_URL = "https://x.com/i/oauth2/authorize";
const API = "https://api.x.com/2";
const SCOPES = ["tweet.read", "tweet.write", "users.read", "media.write", "offline.access"];
const CHUNK = 4 * 1024 * 1024; // X recommends append segments of 5 MB or less

export class XError extends Error {
  constructor(message, status, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

const b64url = (buf) => buf.toString("base64url");

export class XClient {
  /**
   * @param {object} opts
   * @param {string} opts.clientId
   * @param {string} [opts.clientSecret] set for "confidential" apps
   * @param {string} opts.redirectUri
   * @param {import('./db.js').Store} opts.store
   * @param {typeof fetch} [opts.fetch]
   */
  constructor({ clientId, clientSecret, redirectUri, store, fetch: f = fetch, sleep }) {
    this.envClientId = clientId;
    this.envClientSecret = clientSecret;
    this.redirectUri = redirectUri;
    this.store = store;
    this.fetch = f;
    this.sleep = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  // The app key can come from .env or be pasted into Settings (stored in the database).
  get clientId() {
    return this.envClientId || this.store.getSetting("x_app")?.clientId || "";
  }
  get clientSecret() {
    return this.envClientId ? this.envClientSecret : this.store.getSetting("x_app")?.clientSecret || "";
  }
  get configuredFromEnv() {
    return Boolean(this.envClientId);
  }

  get configured() {
    return Boolean(this.clientId);
  }

  get connected() {
    return Boolean(this.store.getSetting("x_auth"));
  }

  /** True when the saved sign-in predates the media permission. */
  get needsReconnect() {
    const auth = this.store.getSetting("x_auth");
    return Boolean(auth && auth.scope && !auth.scope.split(" ").includes("media.write"));
  }

  /** Builds the consent URL and remembers the PKCE verifier + state. */
  startAuth() {
    const verifier = b64url(crypto.randomBytes(32));
    const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));
    this.store.setSetting("x_pkce", { verifier, state, created: Date.now() });
    const params = new URLSearchParams({
      response_type: "code",
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      scope: SCOPES.join(" "),
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    return `${AUTH_URL}?${params}`;
  }

  async finishAuth({ code, state }) {
    const pkce = this.store.getSetting("x_pkce");
    if (!pkce || pkce.state !== state) throw new XError("OAuth state mismatch. Start the connection again.", 400);
    if (Date.now() - pkce.created > 10 * 60 * 1000) throw new XError("OAuth attempt expired. Start again.", 400);
    const tokens = await this.#tokenRequest({
      grant_type: "authorization_code",
      code,
      redirect_uri: this.redirectUri,
      code_verifier: pkce.verifier,
    });
    this.store.setSetting("x_pkce", null);
    this.#saveTokens(tokens);
    const me = await this.me();
    this.store.setSetting("x_user", me);
    return me;
  }

  disconnect() {
    this.store.setSetting("x_auth", null);
    this.store.setSetting("x_user", null);
  }

  async #tokenRequest(body) {
    const headers = { "Content-Type": "application/x-www-form-urlencoded" };
    if (this.clientSecret) {
      headers.Authorization = "Basic " + Buffer.from(`${this.clientId}:${this.clientSecret}`).toString("base64");
    }
    const res = await this.fetch(`${API}/oauth2/token`, {
      method: "POST",
      headers,
      body: new URLSearchParams({ ...body, client_id: this.clientId }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new XError(json.error_description || json.error || `Token request failed (${res.status})`, res.status, json);
    return json;
  }

  #saveTokens(t) {
    const prev = this.store.getSetting("x_auth") || {};
    this.store.setSetting("x_auth", {
      access_token: t.access_token,
      refresh_token: t.refresh_token || prev.refresh_token,
      expires_at: Date.now() + (t.expires_in || 7200) * 1000,
      scope: t.scope || prev.scope || "",
    });
  }

  async #accessToken() {
    const auth = this.store.getSetting("x_auth");
    if (!auth) throw new XError("X account is not connected.", 401);
    if (Date.now() < auth.expires_at - 60_000) return auth.access_token;
    if (!auth.refresh_token) throw new XError("X session expired. Reconnect your account.", 401);
    const t = await this.#tokenRequest({ grant_type: "refresh_token", refresh_token: auth.refresh_token });
    this.#saveTokens(t);
    return t.access_token;
  }

  async #api(method, pathAndQuery, body) {
    const token = await this.#accessToken();
    const isForm = body instanceof FormData;
    const res = await this.fetch(`${API}${pathAndQuery}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body && !isForm ? { "Content-Type": "application/json" } : {}) },
      body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const detail = json.detail || json.title || (json.errors && json.errors[0]?.message) || `HTTP ${res.status}`;
      throw new XError(`X API: ${detail}`, res.status, json);
    }
    return json;
  }

  async me() {
    const r = await this.#api("GET", "/users/me?user.fields=profile_image_url,public_metrics,username,name");
    return r.data;
  }

  /**
   * Uploads one file and returns its X media id. Images go up in one request;
   * GIFs and videos use the chunked initialize / append / finalize flow.
   */
  async uploadMedia({ path: file, mime }) {
    const data = await fs.readFile(file);
    const category = mime === "image/gif" ? "tweet_gif" : mime.startsWith("video/") ? "tweet_video" : "tweet_image";

    if (category === "tweet_image") {
      const form = new FormData();
      form.append("media", new Blob([data], { type: mime }), "upload");
      form.append("media_category", category);
      const r = await this.#api("POST", "/media/upload", form);
      return r.data.id;
    }

    const init = await this.#api("POST", "/media/upload/initialize", {
      media_type: mime,
      total_bytes: data.length,
      media_category: category,
    });
    const id = init.data.id;
    for (let i = 0, offset = 0; offset < data.length; i++, offset += CHUNK) {
      const form = new FormData();
      form.append("segment_index", String(i));
      form.append("media", new Blob([data.subarray(offset, offset + CHUNK)], { type: "application/octet-stream" }), "chunk");
      await this.#api("POST", `/media/upload/${id}/append`, form);
    }
    let info = (await this.#api("POST", `/media/upload/${id}/finalize`)).data?.processing_info;
    // Videos and GIFs are processed by X before they can be attached.
    const deadline = Date.now() + 10 * 60_000;
    while (info && (info.state === "pending" || info.state === "in_progress")) {
      if (Date.now() > deadline) throw new XError("X took too long to process the video.", 504);
      await this.sleep(Math.max(1, info.check_after_secs || 2) * 1000);
      info = (await this.#api("GET", `/media/upload?command=STATUS&media_id=${id}`)).data?.processing_info;
    }
    if (info && info.state === "failed") {
      throw new XError(`X couldn't process this media: ${info.error?.message || "unknown error"}`, 422);
    }
    return id;
  }

  /**
   * Posts a thread. Returns ids of the tweets created. If a later part fails,
   * the error carries `postedIds` so the caller can record partial progress.
   * `media[i]` is a list of { path, mime } files for part i.
   */
  async postThread(parts, { resumeFrom = [], media = [] } = {}) {
    const ids = [...resumeFrom];
    for (let i = ids.length; i < parts.length; i++) {
      const body = {};
      if (parts[i]) body.text = parts[i];
      if (i > 0) body.reply = { in_reply_to_tweet_id: ids[i - 1] };
      try {
        if (media[i]?.length) {
          const mediaIds = [];
          for (const file of media[i]) mediaIds.push(await this.uploadMedia(file));
          body.media = { media_ids: mediaIds };
        }
        const r = await this.#api("POST", "/tweets", body);
        ids.push(r.data.id);
      } catch (err) {
        err.postedIds = ids;
        throw err;
      }
    }
    return ids;
  }

  /** Public metrics (including impressions) for up to 100 tweets. */
  async metrics(ids) {
    if (!ids.length) return [];
    const r = await this.#api("GET", `/tweets?ids=${ids.slice(0, 100).join(",")}&tweet.fields=public_metrics`);
    return (r.data || []).map((t) => ({
      x_id: t.id,
      impressions: t.public_metrics?.impression_count ?? 0,
      likes: t.public_metrics?.like_count ?? 0,
      reposts: t.public_metrics?.retweet_count ?? 0,
      replies: t.public_metrics?.reply_count ?? 0,
      quotes: t.public_metrics?.quote_count ?? 0,
      bookmarks: t.public_metrics?.bookmark_count ?? 0,
    }));
  }
}
