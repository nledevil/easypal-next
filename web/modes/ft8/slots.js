// FT8 and FT4 timing. FT8: 15 s periods, a transmission starts 0.5 s in and lasts 12.64 s. FT4:
// 7.5 s periods, 0.5 s in, 5.04 s. The first period of each pair (FT8 :00 and :30) is "even", the
// second "odd". Pure functions, no page or worker; times are in milliseconds since 1970
// (Date.now()), and each takes the period length, FT8's by default.
export const PROTOCOLS = {
  ft8: {
    id: 'ft8', name: 'FT8', periodMs: 15000, txDelayMs: 500, txMs: 12640, symbolSec: 0.16,
    decodeAtMs: 13900,   // into the period: signals with DT up to +0.7 s are over, and a reply can still be made for the next one
    windowMs: 15000,     // the audio the decoder takes
    minAudioSec: 11,     // less than this heard (we started part way through): don't decode
    lateMs: 1500,        // join our period this late at most
  },
  ft4: {
    id: 'ft4', name: 'FT4', periodMs: 7500, txDelayMs: 500, txMs: 5040, symbolSec: 0.048,
    decodeAtMs: 6200,    // the decoder's 6.048 s window is over, with 1.3 s left to reply in the next period
    windowMs: 6048,
    minAudioSec: 5,
    lateMs: 700,
  },
};

export const SLOT_MS = PROTOCOLS.ft8.periodMs;
export const TX_DELAY_MS = PROTOCOLS.ft8.txDelayMs;
export const TX_MS = PROTOCOLS.ft8.txMs;

export const slotOf = (ms, period = SLOT_MS) => Math.floor(ms / period);
export const slotStart = (slot, period = SLOT_MS) => slot * period;
export const isEven = (slot) => ((slot % 2) + 2) % 2 === 0;   // FT8 :00 and :30

// The period to transmit in: this one if it is of the wanted kind and we're no more than lateMs
// past its start, else the next one of that kind.
export function txSlot(nowMs, even, lateMs = 0, period = SLOT_MS) {
  let s = slotOf(nowMs, period);
  if (isEven(s) === even && nowMs - slotStart(s, period) <= lateMs) return s;
  s += 1;
  if (isEven(s) !== even) s += 1;
  return s;
}

// "hh:mm:ss" UTC, as the band activity list shows a period (FT4's :07.5 shows as :07).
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
