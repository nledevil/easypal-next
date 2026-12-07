// FT8 timing: 15 s periods on the UTC clock. A transmission starts 0.5 s into a period and lasts
// 12.64 s. The first period of each half minute (:00, :30) is "even", the second (:15, :45) "odd".
// Pure functions, no page or worker; times are in milliseconds since 1970 (Date.now()).
export const SLOT_MS = 15000;
export const TX_DELAY_MS = 500;        // a signal starts this far into its period (DT 0)
export const TX_MS = 12640;            // 79 symbols of 0.16 s

export const slotOf = (ms) => Math.floor(ms / SLOT_MS);
export const slotStart = (slot) => slot * SLOT_MS;
export const isEven = (slot) => ((slot % 2) + 2) % 2 === 0;   // :00 and :30

// The period to transmit in: this one if it is of the wanted kind and we're no more than lateMs
// past its start, else the next one of that kind.
export function txSlot(nowMs, even, lateMs = 0) {
  let s = slotOf(nowMs);
  if (isEven(s) === even && nowMs - slotStart(s) <= lateMs) return s;
  s += 1;
  if (isEven(s) !== even) s += 1;
  return s;
}

// "hh:mm:ss" UTC, as the band activity list shows a period.
export function utcLabel(ms) {
  return new Date(ms).toISOString().slice(11, 19);
}

// How far off this computer's clock is, from the DT of the stations decoded: other stations'
// clocks are mostly right, so a median DT well away from zero means ours is off by that much
// (positive: ours is ahead). Returns null with too few stations to tell.
export function clockError(dts, minStations = 4) {
  if (dts.length < minStations) return null;
  const s = [...dts].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
