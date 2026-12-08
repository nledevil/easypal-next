// Uploading our decodes ("spots") to WSPRnet, as WSJT-X's "Upload spots" does (WSJT-X's
// Network/wsprnet.cpp and MainWindow::uploadWSPRSpots). Pure: no page, the fetch is passed in, so
// node web/test/wspr.test.mjs checks the exact requests against a fake one.
//
// What WSJT-X sends, and so what is sent here:
// - A POST to wsprnet.org/post/, body form-encoded (application/x-www-form-urlencoded), one request
//   per spot, one slot's spots at a time, a short pause (WSJT-X: 200 ms) between them, starting a
//   random 0-20 s after the slot is decoded (so the stations of the world don't all post at once).
// - Per spot, in this order: function=wspr, date (yymmdd) and time (hhmm) of the slot's start,
//   sig (dB), dt (s), drift (Hz), tqrg (the signal's frequency, MHz), tcall, tgrid, dbm, then
//   version, rcall, rgrid, rqrg (our dial + 1500 Hz, MHz) and mode (2: WSPR-2).
// - A slot with no decodes at all sends one "wsprstat" instead (so WSPRnet knows we listened):
//   function=wsprstat, rcall, rgrid, rqrg, tpct (our TX %, 0 when TX is off), tqrg (our TX
//   frequency, MHz), dbm (our power), version, mode.
// - A spot more than 10 kHz from rqrg (another band) is not sent; nor is a message WSJT-X's three
//   patterns don't recognise (an unresolved hashed call, "<...>").
// WSJT-X posts to http://; the page posts to https:// (a page on https may not fetch http, and
// wsprnet.org answers the same on both).
//
// wsprnet.org sends no CORS headers (checked 2026-12-07: no Access-Control-Allow-Origin on
// /post/, for OPTIONS, HEAD or GET), so a page may send it a request but not read the answer. A
// form POST is a "simple" request, which a browser sends cross-origin in mode 'no-cors' without
// asking first; the reply comes back opaque. So a request that reaches the server counts as
// "sent" (not "accepted": WSJT-X checks the reply for "spot(s) added", the page can't); one that
// fails to leave (offline, DNS, refused) is tried again later, with a growing pause. If the reply
// is ever readable (a server that allows CORS, or a test), it is checked as WSJT-X checks it.

export const WSPRNET_URL = 'https://wsprnet.org/post/';
export const PAUSE_MS = 200;              // between the requests of one slot, as WSJT-X
export const SPREAD_MS = 20000;           // a slot's upload starts at random within this, as WSJT-X
export const RETRY_MS = 30000;            // first wait after a failure; doubled each time ...
export const RETRY_MAX_MS = 10 * 60000;   // ... up to 10 minutes
export const MAX_SLOTS = 30;              // slots kept while offline (an hour); older ones are dropped
export const MODE_WSPR2 = '2';            // WSJT-X's encode_mode() for WSPR (2-minute)

const two = (n) => String(n).padStart(2, '0');

// The slot's start as WSJT-X (wsprd) writes it: date yymmdd, time hhmm, UTC.
export function slotDateTime(ms) {
  const d = new Date(ms);
  return {
    date: two(d.getUTCFullYear() % 100) + two(d.getUTCMonth() + 1) + two(d.getUTCDate()),
    time: two(d.getUTCHours()) + two(d.getUTCMinutes()),
  };
}

// WSJT-X's decodeLine(): the three message types, tried in its order (a later match wins).
export function parseMessage(msg) {
  let out = null, m;
  if ((m = /^([A-Z0-9]{3,6})\s+([A-R]{2}\d{2})\s+(\d+)/.exec(msg))) out = { type: 1, call: m[1], grid: m[2], dbm: m[3] };
  if ((m = /^([A-Z0-9/]+)\s+(\d+)/.exec(msg))) out = { type: 2, call: m[1], grid: '', dbm: m[2] };
  if ((m = /^<([A-Z0-9/]+)>\s+([A-R]{2}\d{2}[A-X]{2})\s+(\d+)/.exec(msg))) out = { type: 3, call: m[1], grid: m[2], dbm: m[3] };
  return out;
}

// A query string as Qt's QUrlQuery::query(QUrl::FullyEncoded) writes it: name=value pairs joined
// by &, values percent-encoded (a space as %20), "/" left as it is.
export function encodeQuery(pairs) {
  return pairs.map(([k, v]) => `${k}=${encodeURIComponent(String(v ?? '')).replace(/%2F/g, '/')}`).join('&');
}

const mhz = (hz) => (hz / 1e6).toFixed(6);

// Our side of every request. rx: {call, grid, dialHz, txHz, txPct, dbm, version}.
// rqrg is the dial + 1500 Hz (the middle of WSPR's window) and tqrg our TX frequency, as WSJT-X.
export function rxFields(rx) {
  return {
    rcall: (rx.call || '').trim().toUpperCase(),
    rgrid: (rx.grid || '').trim(),
    rqrg: mhz(rx.dialHz + 1500),
    tqrg: mhz(rx.dialHz + (rx.txHz || 1500)),
    tpct: String(Math.max(0, Math.round(rx.txPct || 0))),
    dbm: String(rx.dbm ?? ''),
    version: rx.version || '',
  };
}

