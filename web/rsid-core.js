// RSID (fldigi's Reed-Solomon mode identifier) as the page uses it, and the Node test too: which of
// our modes and submodes each of fldigi's RSID codes names, the code our transmission sends, and
// the RSID's audio put ahead of an over. fldigi's rsid.cxx does the sending and the hearing
// (../modem/modes/rsid, compiled to wasm/rsid.mjs; rsid-worker.js runs it).
//
// An RSID is 15 tones 10.8 Hz apart (172 Hz wide), each 93 ms, 1.4 s in all, sent at the start of
// an over at the mode's frequency. It names the mode and, for most, the submode: a station that
// hears it can switch to the mode and tune there. Some modes need two codes (fldigi's second set,
// after an ESCAPE code: MFSK64, THOR 25 x4 and others): 3.2 s then.
import { joinPcm } from './ops.js';

export const PCM_SCALE = 29000;   // peak of the transmitted audio, as the modes'

// fldigi's name for each RSID (its tag in rsid_defs.cxx) -> { mode, submode, fec?, label }: the
// mode of ours (MODES in app.js) and its submode as that mode's tuneTo() takes it.
const KNOWN = new Map();
const add = (name, mode, submode, label, extra = {}) => KNOWN.set(name, { mode, submode, label, ...extra });
add('BPSK31', 'psk', 'psk31', 'PSK31');
add('BPSK63', 'psk', 'psk63', 'PSK63');
add('BPSK125', 'psk', 'psk125', 'PSK125');
add('RTTY_45', 'rtty', '45.45/170', 'RTTY 45.45/170');
add('RTTY_50', 'rtty', '50/170', 'RTTY 50/170');
for (const n of ['MFSK8', 'MFSK16', 'MFSK32', 'MFSK11', 'MFSK22', 'MFSK31', 'MFSK64', 'MFSK128', 'MFSK64L', 'MFSK128L']) add(n, 'mfsk', n, n);
// fldigi's Olivia and Contestia codes (not every tones/bandwidth pair has one)
const OLIVIA = { OLIVIA: ['4/125', '4/250', '4/500', '4/1000', '4/2000', '8/125', '8/250', '8/500', '8/1000', '8/2000', '16/500', '16/1000', '16/2000', '32/1000', '32/2000', '64/2000'],
  CONTESTIA: ['4/125', '4/250', '4/500', '4/1000', '4/2000', '8/125', '8/250', '8/500', '8/1000', '8/2000', '16/250', '16/500', '16/1000', '16/2000', '32/1000', '32/2000', '64/500', '64/1000', '64/2000'] };
for (const [fam, list] of Object.entries(OLIVIA)) {
  for (const tb of list) {
    const [t, bw] = tb.split('/');
    add(`${fam}_${t}_${bw}`, 'olivia', `${fam.toLowerCase()}-${t}-${bw}`, `${fam === 'OLIVIA' ? 'Olivia' : 'Contestia'} ${tb}`);
  }
}
for (const n of [4, 5, 8, 11, 16, 22]) add(`THOR_${n}`, 'thor', `thor-${n}`, `THOR ${n}`);
for (const [tag, id, label] of [['THOR25x4', 'thor-25x4', 'THOR 25 x4'], ['THOR50x1', 'thor-50x1', 'THOR 50 x1'], ['THOR50x2', 'thor-50x2', 'THOR 50 x2'],
  ['THOR100', 'thor-100', 'THOR 100'], ['THOR25', 'thor-25', 'THOR 25'], ['THOR32', 'thor-32', 'THOR 32'], ['THOR44', 'thor-44', 'THOR 44'],
  ['THOR56', 'thor-56', 'THOR 56'], ['THOR_MICRO', 'thor-micro', 'THOR Micro']]) add(tag, 'thor', id, label);
