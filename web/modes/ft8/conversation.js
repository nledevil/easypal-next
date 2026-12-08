// The QSO in progress, as a conversation (WSJT-X's "Rx Frequency" pane): the lines that belong to
// it, in time order, beside the band activity list that has every decode. Pure functions, no page.
//
// What belongs:
//   - every message we send (Tx1-Tx6, and CQ);
//   - every message to us, from anyone (answers to our CQ, a station calling us mid-QSO);
//   - every message from the station we're working (the DX), to us or to anyone else, CQs too,
//     so a DX who goes on to work someone else, or calls CQ again, shows here.
// Free text and other messages with no "from" call can't be placed (but JT65's shorthand ones are the DX's) and are left to band activity.
//
// A conversation is { gen, lines }: gen counts QSOs, and each line keeps the gen it was added in,
// so earlier QSOs can be shown dimmed after a separator. Lines: { t (ms, the period's start),
// snr (null for ours), text, mine, why ('mine' | 'to-me' | 'from-dx'), gen }.
import { parse, sameCall, bareCall } from './qso.js';

export const MAX_LINES = 30;

export const emptyConversation = (gen = 0) => ({ gen, lines: [] });

// Why a received message belongs to the conversation, or null. m: from parse().
export function belongs(m, { me, dx }) {
  if (m.kind === 'std' && me && sameCall(m.to, me) && !sameCall(m.from, me)) return 'to-me';
  if ((m.kind === 'std' || m.kind === 'cq') && dx && sameCall(m.from, dx)) return 'from-dx';
  if (m.kind === 'short' && dx) return 'from-dx';   // JT65 RO/RRR/73: heard on the DX's frequency only
  return null;
}

// A line added in time order within its QSO (a decode can arrive just after our next transmission
// starts), once only, keeping the last max lines. Lines stay in order of QSO, then time.
export function addLine(conv, line, max = MAX_LINES) {
  const l = { ...line, gen: conv.gen };
  const same = (x) => x.t === l.t && x.text === l.text && x.mine === l.mine;
  const dup = conv.lines.find(same);
  if (dup?.gen === conv.gen) return conv;
  // Already there from an earlier QSO (a call to us, clicked to answer it): it moves to this one.
  const lines = conv.lines.filter((x) => !same(x));
  let i = lines.length;
  while (i > 0 && lines[i - 1].gen === l.gen && lines[i - 1].t > l.t) i--;
  lines.splice(i, 0, l);
  return { ...conv, lines: lines.slice(-max) };
}

// A decode d ({ msg, snr }) heard in the period starting at t.
export function addDecode(conv, d, { t, me, dx }, max) {
  const why = belongs(parse(d.msg), { me, dx });
  return why ? addLine(conv, { t, snr: d.snr, text: d.msg, mine: false, why }, max) : conv;
}

// A message we sent in the period starting at t.
export const addSent = (conv, { t, text }, max) => addLine(conv, { t, snr: null, text, mine: true, why: 'mine' }, max);

// Does going from QSO prev to next start a new conversation? Yes for a new station, or for calling
// CQ after a QSO; no while the same QSO moves on, or when an answer to our CQ gives it its DX.
// The same station again after the QSO with it ended (clicking its next CQ) is a new one too.
export function startsConversation(prev, next) {
  if (!next) return false;
  if (!prev) return true;
  const a = bareCall(prev.dx), b = bareCall(next.dx);
  if (a !== b) return !!a;
  return !!prev.done && next.timeOn !== prev.timeOn;
}

// The conversation after setQso(next): a new one starts after the old lines (kept, shown dimmed);
// no QSO at all (FT8 and FT4 switched) empties it.
export function followQso(conv, prev, next) {
  if (!next) return emptyConversation(conv.gen + 1);
  return startsConversation(prev, next) ? { ...conv, gen: conv.gen + 1 } : conv;
}