// One decode (wspr.mjs: {snr, dt, freqMHz, drift, msg}) heard in the slot starting slotMs, as the
// body WSJT-X posts; null if WSJT-X wouldn't send it.
export function spotBody(decode, slotMs, rx) {
  const p = parseMessage(decode.msg || '');
  if (!p) return null;
  const f = rxFields(rx), { date, time } = slotDateTime(slotMs);
  const tqrg = Number(decode.freqMHz).toFixed(6);
  if (!(Math.abs(Number(f.rqrg) - Number(tqrg)) < 0.01)) return null;   // not on our band
  return encodeQuery([
    ['function', 'wspr'], ['date', date], ['time', time],
    ['sig', String(Math.round(decode.snr))], ['dt', Number(decode.dt).toFixed(1)], ['drift', String(Math.trunc(decode.drift))],
    ['tqrg', tqrg], ['tcall', p.call], ['tgrid', p.grid], ['dbm', p.dbm],
    ['version', f.version], ['rcall', f.rcall], ['rgrid', f.rgrid], ['rqrg', f.rqrg], ['mode', MODE_WSPR2],
  ]);
}

// A slot heard with nothing in it (WSJT-X's urlEncodeNoSpot).
export function noSpotBody(rx) {
  const f = rxFields(rx);
  return encodeQuery([
    ['function', 'wsprstat'], ['rcall', f.rcall], ['rgrid', f.rgrid], ['rqrg', f.rqrg],
    ['tpct', f.tpct], ['tqrg', f.tqrg], ['dbm', f.dbm], ['version', f.version], ['mode', MODE_WSPR2],
  ]);
}

// Everything one decoded slot sends: its spots, or one wsprstat when nothing was decoded. (When
// there were decodes but none can be sent, nothing is: WSJT-X does the same.)
export function slotBodies(slotMs, decodes, rx) {
  if (!decodes.length) return [noSpotBody(rx)];
  return decodes.map((d) => spotBody(d, slotMs, rx)).filter(Boolean);
}

// Whether uploading can work, or why not, in words for the page.
export function uploadProblem({ call, grid, dialHz }) {
  if (!(call || '').trim()) return 'set your callsign (Station setup)';
  if (!/^[A-R]{2}[0-9]{2}([A-X]{2})?$/i.test((grid || '').trim())) return 'set your grid square (Station setup)';
  if (!(dialHz > 0)) return 'pick the band, so the spots have a frequency';
  return '';
}

export const retryDelay = (failures) => Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** Math.max(0, failures - 1));

// The queue: slots in, sent one at a time, each slot's requests in turn. tick() is called often
// (every second or so); it sends when there is something due and nothing under way.
//   fetch(url, init): window.fetch or a fake. now(): ms. sleep(ms): a promise. online(): false
//   while the browser knows it has no network (navigator.onLine). onChange(state): after each step.
export class SpotUploader {
  constructor({ fetch, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), online = () => true, onChange = () => {}, url = WSPRNET_URL, maxSlots = MAX_SLOTS } = {}) {
    Object.assign(this, { fetch, now, sleep, online, onChange, url, maxSlots });
    this.queue = [];          // [{slot, slotMs, bodies, sent, notBefore}]
    this.busy = false;
    this.failures = 0;
    this.retryAt = 0;
    this.dropped = 0;         // slots dropped because the queue was full
    this.last = null;         // {slotMs, spots, stat, result: 'sent' | 'accepted' | 'rejected', reply}
    this.error = '';
  }

  // A decoded slot's requests, to go after delayMs (WSJT-X: random 0-20 s).
  add(slotMs, bodies, delayMs = 0) {
    if (!bodies.length) return;
    this.queue.push({ slotMs, bodies, sent: 0, notBefore: this.now() + delayMs });
    while (this.queue.length > this.maxSlots) { this.queue.shift(); this.dropped++; }
    this.onChange(this.state());
  }

  clear() { this.queue = []; this.failures = 0; this.retryAt = 0; this.error = ''; this.onChange(this.state()); }

  state() {
    const head = this.queue[0];
    return {
      queued: this.queue.length, busy: this.busy, failures: this.failures, error: this.error,
      retryAt: this.failures ? this.retryAt : 0, dropped: this.dropped, last: this.last,
      next: head ? { slotMs: head.slotMs, notBefore: head.notBefore } : null,
    };
  }

  async tick() {
    if (this.busy || !this.queue.length) return false;
    const t = this.now(), head = this.queue[0];
    if (t < head.notBefore || t < this.retryAt) return false;
    if (!this.online()) { this.fail('no network'); return false; }
    this.busy = true;
    this.onChange(this.state());
    let rejected = '', readable = false;
    try {
      while (head.sent < head.bodies.length) {
        if (head.sent) await this.sleep(PAUSE_MS);
        const body = head.bodies[head.sent];
        const res = await this.fetch(this.url, {
          method: 'POST', mode: 'no-cors', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body,
        });
        head.sent++;
        // An opaque reply (the usual: wsprnet.org allows no CORS) says only that it got there.
        if (res && res.type !== 'opaque' && typeof res.text === 'function') {
          readable = true;
          const reply = await res.text().catch(() => '');
          if (body.startsWith('function=wspr&') && !/spot\(s\) added/.test(reply)) { rejected = reply.trim().slice(0, 200) || `HTTP ${res.status}`; break; }
        }
      }
    } catch (err) {
      this.busy = false;
      this.fail(err?.message || String(err));
      return false;
    }
    // Done with this slot (or WSPRnet refused it: WSJT-X then drops it, and so do we).
    this.queue.shift();
    this.busy = false;
    this.failures = 0;
    this.retryAt = 0;
    this.error = '';
    const stat = head.bodies[0].startsWith('function=wsprstat&');
    this.last = { slotMs: head.slotMs, spots: stat ? 0 : head.bodies.length, stat, result: rejected ? 'rejected' : readable ? 'accepted' : 'sent', reply: rejected };
    this.onChange(this.state());
    return true;
  }

  fail(message) {
    this.failures++;
    this.retryAt = this.now() + retryDelay(this.failures);
    this.error = message;
    this.onChange(this.state());
  }
}
