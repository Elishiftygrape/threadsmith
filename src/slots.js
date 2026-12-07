// Posting-slot maths. A slot is { day: 0-6 (Sunday = 0), time: "HH:MM" } in the
// user's configured IANA time zone.

/** Returns { year, month, day, weekday, hour, minute } for `date` in `timeZone`. */
export function zonedParts(date, timeZone) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  const weekdays = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    weekday: weekdays[parts.weekday],
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  };
}

/** Converts a wall-clock time in `timeZone` to a UTC Date. */
export function zonedToUtc({ year, month, day, hour, minute }, timeZone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  // Find the zone offset at that instant, then correct once more for DST edges.
  let ts = guess;
  for (let i = 0; i < 2; i++) {
    const p = zonedParts(new Date(ts), timeZone);
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    ts += guess - asUtc;
  }
  return new Date(ts);
}

/**
 * Next free slot strictly after `from`, skipping times already in `taken`
 * (array of ISO strings or Dates). Looks up to 8 weeks ahead.
 */
export function nextFreeSlot(slots, { from = new Date(), timeZone = "UTC", taken = [] } = {}) {
  if (!slots.length) return null;
  const takenSet = new Set(taken.map((t) => new Date(t).toISOString()));
  const today = zonedParts(from, timeZone);
  const sorted = [...slots].sort((a, b) => a.time.localeCompare(b.time));

  for (let offset = 0; offset < 56; offset++) {
    // Walk calendar days in the target zone using noon UTC to stay clear of DST jumps.
    const base = new Date(Date.UTC(today.year, today.month - 1, today.day + offset, 12));
    const y = base.getUTCFullYear();
    const m = base.getUTCMonth() + 1;
    const d = base.getUTCDate();
    const weekday = base.getUTCDay();
    for (const slot of sorted) {
      if (Number(slot.day) !== weekday) continue;
      const [hour, minute] = slot.time.split(":").map(Number);
      const at = zonedToUtc({ year: y, month: m, day: d, hour, minute }, timeZone);
      if (at <= from) continue;
      if (takenSet.has(at.toISOString())) continue;
      return at;
    }
  }
  return null;
}
