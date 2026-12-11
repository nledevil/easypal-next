// WSPR band hopping, as WSJT-X's (WSPR/WSPRBandHopping.cpp and WSPR/WsprTxScheduler.cpp). Pure:
// tested by node web/test/wspr.test.mjs.
//
// The coordinated schedule: ten HF bands share every 20 minutes, one 2-minute slot each, so that
// stations hopping anywhere in the world are on the same band at the same time. The slot starting
// at minute m (UTC) is on band (m % 20) / 2: 160 m at :00, :20 and :40, 80 m at :02, 60 m at :04,
// 40 m :06, 30 m :08, 20 m :10, 17 m :12, 15 m :14, 12 m :16, 10 m :18.
// If that band isn't one we hop on, WSJT-X picks one of ours at random instead (each in turn,
// from a shuffled list, so all get used), and a coordinated band in use is taken out of that
// list so it isn't used more than its share.
//
// While hopping, WSJT-X decides which slots transmit from a table made every 2 hours (UTC) for
// the TX % (create_tx_schedule): at 25% or less K1JT's random gaps, as without hopping; above it a
// table that visits each of the ten coordinated slots of the 20 minutes 1-4 times (at least 1-3) in the
// 2 hours, never more than 1-3 transmissions in a row, then filled up to the TX %.
//
// Not taken from WSJT-X: its gray-line periods (a different band set for sunrise, day, sunset and
// night: here one set of bands for all day), "Rx only" bands, and the user_hardware script it
// runs on each hop. Its tune-up after a hop is optional here, for all bands at once.
import { DIALS } from './wspr.js';

export const COORDINATED = DIALS.slice(0, 10);   // 160, 80, 60, 40, 30, 20, 17, 15, 12, 10 m
export const TUNE_SECONDS = 2.5;                 // WSJT-X's tune-up after a hop (tuneATU_Timer)

// The coordinated band's index (0-9) for the slot starting at slotMs, as next_hopping_band():
// WSJT-X takes the time 30 s ahead, called just before the slot; the slot's start is the same.
export const coordinatedIndex = (slotMs) => Math.floor((new Date(slotMs).getUTCMinutes() % 20) / 2);
export const coordinatedDial = (slotMs) => COORDINATED[coordinatedIndex(slotMs)];

// ---------------------------------------------------------------- the TX table
// A port of create_tx_schedule(): tx[6][10] (six 20-minute blocks of ten 2-minute slots, so 2
// hours) as 60 flags, slot i of the 2 hours at index i. randInt() stands for C's rand(): an
// integer >= 0.
export function createTxSchedule(pct, randInt) {
  const tx = new Uint8Array(60);
  const needed = Math.trunc(60 * (pct / 100) + 0.5);
  if (pct <= 0) return tx;
  if (pct <= 25) {   // K1JT's algorithm
    const rxavg = Math.fround(100 / pct - 1);   // C floats, summed as doubles
    let i = 0;
    for (;;) {
      const x = Math.fround((randInt() % 100) / 100);
      const nrx = Math.trunc(rxavg + 3 * x - 1);
      i += nrx + 1;
      if (i < 60) tx[i] = 1; else break;
    }
    return tx;
  }
  const [ntxlim, ntxbandmin] = pct < 33 ? [1, 1] : pct < 50 ? [1, 2] : pct < 60 ? [2, 3] : [3, 4];
  const addToBand = (band) => {   // tx_add_to_band
    for (let i = 0; i < 10; i++) {
      const islot = randInt() % 6;
      if (tx[islot * 10 + band] !== 1) { tx[islot * 10 + band] = 1; return 1; }
    }
    return 0;
  };
  const trim = () => {             // tx_trim: never the first slot, at most ntxlim in a row
    if (tx[0] === 1) tx[0] = 0;
    let nrun = 0;
    for (let i = 0; i < 60; i++) {
      if (tx[i] === 1) {
        nrun++;
        if (nrun > ntxlim) { tx[i] = 0; nrun = 0; }
      } else nrun = 0;
    }
    return tx.reduce((a, b) => a + b, 0);
  };
  const bandSum = (band) => { let s = 0; for (let i = 0; i < 6; i++) s += tx[i * 10 + band]; return s; };
  const addOne = () => {           // tx_add_one: in the middle of the biggest gap, no two in a row
    for (let ngap = 13; ngap >= 3; ngap -= 2) {
      for (let i = 0; i < 60 - ngap; i++) {
        let busy = false;
        for (let j = 0; j < ngap; j++) if (tx[i + j] === 1) busy = true;
        if (!busy) { tx[i + Math.trunc(ngap / 2)] = 1; return 1; }
      }
    }
    if (tx[58] === 0 && tx[59] === 0) { tx[59] = 1; return 1; }
    return 0;
  };
  for (let i = 0; i < ntxbandmin; i++) for (let j = 0; j < 10; j++) addToBand(j);
  let sum = trim();
  for (let j = 0, done = false; j < 100 && !done; j++) {
    done = true;
    for (let i = 0; i < 10; i++) {
      const s = bandSum(i);
      if (s < ntxbandmin) { done = false; for (let k = 0; k < ntxbandmin - s; k++) addToBand(i); }
    }
    sum = trim();
  }
  for (let j = 0; j < needed - sum; j++) addOne();
  return tx;
}

