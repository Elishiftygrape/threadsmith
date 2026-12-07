// Character counting and thread splitting for X posts.
// X counts every URL as 23 characters and most CJK / emoji as 2 ("weighted length").

export const MAX_WEIGHTED = 280;
export const URL_WEIGHT = 23;

const URL_RE = /\bhttps?:\/\/[^\s]+/gi;

function charWeight(codePoint) {
  // Ranges X weights as 1; everything else counts as 2.
  if (codePoint <= 0x10ff) return 1;
  if (codePoint >= 0x2000 && codePoint <= 0x200d) return 1;
  if (codePoint >= 0x2010 && codePoint <= 0x201f) return 1;
  if (codePoint >= 0x2032 && codePoint <= 0x2037) return 1;
  return 2;
}

/** Weighted length as X computes it (close approximation of twitter-text v3). */
export function weightedLength(text) {
  if (!text) return 0;
  let len = 0;
  const withoutUrls = text.replace(URL_RE, () => {
    len += URL_WEIGHT;
    return "";
  });
  for (const ch of withoutUrls.normalize("NFC")) {
    len += charWeight(ch.codePointAt(0));
  }
  return len;
}

export function isValidPost(text) {
  const n = weightedLength(text);
  return n > 0 && n <= MAX_WEIGHTED;
}

/**
 * Split long text into a thread. Paragraphs are kept together where possible,
 * then sentences, then words. Optionally appends " 1/n" numbering.
 */
export function splitIntoThread(text, { numbered = false } = {}) {
  const clean = (text || "").replace(/\r\n/g, "\n").trim();
  if (!clean) return [];
  const reserve = numbered ? 8 : 0; // room for " 12/34"
  const limit = MAX_WEIGHTED - reserve;

  // Break into pieces that each fit; remember which ones start a paragraph.
  const pieces = [];
  for (const para of clean.split(/\n{2,}/)) {
    let first = true;
    const push = (t) => {
      if (t.trim()) pieces.push({ text: t.trim(), newPara: first });
      first = false;
    };
    if (weightedLength(para) <= limit) {
      push(para);
      continue;
    }
    const sentences = para.match(/[^.!?\n]+[.!?]*|\n/g) || [para];
    for (const s of sentences) {
      if (weightedLength(s.trim()) <= limit) push(s);
      else splitWords(s, limit).forEach(push);
    }
  }

  // Greedily pack pieces into posts.
  const posts = [];
  let current = "";
  for (const { text: piece, newPara } of pieces) {
    const candidate = current ? current + (newPara ? "\n\n" : " ") + piece : piece;
    if (weightedLength(candidate) <= limit) {
      current = candidate;
    } else {
      if (current) posts.push(current);
      current = piece;
    }
  }
  if (current) posts.push(current);

  if (numbered && posts.length > 1) {
    return posts.map((p, i) => `${p} ${i + 1}/${posts.length}`);
  }
  return posts;
}

function splitWords(text, limit) {
  const out = [];
  let current = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const candidate = current ? `${current} ${word}` : word;
    if (weightedLength(candidate) <= limit) {
      current = candidate;
    } else {
      if (current) out.push(current);
      // A single word longer than the limit is hard-cut.
      let w = word;
      while (weightedLength(w) > limit) {
        let cut = limit;
        while (weightedLength(w.slice(0, cut)) > limit) cut--;
        out.push(w.slice(0, cut));
        w = w.slice(cut);
      }
      current = w;
    }
  }
  if (current) out.push(current);
  return out;
}
