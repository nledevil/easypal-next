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
//   avatars          THOR, IFKP: fldigi's avatars (59 x 74, "pic%A"): ours set and sent from the
//                    Picture row (a button, as fldigi's avatar box on a right click), theirs kept by
//                    call (pictures-core.js AvatarStore) and shown beside the Call box, as fldigi
//                    does; avatarOk(), if given, whether the submode has them (FSQ's tab: IFKP only)
//   sizes()          the sizes fldigi sends in the submode, [{ w, h, colour, grey }] (default: all
//                    of PICTURE_SIZES, either way)
//   to()             FSQ: the call a picture is for (sent in its header), shown in the note
//   sender()         the call a picture came from, if the mode knows it (FSQ: the over's header);
//                    else the call after "de" in the text heard, else the Call box's
// Returns { heard(text), show(pic), refresh(), stop() }: the text heard (for the sender's call), a
// picture's new rows from the worker (PictureFeed), the submode changed, and the mode left.
import { currentFrequency } from '../../ptt.js';
import { SAMPLE_RATE } from '../../audio.js';
import { sendAudio, transmitting, stopTransmitting, onTxChange, waterfallTextPcm } from '../../transmit.js';
import { morsePcm, joinPcm } from '../../ops.js';
import { log } from '../../log.js';
import { fmtTime, openSetup, flash, setText, enlargeable } from '../../ui.js';
import { rsidAhead } from '../../rsid.js';
import { withRsid } from '../../rsid-core.js';
import { addToGallery, addGalleryLink, IMAGE_TYPES } from '../../gallery.js';
import { fileFromReceived } from '../easypal/resend.js';
import { PICTURE_SIZES, sizeLabel, rgbOf, pictureName, senderCall, AVATAR_SIZE, AvatarStore } from './pictures-core.js';
import { settings, save, onSettingsChange } from '../../settings.js';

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
      enlargeable(fig, canvas);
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
    const call = spec.sender?.() || senderCall(heardText, kb.callIn());
    // Phrases, one text node each (setText), as several are optional.
    const part = pic.done ? '' : `, cut short at ${pic.rows} of ${pic.h} lines`;   // also the log's note
    const head = captionHead(pic, r.avatar, call);
    if (r.avatar) { theirAvatarIn(r, pic, call, head); return; }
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
  // The sizes the submode sends (filled again when it changes), and which colours each has.
  const sizes = () => spec.sizes?.() || PICTURE_SIZES.map((p) => ({ ...p, colour: true, grey: true }));
  let sizesKey = '';
  function fillSizes() {
    const list = sizes();
    const key = list.map((p) => `${p.w}x${p.h}`).join();
    if (key !== sizesKey) {
      sizesKey = key;
      const was = sizeSel.value || '120x150';
      sizeSel.textContent = '';
      for (const p of list) sizeSel.add(new Option(sizeLabel(p), `${p.w}x${p.h}`));
      sizeSel.value = list.some((p) => `${p.w}x${p.h}` === was) ? was : list.some((p) => p.w === 120 && p.h === 150) ? '120x150' : `${list[0].w}x${list[0].h}`;
    }
    const p = list.find((q) => `${q.w}x${q.h}` === sizeSel.value) || list[0];
    colorSel.options[0].disabled = !p.colour;
    colorSel.options[1].disabled = !p.grey;
    if (colorSel.selectedOptions[0]?.disabled) colorSel.value = p.colour ? '1' : '0';
  }
  fillSizes();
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
    fillSizes();
    draw();
    const can = spec.canSend();
    const c = choice();
    if (!can) note.textContent = spec.whyNot();
    else if (!bitmap) note.textContent = 'Pick a picture.';
    else {
      const s = spec.airtime(c);
      const size = sizeLabel(c), secs = fmtTime(Math.round(s));
      note.textContent = c.color ? `${size}: about ${secs} in ${spec.label()}` : `${size} grey: about ${secs} in ${spec.label()}`;
      const to = spec.to?.();
      if (to) note.textContent += to === 'allcall' ? ' To allcall (put a call in the Call box to send it to one station).' : ` To ${to}.`;
    }
    showState();
  }
  function showState() {
    const on = transmitting();
    sendBtn.disabled = on || !bitmap || !spec.canSend();
    sendBtn.textContent = sending ? 'Sending…' : 'Send picture';
    showMine();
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
  const avatarOk = () => !spec.avatarOk || spec.avatarOk();
  open.onclick = () => { row.hidden = !row.hidden; if (mine) mine.row.hidden = row.hidden || !avatarOk(); if (!row.hidden) refresh(); };
  closeBtn.onclick = () => { row.hidden = true; if (mine) mine.row.hidden = true; };
  file.onchange = () => { if (file.files[0]) useFile(file.files[0]); };
  for (const s of [sizeSel, colorSel, speedSel]) s.onchange = () => refresh();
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

  // ---------------------------------------------------------------- avatars (THOR)
  // Theirs: kept by the sender's call when one is known and it came whole, and shown beside the
  // Call box while that call is in it (fldigi shows the one in its avatars folder for the call in
  // its Call box). Not in the Received gallery: an avatar is who a station is, not a file it
  // sent, and one comes with many overs; fldigi keeps them apart from its pictures too.
  const avatars = spec.avatars ? new AvatarStore(globalThis.localStorage) : null;
  let theirs = null;   // the figure beside the Call box
  if (avatars) {
    theirs = document.createElement('figure');
    theirs.className = 'kbd-avatar';
    theirs.hidden = true;
    const c = Object.assign(document.createElement('canvas'), { width: AVATAR_SIZE.w, height: AVATAR_SIZE.h });
    theirs.append(c);
    kb.part('log').after(theirs);
    kb.onCall(showTheirs);
  }
  function showTheirs() {
    const a = avatars?.get(kb.callIn());
    theirs.hidden = !a;
    if (!a) return;
    theirs.title = a.mode ? `${kb.callIn()}'s avatar, received in ${a.mode}` : `${kb.callIn()}'s avatar`;
    const img = new Image();
    img.onload = () => theirs.firstChild.getContext('2d').drawImage(img, 0, 0, AVATAR_SIZE.w, AVATAR_SIZE.h);
    img.src = a.url;
  }
  // One received: kept under the call it came from (from "de CALL", else the Call box's). With no
  // call, a button keeps it under the Call box's call once that is filled in (fldigi's left click
  // on its avatar box).
  function theirAvatarIn(r, pic, call, head) {
    const mode = spec.label();
    const keep = (c) => avatars.put(c, r.canvas.toDataURL('image/png'), { time: r.time, mode });
    if (!pic.done) { setText(r.caption, [...head, ': not kept']); return; }
    const kept = call && keep(call);
    if (kept) {
      setText(r.caption, [...head, `: kept as ${kept}'s avatar`]);
      showTheirs();
      return;
    }
    setText(r.caption, [...head, ': no callsign heard']);
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'secondary small-btn', textContent: 'Keep for the Call box\'s call',
      title: 'Keep this avatar for the station in the Call box, and show it there' });
    b.onclick = () => {
      const c = keep(kb.callIn());
      if (!c) { kb.setStatus('Put their call in the Call box first.', 'bad'); return; }
      b.remove();
      setText(r.caption, [...captionHead(pic, true, c), `: kept as ${c}'s avatar`]);
      showTheirs();
    };
    r.caption.after(b);
  }

  // Ours: off until one is picked (Picture… → My avatar), kept in the settings as a 59 x 74 PNG,
  // and sent only with Send avatar (fldigi sends it only when asked: its avatar box's right click
  // or ^A in its transmit text; nothing in the protocol asks the other station for one).
  let mine = null;   // { row, canvas, note, send }
  if (avatars) {
    const r = document.createElement('div');
    r.className = 'row kbd-pic-tx kbd-avatar-tx';
    r.hidden = true;
    r.innerHTML = `
      <span>My avatar</span>
      <canvas class="kbd-pic-preview" width="59" height="74" title="Your avatar as it will be sent, 59×74"></canvas>
      <input type="file" accept="image/*" aria-label="My avatar" title="A picture of you or your station: cropped to fldigi's avatar size, 59×74, and kept in this browser">
      <button type="button" class="secondary" title="Forget your avatar">Clear</button>
      <span class="hint grow"></span>
      <button type="button" class="needs-tx" title="Send your avatar now, as fldigi does from its avatar box: the other station's fldigi shows it beside your call">Send avatar</button>`;
    const [clear, send] = r.querySelectorAll('button');
    mine = { row: r, canvas: r.querySelector('canvas'), note: r.querySelector('.hint'), send, file: r.querySelector('input') };
    mine.file.onchange = async () => {
      const f = mine.file.files[0];
      mine.file.value = '';
      if (!f) return;
      try {
        const bmp = await createImageBitmap(f);
        const c = Object.assign(document.createElement('canvas'), AVATAR_SIZE);
        const k = Math.max(c.width / bmp.width, c.height / bmp.height);   // cropped, its middle kept
        c.getContext('2d').drawImage(bmp, (c.width - bmp.width * k) / 2, (c.height - bmp.height * k) / 2, bmp.width * k, bmp.height * k);
        save({ thorAvatar: c.toDataURL('image/png') });
      } catch {
        kb.setTxStatus(`${f.name}: not a picture this browser can read.`, 'bad');
      }
    };
    clear.onclick = () => save({ thorAvatar: '' });
    send.onclick = () => sendAvatar();
    onSettingsChange((ch) => { if ('thorAvatar' in ch) showMine(); });
  }
  function showMine() {
    if (!mine) return;
    if (!avatarOk()) { mine.row.hidden = true; return; }
    if (!row.hidden) mine.row.hidden = false;
    const ctx = mine.canvas.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, AVATAR_SIZE.w, AVATAR_SIZE.h);
    const url = settings.thorAvatar;
    if (url) {
      const img = new Image();
      img.onload = () => ctx.drawImage(img, 0, 0, AVATAR_SIZE.w, AVATAR_SIZE.h);
      img.src = url;
    }
    if (!spec.canSend()) mine.note.textContent = spec.whyNot();
    else if (!url) mine.note.textContent = 'None: pick one to send it. Nothing is sent unless you press Send avatar.';
    else mine.note.textContent = `About ${fmtTime(Math.round(spec.airtime({ ...AVATAR_SIZE, color: true, avatar: true })))} in ${spec.label()}`;
    mine.send.disabled = transmitting() || !url || !spec.canSend();
  }
  async function sendAvatar() {
    if (!settings.thorAvatar) return;
    const img = new Image();
    img.src = settings.thorAvatar;
    await img.decode();
    const c = Object.assign(document.createElement('canvas'), AVATAR_SIZE);
    c.getContext('2d').drawImage(img, 0, 0, AVATAR_SIZE.w, AVATAR_SIZE.h);
    await sendOver({ ...AVATAR_SIZE, color: true, spp: 8, avatar: true }, c, '');
  }

  // ---------------------------------------------------------------- sending
  // The worker makes the whole over (fldigi's header, then the picture) and hands it over a piece
  // at a time while it plays, as the text's TX does: the RSID and the waterfall text before it and
  // the CW ID after it when they are on. It waits for a clear channel as the text does; Stop (the
  // panel's) ends it.
  async function sendPicture() {
    if (!bitmap) return;
    draw();
    await sendOver(choice(), preview, sourceName);
  }

  // A picture over, or our avatar (c.avatar): the picture on `from` (a canvas at its size).
  async function sendOver(c, from, source) {
    if (sending || transmitting()) return;
    if (!settings.callsign) { kb.setTxStatus('Set your callsign in Station setup before transmitting.', 'bad'); openSetup('callsign'); return; }
    if (!spec.canSend()) { kb.setTxStatus(spec.whyNot(), 'bad'); return; }
    const mode = spec.label();
    const rgb = rgbOf(from.getContext('2d').getImageData(0, 0, c.w, c.h).data);
    sending = true;
    showState();
    let ok = false, total = 0;
    try {
      total = await kb.worker.request({ type: 'picTx', rgb, w: c.w, h: c.h, color: c.color, spp: c.spp, hz: spec.hz(), avatar: !!c.avatar, to: spec.to?.() }, [rgb.buffer]);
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
      shown.getContext('2d').drawImage(from, 0, 0);
      enlargeable(fig, shown);
      const caption = Object.assign(document.createElement('figcaption'), { translate: true });   // our words: translated (see what())
      const size = sizeLabel(c);
      caption.textContent = c.avatar ? `Sending my avatar in ${mode}…` : c.color ? `Sending ${size} in ${mode}…` : `Sending ${size} grey in ${mode}…`;
      fig.append(shown, caption);
      kb.addBlock(fig);
      const name = c.avatar ? `my avatar in ${mode}` : `picture ${sizeLabel(c)}${c.color ? '' : ' grey'} in ${mode}`;
      ok = await sendAudio({ name, mode, pcm: first, seconds: first.length / SAMPLE_RATE, total: seconds, kind: id, more, noId: true, noLog: true });
      if (c.avatar) setText(caption, [ok ? `Sent my avatar in ${mode}` : `Stopped sending my avatar in ${mode}`]);
      else {
        setText(caption, [ok ? (c.color ? `Sent ${size} in ${mode}` : `Sent ${size} grey in ${mode}`)
          : c.color ? `Stopped sending ${size} in ${mode}` : `Stopped sending ${size} grey in ${mode}`, source && ` (${source})`]);
      }
      if (ok) log({ dir: 'tx', kind: id, name: source || name, mode, text: name, seconds: Math.round(total / SAMPLE_RATE * 10) / 10, freqHz: currentFrequency() || null });
    } catch (err) {
      kb.setTxStatus(`Could not send the picture: ${err.message}`, 'bad');
    } finally {
      kb.worker.post({ type: 'picEnd' });
      sending = false;
      showState();
    }
  }

  function stop() { if (sending && transmitting()) stopTransmitting(); }

  if (mine) row.after(mine.row);
  refresh();
  if (theirs) showTheirs();
  return { heard, show, refresh, stop };
}
