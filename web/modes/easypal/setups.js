// The TX settings as one line (EasyPal shows "Mode B · 2.4 · HI · 16-QAM" beside TRANSMIT), and
// three saved setups (EasyPal's Save as Profile 1-3 / Restore 1-3). No browser APIs, so the
// tests run in Node; setups-panel.js puts them on the page.

// What a setup holds: how the picture is prepared and how it is sent. Hybrid is left out: it
// depends on the server set up in Station setup, not on the path.
export const SETUP_KEYS = ['picFormat', 'picMaxSide', 'picTargetKb', 'mode', 'qam', 'bandwidth', 'interleave', 'reedSolomon', 'overlayOn'];
export const SLOTS = 3;
export const NAME_MAX = 16;

const FORMAT = { jp2: 'JPEG 2000', jpeg: 'JPEG', raw: 'File unchanged' };
const MODE = ['A', 'B', 'E'];
const QAM = [4, 16, 64];
const BANDWIDTH = ['2.3 kHz', '2.5 kHz'];
const INTERLEAVE = ['Long', 'Short'];

const side = (s) => (Number(s.picMaxSide) ? `${s.picMaxSide} px` : 'full size');
const rs = (s) => (s.reedSolomon ? `RS${s.reedSolomon}` : 'no RS');
const picture = (s) => s.picFormat !== 'raw';

// "JPEG 2000 · 640 px · 15 KB · B · 16-QAM · 2.5 kHz · Short · no RS". A hybrid send goes
// by FTP with a fixed mode E, 4-QAM announcement, so the radio settings are left out.
export function txSummary(s) {
  const parts = [FORMAT[s.picFormat] ?? s.picFormat];
  if (picture(s)) parts.push(side(s), `${s.picTargetKb} KB`);
  if (picture(s) && s.overlayOn) parts.push('with text');
  if (s.txHybrid) return ['Hybrid (by FTP)', ...parts].join(' · ');
  parts.push(MODE[s.mode], `${QAM[s.qam]}-QAM`, BANDWIDTH[s.bandwidth], INTERLEAVE[s.interleave], rs(s));
  return parts.join(' · ');
}

// The same in words, one setting a line, for tooltips.
export function txDescription(s) {
  const lines = [`Format: ${FORMAT[s.picFormat] ?? s.picFormat}`];
  if (picture(s)) lines.push(`Largest side: ${side(s)}`, `Target size: ${s.picTargetKb} KB`, `Text on the picture: ${s.overlayOn ? 'on' : 'off'}`);
  lines.push(`Mode ${MODE[s.mode]}, ${QAM[s.qam]}-QAM, ${BANDWIDTH[s.bandwidth]}`, `Interleave: ${INTERLEAVE[s.interleave]}`,
    `Error correction: ${s.reedSolomon ? `RS${s.reedSolomon}` : 'off'}`);
  return lines.join('\n');
}

// A slot's contents, from the current settings: { name, values }.
export function takeSetup(settings, name = '') {
  return { name: cleanName(name), values: Object.fromEntries(SETUP_KEYS.map((k) => [k, settings[k]])) };
}

// The settings a slot changes: only known keys, so a slot saved by an older version can't set
// anything else.
export function setupChanges(slot) {
  const v = slot?.values ?? {};
  return Object.fromEntries(SETUP_KEYS.filter((k) => k in v).map((k) => [k, v[k]]));
}

export const cleanName = (name) => String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
export const slotLabel = (slot, i) => slot?.name || `Setup ${i + 1}`;

// Whether the current settings are what the slot holds (its button is shown as in use).
export const isCurrent = (slot, settings) => !!slot && SETUP_KEYS.every((k) => !(k in slot.values) || slot.values[k] === settings[k]);

// The slots list, with one slot replaced: a new array, so save() sees a change.
export function withSlot(slots, i, slot) {
  const out = Array.from({ length: SLOTS }, (_, j) => slots?.[j] ?? null);
  out[i] = slot;
  return out;
}