for (const n of [4, 5, 8, 11, 16, 22]) {
  add(`DOMINOEX_${n}`, 'thor', `dominoex-${n}`, `DominoEX ${n}`, { fec: false });
  add(`DOMINOEX_${n}_FEC`, 'thor', `dominoex-${n}`, `DominoEX ${n} FEC`, { fec: true });
}
add('DOMINOEX_44', 'thor', 'dominoex-44', 'DominoEX 44');
add('DOMINOEX_88', 'thor', 'dominoex-88', 'DominoEX 88');
add('DOMINOEX_MICRO', 'thor', 'dominoex-micro', 'DominoEX Micro');
for (const bw of [500, 1000, 2000]) {
  add(`MT63_${bw}_ST`, 'mt63', `${bw}S`, `MT63-${bw}S`);
  add(`MT63_${bw}_LG`, 'mt63', `${bw}L`, `MT63-${bw}L`);
}
add('FELD_HELL', 'hell', 'feld', 'Feld Hell');
add('HELL_80', 'hell', 'hell80', 'Hell 80');
add('FM_HELL_105', 'hell', 'fsk105', 'FSK Hell-105');
add('FM_HELL_245', 'hell', 'fsk245', 'FSK Hell-245');
add('CW', 'cw', null, 'CW');
// fldigi's one IFKP code names no speed (fldigi keeps IFKP's speed as a setting): the FSQ tab keeps
// the speed it has, or 1.0. FSQ itself has no RSID.
add('IFKP', 'fsq', 'ifkp', 'IFKP');
// fldigi has codes for these but not the modes (it reports them by name, with no frequency):
// the page has them, so it can switch to them.
add('SSTV', 'sstv', null, 'SSTV');
add('FAX', 'wefax', 'fax', 'Weather fax');

// What an RSID heard means here: { name, label, hz (rounded, or null), mode, submode, fec } for one
// of our modes; mode null for one we don't have (label: fldigi's name, spaced out).
export function heardRsid({ name, hz }) {
  const k = KNOWN.get(name);
  const at = Number.isFinite(hz) ? Math.round(hz) : null;
  if (!k) return { name, label: name.replace(/_/g, ' '), hz: at, mode: null, submode: null };
  return { name, label: k.label, hz: at, mode: k.mode, submode: k.submode, ...('fec' in k ? { fec: k.fec } : {}) };
}

// The RSID our mode sends (fldigi's name), from the mode id and its tuning() ({ submode, hz, fec }),
// as fldigi's cRsId::assigned() picks it; null when fldigi has none for it (RTTY at 85, 425 or 850
// Hz shift, MFSK4, Slow Hell, Hell X5 and X9, FSQ) or for a mode that isn't a keyboard mode.
export function rsidFor(mode, tuning = {}) {
  const { submode, fec } = tuning;
  if (mode === 'cw') return 'CW';
  if (mode === 'fsq') return /^ifkp/.test(submode) ? 'IFKP' : null;
  if (mode === 'thor' && /^dominoex-(4|5|8|11|16|22)$/.test(submode)) return `DOMINOEX_${submode.slice(9)}${fec ? '_FEC' : ''}`;
  for (const [name, k] of KNOWN) {
    if (k.mode === mode && k.submode === submode && !k.fec && mode !== 'sstv' && mode !== 'wefax') return name;
  }
  return null;
}

// The modes' tuning of RTTY's settings: '45.45/170' <-> { baud, shift }.
export const rttySubmode = (baud, shift) => `${baud}/${shift}`;
export function parseRtty(submode) {
  const [baud, shift] = String(submode).split('/').map(Number);
  return { baud, shift };
}

// fldigi's RSID audio (Float32Array, 48 kHz, peak 1) as the transmitter's Int16 samples.
export function rsidPcm(audio) {
  const pcm = new Int16Array(audio.length);
  for (let i = 0; i < audio.length; i++) pcm[i] = Math.round(Math.max(-1, Math.min(1, audio[i])) * PCM_SCALE);
  return pcm;
}

// An over's first piece ({ pcm, lead, ... } from a keyboard mode's encoder) with the RSID ahead of
// it. fldigi's RSID ends in 5 symbols (0.46 s) of silence before the mode starts, so no gap.
// lead: the samples before the text starts (the echo times the text from there).
export function withRsid(rsid, piece) {
  if (!rsid?.length || !piece) return piece;
  return { ...piece, pcm: joinPcm([rsid, piece.pcm], 0), lead: (piece.lead || 0) + rsid.length };
}
