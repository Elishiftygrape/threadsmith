import { test } from "node:test";
import assert from "node:assert/strict";
import { weightedLength, splitIntoThread, MAX_WEIGHTED } from "../src/tweet-text.js";
import { nextFreeSlot, zonedToUtc, zonedParts } from "../src/slots.js";
import { parseList } from "../src/ai.js";

test("weightedLength counts URLs as 23 and CJK/emoji as 2", () => {
  assert.equal(weightedLength("hello"), 5);
  assert.equal(weightedLength("see https://example.com/a/very/long/path/that/goes/on"), 4 + 23);
  assert.equal(weightedLength("日本"), 4);
  assert.equal(weightedLength("🙂"), 2);
  assert.equal(weightedLength(""), 0);
});

test("splitIntoThread keeps every part within the limit", () => {
  const long = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} says something useful about the topic.`).join(" ");
  const parts = splitIntoThread(long);
  assert.ok(parts.length > 1);
  for (const p of parts) assert.ok(weightedLength(p) <= MAX_WEIGHTED, p);
  assert.equal(parts.join(" ").replace(/\s+/g, " "), long);
});

test("splitIntoThread respects paragraphs and numbering", () => {
  const text = "First idea.\n\nSecond idea.";
  assert.deepEqual(splitIntoThread(text), ["First idea.\n\nSecond idea."]);
  const big = ("word ".repeat(70).trim() + "\n\n").repeat(3);
  const numbered = splitIntoThread(big, { numbered: true });
  assert.ok(numbered.length >= 3);
  numbered.forEach((p, i) => {
    assert.ok(p.endsWith(` ${i + 1}/${numbered.length}`));
    assert.ok(weightedLength(p) <= MAX_WEIGHTED);
  });
});

test("splitIntoThread hard-cuts a single giant word", () => {
  const parts = splitIntoThread("x".repeat(600));
  assert.equal(parts.length, 3);
  assert.equal(parts.join(""), "x".repeat(600));
});

test("zonedToUtc round-trips through zonedParts, including DST", () => {
  for (const tz of ["America/New_York", "Europe/London", "Asia/Kolkata", "UTC"]) {
    for (const [m, d] of [[1, 15], [3, 9], [7, 1], [11, 2]]) {
      const utc = zonedToUtc({ year: 2026, month: m, day: d, hour: 9, minute: 30 }, tz);
      const p = zonedParts(utc, tz);
      assert.deepEqual([p.month, p.day, p.hour, p.minute], [m, d, 9, 30], `${tz} ${m}/${d}`);
    }
  }
});

test("nextFreeSlot picks the soonest open slot and skips taken ones", () => {
  const slots = [{ day: 1, time: "09:00" }, { day: 1, time: "17:00" }, { day: 3, time: "12:00" }];
  // Monday 2026-12-07 08:00 UTC
  const from = new Date("2026-12-07T08:00:00Z");
  const a = nextFreeSlot(slots, { from, timeZone: "UTC" });
  assert.equal(a.toISOString(), "2026-12-07T09:00:00.000Z");
  const b = nextFreeSlot(slots, { from, timeZone: "UTC", taken: [a.toISOString()] });
  assert.equal(b.toISOString(), "2026-12-07T17:00:00.000Z");
  const c = nextFreeSlot(slots, { from, timeZone: "UTC", taken: [a, b] });
  assert.equal(c.toISOString(), "2026-12-09T12:00:00.000Z");
  assert.equal(nextFreeSlot([], { from }), null);
});

test("nextFreeSlot honours the time zone", () => {
  const at = nextFreeSlot([{ day: 1, time: "09:00" }], { from: new Date("2026-12-07T00:00:00Z"), timeZone: "America/New_York" });
  assert.equal(at.toISOString(), "2026-12-07T14:00:00.000Z");
});

test("parseList splits on === lines and trims quotes", () => {
  assert.deepEqual(parseList('"One"\n===\nTwo\n\n===\n\n'), ["One", "Two"]);
});