// Where slotMs falls in WSJT-X's tables: which 2-hour table, and the slot (0-59) in it.
export function tablePlace(slotMs) {
  const d = new Date(slotMs), hour = d.getUTCHours(), minute = d.getUTCMinutes();
  const block = Math.floor(slotMs / 7200000);
  return { block, index: ((hour % 2) * 3 + Math.floor(minute / 20)) * 10 + Math.floor((minute % 20) / 2) };
}

// next_tx_state(): whether the slot starting at slotMs transmits, from a table made afresh for
// each 2 hours or a new TX %. 100%: every slot. The last few tables are kept, so looking ahead
// into the next 2 hours doesn't remake this one.
export class TxTable {
  constructor(randInt = () => Math.floor(Math.random() * 2147483648)) { this.randInt = randInt; this.tables = new Map(); }
  txAt(slotMs, pct) {
    if (pct >= 100) return true;
    if (!(pct > 0)) return false;
    const { block, index } = tablePlace(slotMs);
    const key = `${block}:${pct}`;
    if (!this.tables.has(key)) {
      this.tables.set(key, createTxSchedule(pct, this.randInt));
      while (this.tables.size > 4) this.tables.delete(this.tables.keys().next().value);
    }
    return this.tables.get(key)[index] === 1;
  }
  // The first slot after afterSlot (a slot number: ms / 120000) that transmits, or null.
  nextAfter(afterSlot, pct, slotMs = 120000) {
    for (let s = afterSlot + 1; s <= afterSlot + 120; s++) if (this.txAt(s * slotMs, pct)) return s;
    return null;
  }
}

// ---------------------------------------------------------------- the band
// next_hop()'s band choice. enabled: the dials we hop on (any of DIALS, the coordinated ten and
// others). Returns {dial, coordinated} for the slot starting at slotMs, or null with none enabled.
export class BandHopper {
  constructor(random = Math.random) { this.random = random; this.perm = []; }
  shuffle(list) {
    const a = [...list];
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(this.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  next(slotMs, enabled) {
    const set = new Set(enabled.filter((f) => DIALS.includes(f)));
    if (!set.size) return null;
    const dial = coordinatedDial(slotMs);
    if (set.has(dial)) {
      this.perm = this.perm.filter((f) => f !== dial);   // so it isn't picked again at random too soon
      return { dial, coordinated: true };
    }
    if (!this.perm.length || this.perm.some((f) => !set.has(f))) this.perm = this.shuffle(DIALS.filter((f) => set.has(f)));
    return { dial: this.perm.shift(), coordinated: false };
  }
}

// ---------------------------------------------------------------- keying after a hop
// Whether a hopping beacon may key up for slot: only on the band hopped to. hopped is the last
// hop made, {slot, dial, failed} (failed: the radio couldn't be tuned, or went elsewhere); dialNow
// the dial as the radio reports it right before keying. Returns '' to transmit, or why not:
// 'no-hop' (none made for this slot), 'failed', or 'dial' (the radio isn't on the slot's band,
// as when the hop is still under way, or the band was set by hand and isn't yet).
export function hopGate(hopped, slot, dialNow) {
  if (!hopped || hopped.slot !== slot) return 'no-hop';
  if (hopped.failed) return 'failed';
  if (dialNow !== hopped.dial) return 'dial';
  return '';
}
