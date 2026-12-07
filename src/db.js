import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

export function openDb(file) {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- A post is one tweet or a thread (parts is a JSON array of strings).
    CREATE TABLE IF NOT EXISTS posts (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      parts         TEXT    NOT NULL,
      status        TEXT    NOT NULL DEFAULT 'draft', -- draft | scheduled | publishing | posted | failed
      scheduled_at  TEXT,
      posted_at     TEXT,
      x_ids         TEXT,                             -- JSON array of tweet ids once posted
      error         TEXT,
      created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      updated_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX IF NOT EXISTS posts_status_time ON posts(status, scheduled_at);

    CREATE TABLE IF NOT EXISTS slots (
      id   INTEGER PRIMARY KEY AUTOINCREMENT,
      day  INTEGER NOT NULL CHECK (day BETWEEN 0 AND 6),
      time TEXT    NOT NULL,
      UNIQUE(day, time)
    );

    -- Inspiration library: posts you want to learn from.
    CREATE TABLE IF NOT EXISTS library (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      text       TEXT NOT NULL,
      author     TEXT,
      url        TEXT,
      tags       TEXT NOT NULL DEFAULT '',
      likes      INTEGER,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );

    -- Metric snapshots for posted tweets (first tweet of a thread is tracked).
    CREATE TABLE IF NOT EXISTS metrics (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      post_id     INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      x_id        TEXT    NOT NULL,
      impressions INTEGER NOT NULL DEFAULT 0,
      likes       INTEGER NOT NULL DEFAULT 0,
      reposts     INTEGER NOT NULL DEFAULT 0,
      replies     INTEGER NOT NULL DEFAULT 0,
      quotes      INTEGER NOT NULL DEFAULT 0,
      bookmarks   INTEGER NOT NULL DEFAULT 0,
      fetched_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX IF NOT EXISTS metrics_post ON metrics(post_id, fetched_at);

    -- Uploaded files waiting to be attached to posts. Files live in the media folder.
    CREATE TABLE IF NOT EXISTS media (
      id         TEXT PRIMARY KEY,
      filename   TEXT NOT NULL,
      mime       TEXT NOT NULL,
      size       INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
  `);
  // Migration: media attached to each part of a post (JSON array of arrays of {id, mime, size}).
  const cols = db.prepare("PRAGMA table_info(posts)").all().map((c) => c.name);
  if (!cols.includes("media")) db.exec("ALTER TABLE posts ADD COLUMN media TEXT");
  return new Store(db);
}

const rowToPost = (r) => {
  if (!r) return r;
  const parts = JSON.parse(r.parts);
  const media = r.media ? JSON.parse(r.media) : [];
  return {
    ...r,
    parts,
    media: parts.map((_, i) => media[i] || []),
    x_ids: r.x_ids ? JSON.parse(r.x_ids) : [],
  };
};

export class Store {
  constructor(db) {
    this.db = db;
  }

  // ---- settings ----
  getSetting(key, fallback = null) {
    const r = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
    return r ? JSON.parse(r.value) : fallback;
  }
  setSetting(key, value) {
    if (value === null || value === undefined) {
      this.db.prepare("DELETE FROM settings WHERE key = ?").run(key);
      return;
    }
    this.db
      .prepare("INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(key, JSON.stringify(value));
  }

  // ---- posts ----
  listPosts({ status } = {}) {
    const rows = status
      ? this.db.prepare("SELECT * FROM posts WHERE status = ? ORDER BY COALESCE(scheduled_at, posted_at, created_at)").all(status)
      : this.db.prepare("SELECT * FROM posts ORDER BY COALESCE(scheduled_at, posted_at, created_at) DESC").all();
    return rows.map(rowToPost);
  }
  postsBetween(fromIso, toIso) {
    return this.db
      .prepare(
        `SELECT * FROM posts
         WHERE COALESCE(posted_at, scheduled_at) >= ? AND COALESCE(posted_at, scheduled_at) < ?
         ORDER BY COALESCE(posted_at, scheduled_at)`
      )
      .all(fromIso, toIso)
      .map(rowToPost);
  }
  getPost(id) {
    return rowToPost(this.db.prepare("SELECT * FROM posts WHERE id = ?").get(id));
  }
  createPost({ parts, media = [], status = "draft", scheduled_at = null }) {
    const r = this.db
      .prepare("INSERT INTO posts(parts, media, status, scheduled_at) VALUES(?, ?, ?, ?)")
      .run(JSON.stringify(parts), JSON.stringify(media), status, scheduled_at);
    return this.getPost(Number(r.lastInsertRowid));
  }
  updatePost(id, fields) {
    const allowed = ["parts", "media", "status", "scheduled_at", "posted_at", "x_ids", "error"];
    const sets = [];
    const vals = [];
    for (const k of allowed) {
      if (!(k in fields)) continue;
      sets.push(`${k} = ?`);
      const v = fields[k];
      vals.push(k === "parts" || k === "x_ids" || k === "media" ? JSON.stringify(v) : v);
    }
    if (!sets.length) return this.getPost(id);
    sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");
    this.db.prepare(`UPDATE posts SET ${sets.join(", ")} WHERE id = ?`).run(...vals, id);
    return this.getPost(id);
  }
  deletePost(id) {
    this.db.prepare("DELETE FROM posts WHERE id = ?").run(id);
  }
  /** Atomically claim due posts so two ticks can never publish the same one. */
  claimDuePosts(nowIso) {
    const due = this.db
      .prepare("SELECT id FROM posts WHERE status = 'scheduled' AND scheduled_at <= ? ORDER BY scheduled_at")
      .all(nowIso);
    const claimed = [];
    for (const { id } of due) {
      const r = this.db.prepare("UPDATE posts SET status = 'publishing' WHERE id = ? AND status = 'scheduled'").run(id);
      if (r.changes) claimed.push(this.getPost(id));
    }
    return claimed;
  }
  scheduledTimes() {
    return this.db
      .prepare("SELECT scheduled_at FROM posts WHERE status IN ('scheduled','publishing') AND scheduled_at IS NOT NULL")
      .all()
      .map((r) => r.scheduled_at);
  }

  // ---- slots ----
  listSlots() {
    return this.db.prepare("SELECT * FROM slots ORDER BY day, time").all();
  }
  addSlot(day, time) {
    this.db.prepare("INSERT OR IGNORE INTO slots(day, time) VALUES(?, ?)").run(day, time);
    return this.listSlots();
  }
  deleteSlot(id) {
    this.db.prepare("DELETE FROM slots WHERE id = ?").run(id);
    return this.listSlots();
  }

  // ---- library ----
  listLibrary(q = "") {
    if (!q) return this.db.prepare("SELECT * FROM library ORDER BY created_at DESC").all();
    const like = `%${q.replace(/[%_]/g, (c) => "\\" + c)}%`;
    return this.db
      .prepare(
        "SELECT * FROM library WHERE text LIKE ? ESCAPE '\\' OR author LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\' ORDER BY created_at DESC"
      )
      .all(like, like, like);
  }
  getLibraryItem(id) {
    return this.db.prepare("SELECT * FROM library WHERE id = ?").get(id);
  }
  addLibraryItem({ text, author = null, url = null, tags = "", likes = null }) {
    const r = this.db
      .prepare("INSERT INTO library(text, author, url, tags, likes) VALUES(?, ?, ?, ?, ?)")
      .run(text, author, url, tags, likes);
    return this.getLibraryItem(Number(r.lastInsertRowid));
  }
  deleteLibraryItem(id) {
    this.db.prepare("DELETE FROM library WHERE id = ?").run(id);
  }

  // ---- media ----
  addMedia({ id, filename, mime, size }) {
    this.db.prepare("INSERT INTO media(id, filename, mime, size) VALUES(?, ?, ?, ?)").run(id, filename, mime, size);
    return this.getMedia(id);
  }
  getMedia(id) {
    return this.db.prepare("SELECT * FROM media WHERE id = ?").get(id);
  }

  // ---- metrics ----
  addMetric(m) {
    this.db
      .prepare(
        "INSERT INTO metrics(post_id, x_id, impressions, likes, reposts, replies, quotes, bookmarks) VALUES(?,?,?,?,?,?,?,?)"
      )
      .run(m.post_id, m.x_id, m.impressions, m.likes, m.reposts, m.replies, m.quotes, m.bookmarks);
  }
  /** Latest snapshot per posted post. */
  latestMetrics() {
    return this.db
      .prepare(
        `SELECT p.id AS post_id, p.parts, p.posted_at, m.impressions, m.likes, m.reposts, m.replies, m.quotes, m.bookmarks, m.fetched_at
         FROM posts p
         JOIN metrics m ON m.id = (SELECT id FROM metrics WHERE post_id = p.id ORDER BY fetched_at DESC, id DESC LIMIT 1)
         WHERE p.status = 'posted'
         ORDER BY p.posted_at`
      )
      .all()
      .map((r) => ({ ...r, parts: JSON.parse(r.parts) }));
  }
}
