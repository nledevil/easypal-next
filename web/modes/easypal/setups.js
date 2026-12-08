// The TX settings as one line (EasyPal shows "Mode B · 2.4 · HI · 16-QAM" beside TRANSMIT), and
// three saved setups (EasyPal's Save as Profile 1-3 / Restore 1-3). No browser APIs, so the
// tests run in Node; setups-panel.js puts them on the page.

import { translate } from '../../i18n-core.js';

// What a setup holds: how the picture is prepared and how it is sent. Hybrid is left out: it
// depends on the server set up in Station setup, not on the path.
export const SETUP_KEYS = ['picFormat', 'picMaxSide', 'picTargetKb', 'mode', 'qam', 'bandwidth', 'interleave', 'reedSolomon', 'overlayOn'];
export const SLOTS = 3;
export const NAME_MAX = 16;

const FORMAT = { jp2: 'JPEG 2000', jpeg: 'JPEG' };   // and raw: 'File unchanged', below (words, translated)
const MODE = ['A', 'B', 'E'];
const QAM = [4, 16, 64];
const BANDWIDTH = ['2.3 kHz', '2.5 kHz'];
const INTERLEAVE = ['Long', 'Short'];

const picture = (s) => s.picFormat !== 'raw';
const english = (text, values) => translate(null, text, values);

// "JPEG 2000 · 640 px · 15 KB · B · 16-QAM · 2.5 kHz · Short · no RS", as its parts: each is put in
// its own text node (setText), so the words in it ("full size", "no RS") are translated on the page.
// A hybrid send goes by FTP with a fixed mode E, 4-QAM announcement, so the radio settings are left out.
export function txSummaryParts(s) {
  const pic = picture(s);
  return [
    s.txHybrid && 'Hybrid (by FTP)',
    pic ? FORMAT[s.picFormat] ?? s.picFormat : 'File unchanged',
    pic && (Number(s.picMaxSide) ? `${s.picMaxSide} px` : 'full size'),
    pic && `${s.picTargetKb} KB`,
    pic && s.overlayOn && 'with text',
    ...(s.txHybrid ? [] : [MODE[s.mode], `${QAM[s.qam]}-QAM`, BANDWIDTH[s.bandwidth], INTERLEAVE[s.interleave], s.reedSolomon ? `RS${s.reedSolomon}` : 'no RS']),
  ].filter((p) => typeof p === 'string' && p);
}
export const txSummary = (s) => txSummaryParts(s).join(' · ');

// The same in words, one setting a line, for tooltips. t: the page's t() (i18n.js) for the language
// shown (a tooltip is one string, so the panel sets it again when the language changes); English
// by default. Each line is a whole sentence for each value.
export function txDescription(s, t = english) {
  const pic = picture(s);
  const lines = [pic ? t('Format: {1}', [FORMAT[s.picFormat] ?? s.picFormat]) : t('Format: file unchanged')];
  if (pic) {
    lines.push(Number(s.picMaxSide) ? t('Largest side: {1} px', [s.picMaxSide]) : t('Largest side: full size'),
      t('Target size: {1} KB', [s.picTargetKb]), s.overlayOn ? t('Text on the picture: on') : t('Text on the picture: off'));
  }
  lines.push(t('Mode {1}, {2}-QAM, {3}', [MODE[s.mode], QAM[s.qam], BANDWIDTH[s.bandwidth]]),
    s.interleave === 0 ? t('Interleave: long') : t('Interleave: short'),
    s.reedSolomon ? t('Error correction: RS{1}', [s.reedSolomon]) : t('Error correction: off'));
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
