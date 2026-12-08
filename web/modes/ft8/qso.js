// FT8 messages and the QSO sequence, as WSJT-X does them. Pure functions, no page.
//
// The standard messages of a QSO (WSJT-X's Tx1 to Tx6), with me = our call and dx = theirs:
//   Tx6  CQ ME FN42          we call CQ
//   Tx1  DX ME FN42          answer a CQ with our grid
//   Tx2  DX ME -12           a signal report
//   Tx3  DX ME R-12          "roger" and a report
//   Tx4  DX ME RR73          roger, and 73 (the QSO is complete)
//   Tx5  DX ME 73            or free text typed by the operator ("TNX 73 GL"), see freetext.js
// Calling CQ: Tx6, they answer with a grid, Tx2, they send R-NN, Tx4: logged.
// Answering a CQ: Tx1, they send -NN, Tx3, they send RR73 (or RRR), Tx5: logged.

const GRID = /^[A-R]{2}[0-9]{2}([A-X]{2})?$/i;
const REPORT = /^[+-]\d{2}$/;
const R_REPORT = /^R[+-]\d{2}$/;

// A call as it appears in a message: "<W9XYZ>" is a hashed call the decoder resolved.
export const bareCall = (c) => (c || '').replace(/^<|>$/g, '').toUpperCase();
export const sameCall = (a, b) => !!a && !!b && bareCall(a) === bareCall(b);
// FT8 sends a 4-character grid.
export const grid4 = (g) => (GRID.test(g || '') ? g.slice(0, 4).toUpperCase() : '');
export const validGrid = (g) => GRID.test(g || '');

// A report as FT8 sends it: -24, +05. FT8 carries -50 to +49.
export function fmtReport(db) {
  const n = Math.max(-50, Math.min(49, Math.round(Number(db) || 0)));
  return (n < 0 ? '-' : '+') + String(Math.abs(n)).padStart(2, '0');
}

// What a decoded message says.
//   { kind: 'cq', from, grid, what }      "CQ K1ABC FN42", "CQ DX K1ABC FN42" (what: 'DX')
//   { kind: 'std', to, from, grid | report | rReport | roger | rr73 | s73 }
//   { kind: 'other', text }               free text, telemetry, contest messages, ...
export function parse(text) {
  const t = String(text).trim().toUpperCase().split(/\s+/);
  if (t[0] === 'CQ' || t[0] === 'QRZ') {
    const rest = t.slice(1);
    let what = '';
    if (rest.length === 3 || (rest.length === 2 && !GRID.test(rest[1]))) what = rest.shift();
    const [from, g] = rest;
    if (!from) return { kind: 'other', text };
    return { kind: 'cq', from, grid: g && GRID.test(g) && g !== 'RR73' ? g : '', what };
  }
  if (t.length < 2 || t.length > 3) return { kind: 'other', text };
  const [to, from, x = ''] = t;
  if (!/[0-9]/.test(bareCall(to)) && !to.startsWith('<')) return { kind: 'other', text };
  const m = { kind: 'std', to, from };
  if (x === '') return m;
  if (x === 'RR73') m.rr73 = true;
  else if (x === 'RRR') m.roger = true;
  else if (x === '73') m.s73 = true;
  else if (R_REPORT.test(x)) m.rReport = Number(x.slice(1));
  else if (REPORT.test(x)) m.report = Number(x);
  else if (GRID.test(x)) m.grid = x;
  else return { kind: 'other', text };
  return m;
}

// The six messages for a QSO with dx. tx5: free text typed for Tx5 instead of "DX ME 73" ('' for that).
export function messages({ me, myGrid, dx, rptSent, tx5 = '' }) {
  const g = grid4(myGrid), r = fmtReport(rptSent ?? -10);
  const both = `${dx || 'DX'} ${me}`;
  return {
    1: g ? `${both} ${g}` : both,
    2: `${both} ${r}`,
    3: `${both} R${r}`,
    4: `${both} RR73`,
    5: String(tx5).toUpperCase().trim().replace(/\s+/g, ' ') || `${both} 73`,
    6: g ? `CQ ${me} ${g}` : `CQ ${me}`,
  };
}

// A QSO: { dx, dxGrid, rptSent, reportSent (it went out: keep it), rptRcvd, next (1-6), timeOn, logged,
// done, tx5 (free text typed for Tx5, '' for the standard 73) }. A new QSO starts with the standard
// Tx5, as WSJT-X regenerates its messages for each new station; the typed text stays for this one.
export function newQso(fields = {}) {
  return { dx: '', dxGrid: '', rptSent: null, reportSent: false, rptRcvd: null, next: 6, timeOn: 0, logged: false, done: false, tx5: '', ...fields };
}

// Answer a line clicked in the band activity list (WSJT-X's double-click): returns the QSO to
// start, or null if the line isn't one to answer. snr: how we heard it, for our report.
export function answer(msg, { me, snr, now }) {
  const m = typeof msg === 'string' ? parse(msg) : msg;
  if (m.kind === 'cq') {
    if (sameCall(m.from, me)) return null;
    return newQso({ dx: bareCall(m.from), dxGrid: m.grid, rptSent: snr, next: 1, timeOn: now });
  }
  if (m.kind !== 'std' || sameCall(m.from, me)) return null;
  const q = newQso({ dx: bareCall(m.from), rptSent: snr, timeOn: now, next: 1 });
  if (sameCall(m.to, me)) return step(q, m, { me, snr, now }).qso;
  return q;   // someone else's QSO: call them with Tx1
}

// A message heard while in a QSO (or calling CQ). Returns { qso, changed }: changed if it was
// from our DX to us, and qso.next is then the message to send next. Messages from anyone else
// change nothing, except that while calling CQ the first station to answer becomes the DX.
export function step(q, msg, { me, snr, now }) {
  const m = typeof msg === 'string' ? parse(msg) : msg;
  const same = { qso: q, changed: false };
  if (m.kind !== 'std' || !sameCall(m.to, me)) return same;
  const from = bareCall(m.from);
  let qso = { ...q, done: false };
  if (!qso.dx || (qso.next === 6 && !sameCall(qso.dx, from))) {
    qso = newQso({ dx: from, timeOn: now, next: 2 });   // an answer to our CQ
  } else if (!sameCall(qso.dx, from)) {
    return same;
  }
  // Our report is how we hear them now, until we've sent it.
  if (snr != null && !qso.reportSent) qso.rptSent = snr;
  if (m.grid) { qso.dxGrid = m.grid; qso.next = 2; }
  if (m.report != null) { qso.rptRcvd = m.report; qso.next = 3; }
  if (m.rReport != null) { qso.rptRcvd = m.rReport; qso.next = 4; }
  if (m.rr73 || m.roger) qso.next = 5;
  if (m.s73) {
    // They're done. If we've sent RR73 or 73, so are we; otherwise answer with 73.
    if (q.done || qso.next >= 4) qso.done = q.done || qso.logged;
    if (!qso.done) qso.next = 5;
  }
  qso.timeOn ||= now;
  return { qso, changed: true };
}

// After we sent message n. RR73 (Tx4) or 73 (Tx5, whether the standard 73 or free text) ends the QSO: stop transmitting, and log it the
// first time, if we have their report (log: true). If they didn't hear it they'll repeat theirs,
// and step() sends it again.
export function sent(q, n) {
  if (n === 2 || n === 3) return { qso: { ...q, reportSent: true }, log: false };
  if (n !== 4 && n !== 5) return { qso: q, log: false };
  const log = !q.logged && q.rptRcvd != null;
  return { qso: { ...q, done: true, logged: q.logged || log }, log };
}
