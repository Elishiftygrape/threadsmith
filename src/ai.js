// AI writing helpers backed by the Claude API.
import Anthropic from "@anthropic-ai/sdk";

export const DEFAULT_MODEL = "claude-opus-5-5";
const SEP = "\n===\n";

export class AIError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

const BASE_SYSTEM = `You help one person write posts for X (formerly Twitter).
Rules for everything you write:
- Every post must be at most 270 characters, counting each URL as 23.
- Write plain text: no hashtags unless asked, no emoji unless the person's own samples use them, no surrounding quotes.
- Sound like a specific human, not a brand. Prefer concrete details over generic claims.
- Never invent statistics, quotes or personal anecdotes presented as fact; leave a [bracketed placeholder] where the person should add a real detail.
- Output only the requested posts, separated exactly by a line containing === and nothing else. No numbering, no preamble, no commentary.`;

export class Writer {
  constructor({ model = DEFAULT_MODEL, client } = {}) {
    this.model = model;
    this.client = client || new Anthropic();
  }

  async #ask(task, { voice = "", maxTokens = 16000 } = {}) {
    const system = voice ? `${BASE_SYSTEM}\n\nAbout the person and their voice:\n${voice}` : BASE_SYSTEM;
    let res;
    try {
      res = await this.client.beta.messages.create({
        model: this.model,
        max_tokens: maxTokens,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: "medium" },
        system,
        messages: [{ role: "user", content: task }],
      });
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) {
        throw new AIError("Claude API credentials are missing or invalid. Set ANTHROPIC_API_KEY (or run `ant auth login`).", 401);
      } else if (err instanceof Anthropic.RateLimitError) {
        throw new AIError("Claude API rate limit reached. Try again in a moment.", 429);
      } else if (err instanceof Anthropic.APIError) {
        throw new AIError(`Claude API error: ${err.message}`, 502);
      } else if (err instanceof Anthropic.AnthropicError) {
        throw new AIError(`Could not reach the Claude API: ${err.message}`, 502);
      }
      throw err;
    }
    if (res.stop_reason === "refusal") {
      throw new AIError("The model declined this request. Try rephrasing it.", 422);
    }
    const text = res.content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("");
    return parseList(text);
  }

  /** Several rewrites of a draft. */
  rewrite(draft, { instruction = "", count = 3, voice } = {}) {
    return this.#ask(
      `Rewrite this draft post ${count} different ways${instruction ? `, following this instruction: ${instruction}` : " to make it clearer and more engaging"}. Keep the meaning.\n\nDraft:\n${draft}`,
      { voice }
    );
  }

  /** A full thread from a topic or rough notes. */
  thread(notes, { length = 6, voice } = {}) {
    return this.#ask(
      `Write a thread of about ${length} posts from these notes. The first post must make someone want to read the rest; the last post should wrap up with a takeaway. Each === separated block is one post of the thread.\n\nNotes:\n${notes}`,
      { voice }
    );
  }

  /** Alternative opening lines. */
  hooks(draft, { count = 5, voice } = {}) {
    return this.#ask(
      `Suggest ${count} alternative first lines (hooks) for this post. Each one should stand alone in under 120 characters and use a different technique (question, bold claim, specific number, story opener, contrast).\n\nPost:\n${draft}`,
      { voice }
    );
  }

  /** New posts that borrow the structure, not the words, of a saved example. */
  remix(example, topic, { count = 3, voice } = {}) {
    return this.#ask(
      `Here is a post I saved because its structure works well:\n\n${example}\n\nWrite ${count} new, original posts about "${topic}" that use a similar structure and rhythm. Do not reuse its wording or claims.`,
      { voice }
    );
  }

  /** Post ideas for a niche. */
  ideas(niche, { count = 10, voice } = {}) {
    return this.#ask(
      `Give me ${count} specific post ideas for someone who writes about: ${niche}. Each idea is one line describing the angle, not a finished post.`,
      { voice }
    );
  }
}

export function parseList(text) {
  return text
    .split(/^\s*===\s*$/m)
    .map((s) => s.trim().replace(/^["“]|["”]$/g, "").trim())
    .filter(Boolean);
}

export { SEP };
