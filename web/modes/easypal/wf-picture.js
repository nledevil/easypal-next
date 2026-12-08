// A picture in the waterfall (EasyPal's "Show Pic in Waterfall", and "Send in WFall as picture"
// before a picture): the picture's brightness drawn on every waterfall tuned to us, as the
// waterfall text draws text. The audio comes from ops.js (waterfallPicturePcm, the waterfall
// text's synthesis); this is the Transmit panel's "Picture in the waterfall" fold and WF pic button.
import { settings, onSettingsChange } from '../../settings.js';
import { SAMPLE_RATE } from '../../audio.js';
import { waterfallPicturePcm, wfPicturePlan, pictureGrid } from '../../ops.js';
import { sendAudio } from '../../transmit.js';
import { $, setStatus, fmtTime } from '../../ui.js';

let txPicture = () => null;   // the prepared TX picture as a blob (its preview), or null
const GAP = 0.5;              // seconds between the waterfall picture and the HamDRM picture

const opts = () => ({ widthHz: settings.wfPicWidth, lines: settings.wfPicLines, seconds: settings.wfPicSeconds });
export const wfPictureSeconds = () => settings.wfPicLines * Math.round((settings.wfPicSeconds / settings.wfPicLines) * SAMPLE_RATE) / SAMPLE_RATE;

// A picture (Blob or File) -> its pixels, at most 400 px a side (the grid is far smaller), on white.
async function pixels(blob) {
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, 400 / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * k)), h = Math.max(1, Math.round(bmp.height * k));
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, w, h);
  g.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  return { rgba: g.getImageData(0, 0, w, h).data, width: w, height: h };
}

// Int16 audio drawing the picture with the current settings.
export async function wfPicturePcm(blob) {
  const p = await pixels(blob);
  return waterfallPicturePcm(p.rgba, p.width, p.height, opts());
}

// The audio before a HamDRM picture, when "draw it in the waterfall first" is on: [pcm, gap]
// to go in front, or null.
export async function wfPictureBefore(pic) {
  if (!settings.wfPicBefore || !pic?.width || pic.hybrid || !pic.previewBlob) return null;
  return wfPicturePcm(pic.previewBlob);
}
// The seconds it adds, for the Transmit panel's summary: a phrase in a list (for setText).
export function wfPictureExtra(pic) {
  return [settings.wfPicBefore && pic?.width && !pic.hybrid ? `, after ${fmtTime(GAP + wfPictureSeconds())} of waterfall picture` : ''];
}
export const WF_PIC_GAP = GAP;

const source = () => ($('wfpic-source').value === 'file' ? $('wfpic-file').files[0] || null : txPicture());
const sourceName = () => ($('wfpic-source').value === 'file' ? $('wfpic-file').files[0]?.name.replace(/\.[^.]*$/, '') : 'TX picture');

// The fold's line, preview and summary.
let showSeq = 0;
export async function showWfPicture() {
  const seq = ++showSeq;
  const plan = wfPicturePlan(opts());
  const secs = wfPictureSeconds();
  $('wfpic-line').textContent = settings.wfPicBefore ? `(${settings.wfPicWidth} Hz, ${settings.wfPicLines} lines, ${fmtTime(secs)}, before each picture)`
    : `(${settings.wfPicWidth} Hz, ${settings.wfPicLines} lines, ${fmtTime(secs)})`;
  $('wfpic-summary').textContent = `${plan.cols} columns from ${Math.round(plan.loHz)} to ${Math.round(plan.hiHz)} Hz, a line each ${Math.round(plan.rowSeconds * 1000)} ms. Brighter is louder; black is silent.`;
  const c = $('wfpic-preview'), g = c.getContext('2d');
  const blob = source();
  c.width = plan.cols;
  c.height = settings.wfPicLines;
  g.fillStyle = '#000';
  g.fillRect(0, 0, c.width, c.height);
  if (!blob) return;
  let p;
  try { p = await pixels(blob); } catch { return; }
  if (seq !== showSeq) return;
  const grid = pictureGrid(p.rgba, p.width, p.height, plan.cols, settings.wfPicLines);
  const img = g.createImageData(plan.cols, settings.wfPicLines);
  grid.data.forEach((b, i) => {
    const v = b < 1 / 32 ? 0 : Math.round(b * 255);   // black is left out of the waterfall
    img.data.set([v, v, v, 255], i * 4);
  });
  g.putImageData(img, 0, 0);
}

async function send() {
  const blob = source();
  if (!blob) {
    setStatus('tx-status', $('wfpic-source').value === 'file'
      ? 'Choose a picture file under "Picture in the waterfall" first.'
      : 'Choose a picture under Transmit first (or a picture file under "Picture in the waterfall").', 'bad');
    $('wfpic-panel').open = true;
    return;
  }
  let pcm;
  try { pcm = await wfPicturePcm(blob); } catch (err) { setStatus('tx-status', `Could not read the picture: ${err.message}`, 'bad'); return; }
  const name = sourceName() || 'picture';
  sendAudio({ pcm, seconds: pcm.length / SAMPLE_RATE, name: `waterfall picture (${name})`, logName: name, kind: 'wfpic', noId: true,
    mode: `${settings.wfPicWidth} Hz, ${settings.wfPicLines} lines` });
}

// getTxPicture() -> the prepared TX picture's blob, or null
export function initWfPicture(getTxPicture) {
  txPicture = getTxPicture;
  $('wfpic-send').onclick = send;
  $('wfpic-source').onchange = () => { $('wfpic-file-row').hidden = $('wfpic-source').value !== 'file'; showWfPicture(); };
  $('wfpic-file').onchange = showWfPicture;
  onSettingsChange((changes) => { if (Object.keys(changes).some((k) => k.startsWith('wfPic'))) showWfPicture(); });
  showWfPicture();
}
