// Publishes due posts and refreshes metrics on an interval.
import path from "node:path";

export class Scheduler {
  constructor({ store, x, mediaDir = "data/media", log = console, publishEveryMs = 30_000, metricsEveryMs = 60 * 60_000 }) {
    this.store = store;
    this.mediaDir = mediaDir;
    this.x = x;
    this.log = log;
    this.publishEveryMs = publishEveryMs;
    this.metricsEveryMs = metricsEveryMs;
    this.timers = [];
  }

  start() {
    // Anything left mid-publish by a crash goes back to the queue's failed list
    // rather than being posted twice.
    for (const p of this.store.listPosts({ status: "publishing" })) {
      this.store.updatePost(p.id, { status: "failed", error: "Server stopped while publishing. Check X, then retry." });
    }
    this.timers.push(setInterval(() => this.publishDue().catch((e) => this.log.error(e)), this.publishEveryMs));
    this.timers.push(setInterval(() => this.refreshMetrics().catch((e) => this.log.error(e)), this.metricsEveryMs));
    this.publishDue().catch((e) => this.log.error(e));
  }

  stop() {
    this.timers.forEach(clearInterval);
    this.timers = [];
  }

  async publishDue(now = new Date()) {
    if (!this.x.connected) return [];
    const results = [];
    for (const post of this.store.claimDuePosts(now.toISOString())) {
      results.push(await this.publish(post));
    }
    return results;
  }

  /** Publishes one post now (also used by "Post now" in the UI). */
  async publish(post) {
    try {
      const media = (post.media || []).map((list) =>
        list.map((m) => ({ path: path.join(this.mediaDir, m.filename), mime: m.mime }))
      );
      const ids = await this.x.postThread(post.parts, { resumeFrom: post.x_ids || [], media });
      const updated = this.store.updatePost(post.id, {
        status: "posted",
        posted_at: new Date().toISOString(),
        x_ids: ids,
        error: null,
      });
      this.log.info?.(`Posted #${post.id} (${ids.length} part${ids.length > 1 ? "s" : ""})`);
      return updated;
    } catch (err) {
      // Keep any ids that did get posted so a retry continues the thread instead of duplicating it.
      const updated = this.store.updatePost(post.id, {
        status: "failed",
        error: err.message,
        x_ids: err.postedIds || post.x_ids || [],
      });
      this.log.error?.(`Failed #${post.id}: ${err.message}`);
      return updated;
    }
  }

  async refreshMetrics() {
    if (!this.x.connected) return 0;
    const posted = this.store.listPosts({ status: "posted" }).filter((p) => p.x_ids.length);
    // Only refresh the most recent 100 posts; older numbers barely move.
    const recent = posted.slice(-100); // listPosts sorts oldest first
    const byXId = new Map(recent.map((p) => [p.x_ids[0], p]));
    const rows = await this.x.metrics([...byXId.keys()]);
    for (const m of rows) {
      const post = byXId.get(m.x_id);
      if (post) this.store.addMetric({ post_id: post.id, ...m });
    }
    return rows.length;
  }
}
