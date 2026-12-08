// Sending again: EasyPal's ">>Tx" (a received picture or file goes to the Transmit panel) and its
// list of pictures sent lately (the Recent row under the file picker). Either way the file becomes
// the Transmit panel's file, prepared with the current settings (size, mode, text on the picture),
// and nothing goes out until Transmit is pressed.
import { addRecent, allRecent, deleteRecent } from '../../store.js';
import { IMAGE_TYPES } from '../../gallery.js';
import { $, setStatus, flash } from '../../ui.js';

const JP2 = /^(jp2|j2k|j2c)$/;

// The name as the sender picked it: without EasyPal's UTC stamp (261203213439-) or a hybrid
// upload's prefix (de_K1ABC-3-), which a new send adds afresh.
export const originalName = (name) => name.replace(/^\.?de_[^-]+-\d+-/, '').replace(/^\d{12}-/, '');

// A received file as one to send. A JPEG 2000 picture goes as its decoded preview (PNG), so it can
// be scaled, captioned and compressed like any picture; browsers can't read JPEG 2000 themselves.
export function fileFromReceived(rec) {
  const name = originalName(rec.name);
  const ext = name.split('.').pop().toLowerCase();
  if (JP2.test(ext) && rec.preview) return new File([rec.preview], name.replace(/\.[^.]*$/, '') + '.png', { type: 'image/png' });
  return new File([rec.data], name, { type: IMAGE_TYPES[ext] || 'application/octet-stream' });
}

// Make file the Transmit panel's file (as if picked), and show the panel.
export function useForTx(file, note) {
  const dt = new window.DataTransfer();
  dt.items.add(file);
  $('tx-file').files = dt.files;
  $('tx-file').dispatchEvent(new window.Event('change'));
  $('tx-panel').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  flash('tx-panel');
  setStatus('tx-status', `${note}: check the settings, then press Transmit.`);
}

// ---------------------------------------------------------------- the Recent row
async function thumbnail(file) {
  if (!IMAGE_TYPES[file.name.split('.').pop().toLowerCase()] && !file.type.startsWith('image/')) return null;
  try {
    const bmp = await createImageBitmap(file);
    const s = Math.min(1, 96 / Math.max(bmp.width, bmp.height));
    const c = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * s)), Math.max(1, Math.round(bmp.height * s)));
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    return await c.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
  } catch {
    return null;   // a picture the browser can't read: shown by name
  }
}

const urls = [];
function showRecent(list) {
  const row = $('tx-recent');
  urls.splice(0).forEach((u) => URL.revokeObjectURL(u));
  row.querySelectorAll('.recent-item').forEach((el) => el.remove());
  row.hidden = !list.length;
  for (const rec of list) {
    const item = document.createElement('span');
    item.className = 'recent-item';
    const pick = document.createElement('button');
    pick.type = 'button';
    pick.className = 'recent-pick';
    const when = new Date(rec.time).toISOString().slice(0, 16).replace('T', ' ') + 'Z';
    pick.title = `${rec.name}, sent ${when}: use it again`;
    if (rec.thumb) {
      const img = document.createElement('img');
      img.alt = rec.name;
      img.src = URL.createObjectURL(rec.thumb);
      urls.push(img.src);
      pick.append(img);
    } else {
      pick.textContent = rec.name;
    }
    pick.onclick = () => useForTx(new File([rec.data], rec.name, { type: rec.data.type }), `${rec.name} is ready to send again`);
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'recent-del';
    del.title = `Take ${rec.name} off this list`;
    del.setAttribute('aria-label', del.title);   // its × alone says nothing
    del.textContent = '×';
    del.onclick = async () => { await deleteRecent(rec.id); showRecent(await allRecent()); };
    item.append(pick, del);
    row.append(item);
  }
}

// After a transmission went out in full: put what was picked at the front of the Recent row.
export async function rememberSent(file) {
  if (!file) return;
  try {
    const data = new Blob([file], { type: file.type });
    showRecent(await addRecent({ name: file.name, data, thumb: await thumbnail(file), time: Date.now() }));
  } catch (err) {
    console.warn('not kept in the Recent row:', err);
  }
}

export async function loadRecent() {
  try { showRecent(await allRecent()); } catch (err) { console.warn('Recent row not loaded:', err); }
}
