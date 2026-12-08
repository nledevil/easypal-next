// Pictures in the MFSK and THOR panels, as fldigi sends them: received ones drawn in the received
// pane as they come and saved to the Received gallery; "Picture…" beside the TX buttons picks one
// to send (fldigi's sizes, colour or grey, MFSK's speed). The modems do the work in their workers
// (fldigi's mfsk.cxx and thor.cxx: a picture's header in the text starts one); pictures-core.js
// has the parts with no page.
//
// keyboardPictures(kb, spec): kb is the panel (./panel.js keyboardMode()), spec:
//   label()          the submode's name ("MFSK16", "THOR16"): the gallery's mode and file names
//   canSend()        whether the submode sends pictures (fldigi's CAP_IMG), and whyNot() if not
//   speeds           MFSK's speeds (pictures-core.js MFSK_SPEEDS), or none
//   airtime({ w, h, color, spp })   seconds on the air
//   hz()             the audio frequency to send on; tuning() the RSID's (as the panel's)
// Returns { heard(text), show(pic), refresh(), stop() }: the text heard (for the sender's call), a
// picture's new rows from the worker (PictureFeed), the submode changed, and the mode left.
import { settings } from '../../settings.js';
import { currentFrequency } from '../../ptt.js';
import { SAMPLE_RATE } from '../../audio.js';
import { sendAudio, transmitting, stopTransmitting, onTxChange, waterfallTextPcm } from '../../transmit.js';
import { morsePcm, joinPcm } from '../../ops.js';
import { log } from '../../log.js';
import { fmtTime, openSetup, flash, setText } from '../../ui.js';
import { rsidAhead } from '../../rsid.js';
import { withRsid } from '../../rsid-core.js';
import { addToGallery, addGalleryLink, IMAGE_TYPES } from '../../gallery.js';
import { fileFromReceived } from '../easypal/resend.js';
import { PICTURE_SIZES, sizeLabel, rgbOf, pictureName, senderCall } from './pictures-core.js';

const ID_GAP = 0.5;            // seconds between the waterfall text or CW ID and the picture
const PIECE = 60 * SAMPLE_RATE;   // audio asked of the worker at a time while it goes out

