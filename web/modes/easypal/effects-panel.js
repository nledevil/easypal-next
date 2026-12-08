// The Effects dialog for the picture under Transmit (EasyPal's "Color Adjust" and "Effects" on
// the TX picture): sliders and switches with a live preview. The effects are applied when the
// picture is prepared (picture.js renderPicture, before compression). As in EasyPal, where they
// changed the picture itself, they belong to that picture: a new picture starts plain, and they
// are not saved.
import { plainFx, isPlain, describeFx } from '../../picture-effects.js';
import { renderPicture, isPicture } from '../../picture.js';
import { settings } from '../../settings.js';
import { $ } from '../../ui.js';

let fx = plainFx();
let onChange = () => {};
let overlay = () => null;
let bitmap = null;            // the TX picture, decoded once while the dialog is open
let bitmapFile = null;

// The effects for preparePicture: null when there are none.
export const txEffects = () => (isPlain(fx) ? null : fx);

const inputs = () => [...$('fx-dialog').querySelectorAll('[data-fx]')];
const get = (key) => key.split('.').reduce((o, k) => o[k], fx);
function set(key, v) {
  const path = key.split('.'), last = path.pop();
  path.reduce((o, k) => o[k], fx)[last] = v;
}

function showValues() {
  for (const el of inputs()) {
    const v = get(el.dataset.fx);
    if (el.type === 'checkbox') el.checked = !!v;
    else el.value = v;
    const out = $('fx-dialog').querySelector(`[data-fx-out="${el.dataset.fx}"]`);
    const key = el.dataset.fx;
    if (out) {
      out.value = key === 'gamma' ? Number(v).toFixed(2) : key === 'sharpen' ? String(v)
        : (v > 0 ? '+' : '') + v + (key === 'hue' ? '°' : '');
    }
  }
  const what = describeFx(fx);
  $('fx-open').classList.toggle('on', !!what);
  $('fx-open').textContent = what ? 'Effects on…' : 'Effects…';
}

function showNote() {
  $('fx-note').textContent = settings.picFormat === 'raw'
    ? 'The format under Transmit is "Send file unchanged": effects only apply to pictures sent as JPEG 2000 or JPEG.'
    : describeFx(fx) || 'No effects.';
}

// The preview: the picture as it will be sent, small, redrawn at most once a frame.
let drawQueued = false;
function drawPreview() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => {
    drawQueued = false;
    const c = $('fx-preview');
    if (!bitmap) return;
    const pic = renderPicture(bitmap, { maxSide: 480, effects: fx, overlay: overlay() });
    c.width = pic.width;
    c.height = pic.height;
    c.getContext('2d').drawImage(pic, 0, 0);
  });
}

function changed() {
  showValues();
  showNote();
  drawPreview();
  onChange();
}

// Back to the picture as it was. quiet: a new picture (no re-prepare: that is happening anyway).
export function resetEffects(quiet = false) {
  fx = plainFx();
  showValues();
  if (!quiet) changed();
}

async function open() {
  const file = $('tx-file').files[0];
  if (!file || !isPicture(file)) return;
  showValues();
  showNote();
  $('fx-dialog').showModal();
  if (bitmapFile !== file) {
    bitmap?.close();
    bitmap = null;
    bitmapFile = file;
    try { bitmap = await createImageBitmap(file); } catch { /* not a picture the browser reads */ }
  }
  drawPreview();
}

// hooks: { onChange() (re-prepare the picture), overlay() (text on the picture, or null) }
export function initEffects(hooks) {
  ({ onChange, overlay } = hooks);
  for (const el of inputs()) {
    el.addEventListener('input', () => {
      const key = el.dataset.fx;
      let v = el.type === 'checkbox' ? el.checked : Number(el.value);
      if (key.startsWith('crop.')) v = Math.max(0, Math.min(45, Math.round(v) || 0));
      set(key, v);
      changed();
    });
  }
  const turn = (by) => { fx.rotate = (((fx.rotate || 0) + by) % 360 + 360) % 360; changed(); };
  $('fx-left').onclick = () => turn(-90);
  $('fx-right').onclick = () => turn(90);
  $('fx-reset').onclick = () => resetEffects();
  $('fx-open').onclick = open;
  // A new picture under Transmit: plain again, as in EasyPal.
  $('tx-file').addEventListener('change', () => {
    bitmap?.close();
    bitmap = null;
    bitmapFile = null;
    resetEffects(true);
  });
  showValues();
}
