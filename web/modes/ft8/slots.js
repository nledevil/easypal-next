// FT8, FT4, JT65 and JT9 timing (JT65 and JT9: 60 s periods, see PROTOCOLS). FT8: 15 s periods, a transmission starts 0.5 s in and lasts 12.64 s. FT4:
// 7.5 s periods, 0.5 s in, 5.04 s. The first period of each pair (FT8 :00 and :30) is "even", the
// second "odd" (JT65/JT9: even and odd minutes). Pure functions, no page or worker; times are in milliseconds since 1970
// (Date.now()), and each takes the period length, FT8's by default.
export const PROTOCOLS = {
  ft8: {
    id: 'ft8', name: 'FT8', periodMs: 15000, txDelayMs: 500, txMs: 12640, symbolSec: 0.16,
    bandwidthHz: 50,     // 8 tones 6.25 Hz apart, from the frequency given up
    decodeAtMs: 13900,   // into the period: signals with DT up to +0.7 s are over, and a reply can still be made for the next one
    windowMs: 15000,     // the audio the decoder takes
    minAudioSec: 11,     // less than this heard (we started part way through): don't decode
    lateMs: 1500,        // join our period this late at most
  },
  ft4: {
    id: 'ft4', name: 'FT4', periodMs: 7500, txDelayMs: 500, txMs: 5040, symbolSec: 0.048,
    bandwidthHz: 83.3,   // 4 tones 20.8 Hz apart
    decodeAtMs: 6200,    // the decoder's 6.048 s window is over, with 1.3 s left to reply in the next period
    windowMs: 6048,
    minAudioSec: 5,
    lateMs: 700,
  },
  // JT65A and JT9-1 (jt.js): 1-minute periods, even minutes the 1st, a transmission 1 s in.
  // JT65B and C are wider (JT65_SUBMODES, signalWidth); everything else is the same.
  jt65: {
    id: 'jt65', name: 'JT65', periodMs: 60000, txDelayMs: 1000, txMs: 46811, symbolSec: 4096 / 11025,
    bandwidthHz: 177,    // the sync tone and 64 data tones above it (2..65), 2.69 Hz apart
    decodeAtMs: 50000,   // WSJT-X decodes 52 s of the minute; signals with DT up to +2 s are over
    windowMs: 52000,
    minAudioSec: 40,
    lateMs: 3000,        // the decoder finds a signal started a few seconds late (DT)
    jt: true,
  },
  jt9: {
    id: 'jt9', name: 'JT9', periodMs: 60000, txDelayMs: 1000, txMs: 48960, symbolSec: 0.576,
    bandwidthHz: 15.6,   // 9 tones 1.736 Hz apart
    decodeAtMs: 50500,   // over at 50 s (DT 0); WSJT-X takes 49.8 s of it
    windowMs: 52000,
    minAudioSec: 40,
    lateMs: 2000,
    jt: true,
  },
};

// JT65's submodes (WSJT-X's nsubmode, mode65 = 2**nsubmode): the tones mode65 x 2.69 Hz apart.
export const JT65_SUBMODES = {
  A: { nsubmode: 0, mode65: 1, bandwidthHz: 177 },
  B: { nsubmode: 1, mode65: 2, bandwidthHz: 355 },
  C: { nsubmode: 2, mode65: 4, bandwidthHz: 711 },
};
// A protocol's signal on the waterfall: its width and tone spacing, Hz (JT65: of the submode).
export function signalWidth(p, submode = 'A') {
  const sub = p.id === 'jt65' ? JT65_SUBMODES[submode] ?? JT65_SUBMODES.A : null;
  return { bw: sub ? sub.bandwidthHz : p.bandwidthHz, spacing: (sub ? sub.mode65 : 1) / p.symbolSec };
}

// The dial frequencies (USB) of each band, as WSJT-X's defaults: the signals are 200-3000 Hz above.
export const DIALS = {
  ft8: [1840000, 3573000, 5357000, 7074000, 10136000, 14074000, 18100000, 21074000, 24915000, 28074000, 50313000, 144174000],
  ft4: [3575000, 7047500, 10140000, 14080000, 18104000, 21140000, 24919000, 28180000, 50318000, 144170000],
  jt65: [1838000, 3570000, 7076000, 10138000, 14076000, 18102000, 21076000, 24917000, 28076000, 50310000, 144120000],
  jt9: [1839000, 3572000, 7078000, 10140000, 14078000, 18104000, 21078000, 24919000, 28078000, 50312000],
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

// A TX audio frequency picked at hz (a waterfall click): whole Hz, the signal (bw Hz up from it)
// kept between 200 Hz and 3 kHz, where every SSB radio passes it.
export const txHzFor = (hz, bw) => Math.round(Math.max(200, Math.min(3000 - bw, hz)));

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
