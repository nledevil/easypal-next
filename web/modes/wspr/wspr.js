// WSPR's rules, as WSJT-X has them: the 2-minute slots, the power levels, the message types, the
// TX schedule, the band dials, and the distance and bearing between Maidenhead grid squares.
// Pure functions (no page, no worker), tested by web/test/wspr.test.mjs. Times are milliseconds
// since 1970 (Date.now()).

export const SLOT_MS = 120000;          // a slot starts on each even UTC minute
export const TX_DELAY_MS = 1000;        // a transmission starts 1 s into its slot
export const SYMBOLS = 162;
export const BAUD = 12000 / 8192;       // 1.4648 baud, and the tone spacing in Hz
export const TX_SECONDS = SYMBOLS / BAUD;   // 110.592 s
export const RX_SECONDS = 114;          // the audio wsprd decodes, from the slot's start
export const RX_RATE = 12000;           // wsprd's sample rate
export const DECODE_AT_MS = 114500;     // decode this far into the slot (audio arrives up to ~0.3 s late)
export const MIN_AUDIO_SEC = 110;       // less than this heard (we started part way through): don't decode
export const LATE_MS = 1500;            // a transmission may start this late at most (DT +1.5 s)
export const TX_MIN_HZ = 1400;          // WSPR's 200 Hz window, as audio above the dial
export const TX_MAX_HZ = 1600;
export const BANDWIDTH_HZ = 4 * BAUD;   // about 6 Hz

export const slotOf = (ms) => Math.floor(ms / SLOT_MS);
export const slotStart = (slot) => slot * SLOT_MS;
export const txStartOf = (slot) => slotStart(slot) + TX_DELAY_MS;

// "hh:mm" UTC, as WSJT-X lists a slot
export const utcHm = (ms) => new Date(ms).toISOString().slice(11, 16);

// WSJT-X's WSPR dials (USB): the 200 Hz window is 1400-1600 Hz above them.
export const DIALS = [1836600, 3568600, 5287200, 7038600, 10138700, 14095600, 18104600, 21094600, 24924600, 28124600, 50293000, 144489000];

// ---------------------------------------------------------------- power
// WSPR carries power in dBm, 0-60, ending in 0, 3 or 7 (wsprd rejects anything else).
export const POWERS = [0, 3, 7, 10, 13, 17, 20, 23, 27, 30, 33, 37, 40, 43, 47, 50, 53, 57, 60];
export const validDbm = (dbm) => POWERS.includes(dbm);
export function nearestDbm(dbm) {
  return POWERS.reduce((best, p) => (Math.abs(p - dbm) < Math.abs(best - dbm) ? p : best), POWERS[0]);
}
// "5 W", "200 mW", "1 kW": the power a dBm value stands for, as WSJT-X's list shows it.
export function dbmLabel(dbm) {
  const mw = 10 ** (dbm / 10);
  const round = (x) => (x >= 10 ? Math.round(x) : Math.round(x * 10) / 10);
  if (mw >= 1e6) return `${round(mw / 1e6)} kW`;
  if (mw >= 1000) return `${round(mw / 1000)} W`;
  return `${round(mw)} mW`;
}

// ---------------------------------------------------------------- messages
// Type 1: "K1ABC FN42 37": a standard call (up to 6 characters: a 1-2 character prefix ending in a
// digit, then up to 3 letters), a 4-character grid and the power. A compound call ("PJ4/K1ABC",
// "K1ABC/P") can't go in type 1: WSJT-X sends type 2 ("PJ4/K1ABC 37", no grid) and, when the grid
// has 6 characters, type 3 ("<PJ4/K1ABC> FK52UD 37": the call as a hash the receiver knows from
// the type 2) in turn. A standard call with a 6-character grid sends type 1 with its first 4,
// as WSJT-X does by default.
export const standardCall = (call) => /^[A-Z0-9]?[A-Z0-9][0-9][A-Z]{0,3}$/.test(call) && call.length <= 6 && /[A-Z]/.test(call);
// Type 2 carries a standard call with EITHER a prefix of 1-3 letters or digits (PJ4/K1ABC) OR a
// suffix of one letter or digit (K1ABC/P, K1ABC/7) or two digits (K1ABC/12), never both: that
// is all wsprsim's pack_prefix() can pack. Anything else (PJ4/K1ABC/P, K1ABC/AB) would go out as
// some other call, or as nothing that decodes. (The encoder checks again, by decoding its own
// symbols: wspr_wasm.c.)
export function compoundCall(call) {
  const m = /^(?:([A-Z0-9]{1,3})\/([A-Z0-9]+)|([A-Z0-9]+)\/([A-Z0-9]|[0-9]{2}))$/.exec(call || '');
  return !!m && standardCall(m[2] ?? m[3]);
}
export const validGrid = (g) => /^[A-R]{2}[0-9]{2}([A-X]{2})?$/i.test(g || '');