export function keyboardPictures(kb, spec) {
  const id = kb.id;
  let heardText = '';   // the last of the text heard, for the sender's call

  // ---------------------------------------------------------------- receiving
  let rx = null;   // { serial, w, h, canvas, ctx, caption, avatar, time, saved }
  function heard(text) { if (text) heardText = (heardText + text).slice(-400); }
  // A caption's first phrase, whole for each case (colour or grey, a picture or their avatar). The
  // captions are our words in the received pane, so they are marked translate="yes" (i18n-core.js).
  function what(pic, avatar) {
    const size = sizeLabel(pic), mode = spec.label();
    return [avatar ? (pic.color ? `Their avatar ${size} in ${mode}` : `Their avatar ${size} grey in ${mode}`)
      : pic.color ? `Picture ${size} in ${mode}` : `Picture ${size} grey in ${mode}`];
  }

  // The received caption's phrases so far: what it is, from whom, and whether it was cut short.
  function captionHead(pic, avatar, call) {
    return [...what(pic, avatar), call && ` de ${call}`, !pic.done && `, cut short at ${pic.rows} of ${pic.h} lines`];
  }

  function show(pic) {
    if (!pic) return;
    if (!rx || rx.serial !== pic.serial) {
      const fig = document.createElement('figure');
      fig.className = 'kbd-pic';
      const canvas = Object.assign(document.createElement('canvas'), { width: pic.w, height: pic.h, title: 'Click to see it larger' });
      canvas.onclick = () => fig.classList.toggle('big');
      const caption = Object.assign(document.createElement('figcaption'), { translate: true });
      fig.append(canvas, caption);
      kb.addBlock(fig);
      rx = { serial: pic.serial, w: pic.w, h: pic.h, canvas, ctx: canvas.getContext('2d'), caption, avatar: pic.avatar, color: pic.color, time: Date.now(), saved: false, rows: 0 };
      rx.ctx.fillStyle = '#000';
      rx.ctx.fillRect(0, 0, pic.w, pic.h);
    }
    if (pic.rgb?.length) {
      const rows = pic.rgb.length / (3 * pic.w);
      const img = rx.ctx.createImageData(pic.w, rows);
      for (let i = 0, j = 0; i < pic.rgb.length; i += 3, j += 4) {
        img.data[j] = pic.rgb[i];
        img.data[j + 1] = pic.rgb[i + 1];
        img.data[j + 2] = pic.rgb[i + 2];
        img.data[j + 3] = 255;
      }
      rx.ctx.putImageData(img, 0, pic.from);
    }
    rx.rows = pic.rows;
    if (pic.active) setText(rx.caption, [...what(pic, rx.avatar), `: receiving, ${pic.rows} of ${pic.h} lines`]);
    else if ((pic.done || pic.cut) && !rx.saved) finish(pic);
  }

  async function finish(pic) {
    rx.saved = true;
    const r = rx;
    if (!pic.rows) { setText(r.caption, [...what(pic, r.avatar), ': cut short before any of it came']); return; }
    const call = senderCall(heardText, kb.callIn());
    // Phrases, one text node each (setText), as several are optional.
    const part = pic.done ? '' : `, cut short at ${pic.rows} of ${pic.h} lines`;   // also the log's note
    const head = captionHead(pic, r.avatar, call);
    if (r.avatar) { setText(r.caption, head); return; }
    const time = r.time, mode = spec.label();
    const name = pictureName(mode, time);
    const freqHz = currentFrequency() || null;
    const data = await new Promise((ok) => r.canvas.toBlob(ok, 'image/png'));
    if (data) await addToGallery({ name, callsign: call, time, freqHz, mode, data, preview: null });
    setText(r.caption, [...head, data ? `: saved as ${name} in Received` : ': not saved']);
    log({ dir: 'rx', kind: id, name, mode, callsign: call, freqHz, ...(part ? { note: part.slice(2) } : {}) });
    kb.setStatus(call ? `Received a picture in ${mode} from ${call}: ${name}.` : `Received a picture in ${mode}: ${name}.`, 'ok');
  }

  // ---------------------------------------------------------------- the send row
  const txRow = kb.part('send').parentElement;
  const open = Object.assign(document.createElement('button'), { type: 'button', className: 'secondary needs-tx', textContent: 'Picture…',
    title: 'Send a picture, as fldigi does in this mode: pick it, its size and colour, then Send picture' });
  kb.part('tune').before(open);
  const row = document.createElement('div');
  row.className = 'row kbd-pic-tx';
  row.hidden = true;
  row.innerHTML = `
    <input type="file" accept="image/*" aria-label="Picture to send">
    <select aria-label="Size" title="fldigi's picture sizes, width × height"></select>
    <select aria-label="Colour" title="Colour sends three times the bytes of grey"><option value="1">colour</option><option value="0">grey</option></select>
    <select aria-label="Speed" title="MFSK's picture speed: X2 and X4 take a half and a quarter of the time, but need a stronger signal (fldigi's X1, X2, X4)"></select>
    <canvas class="kbd-pic-preview" width="59" height="74" title="What will be sent"></canvas>
    <span class="hint grow"></span>
    <button type="button" class="needs-tx">Send picture</button>
    <button type="button" class="secondary" title="Hide this row">Close</button>`;
  txRow.after(row);
  const [file, sizeSel, colorSel, speedSel] = row.querySelectorAll('input, select');
  const preview = row.querySelector('canvas');
  const note = row.querySelector('.hint');
  const [sendBtn, closeBtn] = row.querySelectorAll('button');
  for (const s of PICTURE_SIZES) sizeSel.add(new Option(sizeLabel(s), `${s.w}x${s.h}`));
  sizeSel.value = '120x150';
  for (const s of spec.speeds || []) speedSel.add(new Option(s.label, s.spp));
  speedSel.hidden = !spec.speeds;
  let bitmap = null, sourceName = '';
  let sending = false;   // our picture is going out

  const choice = () => {
    const [w, h] = sizeSel.value.split('x').map(Number);
    return { w, h, color: colorSel.value === '1', spp: spec.speeds ? Number(speedSel.value) : 8 };
  };
  function draw() {
    const { w, h } = choice();
    preview.width = w;
    preview.height = h;
    const ctx = preview.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    if (!bitmap) return;
    // the picture fills the size, its middle kept (cropped, not stretched)
    const k = Math.max(w / bitmap.width, h / bitmap.height);
    const dw = bitmap.width * k, dh = bitmap.height * k;
    ctx.drawImage(bitmap, (w - dw) / 2, (h - dh) / 2, dw, dh);
    if (choice().color) return;
    const img = ctx.getImageData(0, 0, w, h);
    for (let i = 0; i < img.data.length; i += 4) {
      const y = 0.3 * img.data[i] + 0.6 * img.data[i + 1] + 0.1 * img.data[i + 2];
      img.data[i] = img.data[i + 1] = img.data[i + 2] = y;
    }
    ctx.putImageData(img, 0, 0);
  }
  function refresh() {
    const can = spec.canSend();
    const c = choice();
    if (!can) note.textContent = spec.whyNot();
    else if (!bitmap) note.textContent = 'Pick a picture.';
    else {
      const s = spec.airtime(c);
      const size = sizeLabel(c), secs = fmtTime(Math.round(s));
      note.textContent = c.color ? `${size}: about ${secs} in ${spec.label()}` : `${size} grey: about ${secs} in ${spec.label()}`;
    }
    showState();
  }
  function showState() {
    const on = transmitting();
    sendBtn.disabled = on || !bitmap || !spec.canSend();
    sendBtn.textContent = sending ? 'Sending…' : 'Send picture';
  }
  async function useFile(f, msg) {
    try {
      bitmap = await createImageBitmap(f);
      sourceName = f.name;
      draw();
      refresh();
      if (msg) kb.setTxStatus(msg);
    } catch {
      bitmap = null;
      refresh();
      kb.setTxStatus(`${f.name}: not a picture this browser can read.`, 'bad');
    }
  }
  open.onclick = () => { row.hidden = !row.hidden; if (!row.hidden) refresh(); };
  closeBtn.onclick = () => { row.hidden = true; };
  file.onchange = () => { if (file.files[0]) useFile(file.files[0]); };
  for (const s of [sizeSel, colorSel, speedSel]) s.onchange = () => { draw(); refresh(); };
  sendBtn.onclick = () => sendPicture();
  onTxChange(showState);

  // "send as picture" under a received picture, in this mode.
  addGalleryLink({
    mode: id,
    test: (rec) => !!(rec.preview || IMAGE_TYPES[rec.name.split('.').pop().toLowerCase()]),
    text: 'send as picture',
    title: `Make this the picture to send in ${kb.name}`,
    open(rec) {
      file.value = '';
      row.hidden = false;
      useFile(fileFromReceived(rec), `${rec.name} is ready to send: check the size, then Send picture.`);
      kb.panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      flash(kb.panel.id);
    },
  });

  // ---------------------------------------------------------------- sending
  // The worker makes the whole over (fldigi's header, then the picture) and hands it over a piece
  // at a time while it plays, as the text's TX does: the RSID and the waterfall text before it and
  // the CW ID after it when they are on. It waits for a clear channel as the text does; Stop (the
  // panel's) ends it.
  async function sendPicture() {
    if (sending || transmitting() || !bitmap) return;
    if (!settings.callsign) { kb.setTxStatus('Set your callsign in Station setup before transmitting.', 'bad'); openSetup('callsign'); return; }
    if (!spec.canSend()) { kb.setTxStatus(spec.whyNot(), 'bad'); return; }
    const c = choice();
    const mode = spec.label();
    draw();
    const rgb = rgbOf(preview.getContext('2d').getImageData(0, 0, c.w, c.h).data);
    sending = true;
    showState();
    let ok = false, total = 0;
    try {
      total = await kb.worker.request({ type: 'picTx', rgb, w: c.w, h: c.h, color: c.color, spp: c.spp, hz: spec.hz() }, [rgb.buffer]);
      if (!total) throw new Error(`${mode} does not send a ${sizeLabel(c)} picture.`);
      const pull = async () => (await kb.worker.request({ type: 'picPull', max: PIECE })).pcm;
      let first = await pull();
      const piece = first.length;
      if (settings.wfId) first = joinPcm([waterfallTextPcm(), first], ID_GAP);
      first = withRsid(await rsidAhead(id, spec.tuning?.()), { pcm: first }).pcm;
      const cwId = settings.cwId ? joinPcm([new Int16Array(Math.round(ID_GAP * SAMPLE_RATE)), morsePcm(`DE ${settings.callsign}`, { wpm: settings.cwWpm })], 0) : null;
      // The whole over's length, for the TX status: what comes before the picture (RSID,
      // waterfall text), the picture over, and the CW ID after it.
      const seconds = (first.length - piece + total + (cwId?.length || 0)) / SAMPLE_RATE;
      let ended = false;
      const more = async () => {
        if (ended) return null;
        const p = await pull();
        if (p.length) return p;
        ended = true;
        return cwId;
      };
      // What goes out, in the received pane (fldigi shows it in its transmit window).
      const fig = document.createElement('figure');
      fig.className = 'kbd-pic kbd-pic-sent';
      const shown = Object.assign(document.createElement('canvas'), { width: c.w, height: c.h, title: 'Click to see it larger' });
      shown.getContext('2d').drawImage(preview, 0, 0);
      shown.onclick = () => fig.classList.toggle('big');
      const caption = Object.assign(document.createElement('figcaption'), { translate: true });   // our words: translated (see what())
      const size = sizeLabel(c);
      caption.textContent = c.color ? `Sending ${size} in ${mode}…` : `Sending ${size} grey in ${mode}…`;
      fig.append(shown, caption);
      kb.addBlock(fig);
      const name = `picture ${sizeLabel(c)}${c.color ? '' : ' grey'} in ${mode}`;
      ok = await sendAudio({ name, mode, pcm: first, seconds: first.length / SAMPLE_RATE, total: seconds, kind: id, more, noId: true, noLog: true });
      setText(caption, [ok ? (c.color ? `Sent ${size} in ${mode}` : `Sent ${size} grey in ${mode}`)
        : c.color ? `Stopped sending ${size} in ${mode}` : `Stopped sending ${size} grey in ${mode}`, sourceName && ` (${sourceName})`]);
      if (ok) log({ dir: 'tx', kind: id, name: sourceName || name, mode, text: name, seconds: Math.round(total / SAMPLE_RATE * 10) / 10, freqHz: currentFrequency() || null });
    } catch (err) {
      kb.setTxStatus(`Could not send the picture: ${err.message}`, 'bad');
    } finally {
      kb.worker.post({ type: 'picEnd' });
      sending = false;
      showState();
    }
  }

  function stop() { if (sending && transmitting()) stopTransmitting(); }

  refresh();
  return { heard, show, refresh, stop };
}
