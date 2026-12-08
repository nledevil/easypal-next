// Printing (EasyPal's "Print Picture"): a received picture, one to a page and sized to it, with a
// caption, or the station log as a table. The page to print is built in a hidden iframe, so
// nothing else on the page is printed. The printed page is a document of its own, which the
// page's translator never sees: its words go through t(), in the language shown when printing.
import { formatFrequency } from './cat.js';
import { escapeHtml } from './webpage-core.js';
import { t } from './i18n.js';

const lang = () => escapeHtml(document.documentElement.lang || 'en');

const utc = (t) => new Date(t).toISOString().slice(0, 19).replace('T', ' ') + ' UTC';

function printHtml(html) {
  return new Promise((resolve) => {
    const frame = Object.assign(document.createElement('iframe'), { title: 'Print' });
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
    frame.srcdoc = html;
    frame.onload = async () => {
      const win = frame.contentWindow;
      await Promise.all([...win.document.images].map((img) => img.decode().catch(() => {})));
      // The frame goes once the print dialog has closed (print() blocks in most browsers; not in all).
      const done = () => { frame.remove(); resolve(); };
      win.addEventListener('afterprint', () => setTimeout(done, 0), { once: true });
      win.focus();
      win.print();
      setTimeout(() => { if (frame.isConnected) done(); }, 60000);
    };
    document.body.append(frame);
  });
}

// The caption: file name, sender, mode, UTC time and frequency, as known.
export function pictureCaption({ name, callsign, mode, time, freqHz }) {
  return [name, callsign ? `de ${callsign}` : '', mode || '', time ? utc(time) : '', freqHz ? formatFrequency(freqHz) : ''].filter(Boolean).join(' · ');
}

// src: a URL the page can load (a blob: or data: URL).
export function printPicture(src, info) {
  return printHtml(`<!DOCTYPE html><html lang="${lang()}"><head><meta charset="utf-8"><title>${escapeHtml(info.name || t('Picture'))}</title><style>
@page { margin: 12mm; }
html, body { margin: 0; height: 100%; }
body { display: flex; flex-direction: column; align-items: center; justify-content: center; font: 11pt system-ui, sans-serif; }
img { max-width: 100%; max-height: calc(100vh - 3em); object-fit: contain; }
p { margin: 0.6em 0 0; text-align: center; }
</style></head><body><img src="${escapeHtml(src)}" alt=""><p>${escapeHtml(pictureCaption(info))}</p></body></html>`);
}

// A canvas (SSTV's picture as it is received).
export async function printCanvas(canvas, info) {
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  const url = URL.createObjectURL(blob);
  try { await printPicture(url, info); } finally { URL.revokeObjectURL(url); }
}

// The station log, newest first: rows [{ time, dir, station, what, snr, freq }] (log.js).
export function printLog(rows, { callsign = '' } = {}) {
  const cell = (s) => `<td>${escapeHtml(s)}</td>`;
  const body = rows.map((r) => `<tr>${cell(new Date(r.time).toISOString().slice(0, 19).replace('T', ' '))}${cell(r.dir)}${cell(r.station)}${cell(r.what)}${cell(r.snr)}${cell(r.freq)}</tr>`).join('\n');
  const printed = utc(Date.now());
  const heading = escapeHtml(callsign ? t('Station log · {1} · printed {2}', [callsign, printed]) : t('Station log · printed {1}', [printed]));
  return printHtml(`<!DOCTYPE html><html lang="${lang()}"><head><meta charset="utf-8"><title>${escapeHtml(t('Station log'))}</title><style>
@page { margin: 12mm; }
body { font: 9pt system-ui, sans-serif; margin: 0; }
h1 { font-size: 13pt; margin: 0 0 6px; }
table { border-collapse: collapse; width: 100%; }
th, td { border-bottom: 1px solid #bbb; padding: 2px 6px; text-align: left; vertical-align: top; }
thead { display: table-header-group; } tr { break-inside: avoid; }
</style></head><body><h1>${heading}</h1>
<table><thead><tr><th>UTC</th><th></th><th>${escapeHtml(t('Station'))}</th><th>${escapeHtml(t('What'))}</th><th>SNR</th><th>${escapeHtml(t('Frequency'))}</th></tr></thead><tbody>
${body}
</tbody></table></body></html>`);
}