// The messages a beacon sends in turn, or {error} saying why it can't send.
export function beaconMessages(call, grid, dbm) {
  call = (call || '').trim().toUpperCase();
  grid = (grid || '').trim();
  if (!call) return { error: 'Set your callsign to transmit.' };
  if (!validGrid(grid)) return { error: 'Set your grid square (4 or 6 characters, like FN42) to transmit: WSPR sends it.' };
  if (!validDbm(dbm)) return { error: `${dbm} dBm can't be sent: WSPR carries 0-60 dBm ending in 0, 3 or 7.` };
  const g4 = grid.slice(0, 2).toUpperCase() + grid.slice(2, 4);
  const g6 = grid.length === 6 ? g4 + grid.slice(4, 6).toUpperCase() : '';
  if (standardCall(call)) return { messages: [`${call} ${g4} ${dbm}`] };
  if (compoundCall(call)) return { messages: g6 ? [`${call} ${dbm}`, `<${call}> ${g6} ${dbm}`] : [`${call} ${dbm}`] };
  return { error: `WSPR can't send the callsign ${call}.` };
}

// ---------------------------------------------------------------- the TX schedule
// WSJT-X's "Tx Pct": transmit in about pct% of slots, chosen at random, never two in a row at 25%
// or less. At 25% and under this is K1JT's method from WSJT-X (WSPR/WsprTxScheduler.cpp): after
// each transmission, skip rxavg + 3x - 1 slots (x random in 0-0.99, rxavg = 100/pct - 1), so on
// average pct% of slots transmit. Above 25% that method no longer averages out (it can't skip
// fewer than none: at 100% it transmitted in only 3 slots of 4), and WSJT-X builds band-hopping
// tables instead. Here the gap from one transmission to the next is then 100/pct slots on
// average: the whole number either side of it, the longer one as often as makes the mean right
// (at 40%, 2 or 3 slots, half and half; at 100% always 1). 0: receive only (null).
export function nextTxSlot(afterSlot, pct, random = Math.random) {
  if (!(pct > 0)) return null;
  pct = Math.min(100, pct);
  if (pct > 25) {
    const mean = 100 / pct, lo = Math.floor(mean);
    return afterSlot + lo + (random() < mean - lo ? 1 : 0);
  }
  const rxavg = 100 / pct - 1;
  const x = Math.floor(random() * 100) / 100;
  const nrx = Math.max(0, Math.trunc(rxavg + 3 * x - 1));
  return afterSlot + nrx + 1;
}

// ---------------------------------------------------------------- Maidenhead
// The centre of a grid square (4 or 6 characters) in degrees, or null.
export function gridLatLon(grid) {
  if (!validGrid(grid)) return null;
  const g = grid.toUpperCase();
  let lon = (g.charCodeAt(0) - 65) * 20 - 180 + Number(g[2]) * 2;
  let lat = (g.charCodeAt(1) - 65) * 10 - 90 + Number(g[3]);
  if (g.length === 6) {
    lon += (g.charCodeAt(4) - 65) * (5 / 60) + 2.5 / 60;
    lat += (g.charCodeAt(5) - 65) * (2.5 / 60) + 1.25 / 60;
  } else {
    lon += 1;
    lat += 0.5;
  }
  return { lat, lon };
}

// Great-circle distance (km, on a 6371 km sphere) and the bearing from a to b (degrees from true
// north), between the centres of two grid squares; null if either isn't one.
export function gridDistance(from, to) {
  const a = gridLatLon(from), b = gridLatLon(to);
  if (!a || !b) return null;
  const r = Math.PI / 180;
  const [f1, f2, dl] = [a.lat * r, b.lat * r, (b.lon - a.lon) * r];
  const h = Math.sin((f2 - f1) / 2) ** 2 + Math.cos(f1) * Math.cos(f2) * Math.sin(dl / 2) ** 2;
  const km = 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
  const y = Math.sin(dl) * Math.cos(f2);
  const x = Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl);
  const az = ((Math.atan2(y, x) / r) + 360) % 360;
  return { km: Math.round(km), az: Math.round(az) % 360 };
}
