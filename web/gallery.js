// Received files, kept in the browser (IndexedDB). JPEG 2000 pictures come with a PNG preview made
// by the mode's worker. Modes add files with addToGallery, and can add links to a file's card
// (addGalleryLink: EasyPal's "open form"); a link with a mode shows only while that mode is active
// (EasyPal's "send again" and SSTV's each put the picture in their own transmitter).
import { formatFrequency } from './cat.js';
import { addReceived, allReceived, deleteReceived, clearReceived } from './store.js';
import { printPicture } from './print.js';
import { $ } from './ui.js';
import { t, plural } from './i18n.js';

export const IMAGE_TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp' };

const added = new Set();
// fn(rec): a file was just received and kept (the station's web page uploads it: webpage.js).
export function onGalleryAdd(fn) { added.add(fn); }

const links = [];   // { test(rec), text, title?, open(rec), mode? (a mode's id) }
export function addGalleryLink(link) { links.push(link); }

// rec: { name, callsign, time, freqHz, data: Blob, preview: Blob | null, mode?, hybrid?, source? }
export async function addToGallery(rec) {
  try {
    rec.id = await addReceived(rec);
  } catch (err) {
    console.warn('gallery not saved:', err);   // still show it
  }
  showInGallery(rec);
  for (const fn of added) { try { fn(rec); } catch (err) { console.warn(err); } }
  return rec;
}

function showInGallery(rec) {
  const gallery = $('gallery');
  gallery.querySelector('.hint')?.remove();
  const ext = rec.name.split('.').pop().toLowerCase();
  const file = new Blob([rec.data], { type: IMAGE_TYPES[ext] || 'application/octet-stream' });
  const url = URL.createObjectURL(file);
  // preview: PNG the worker made from a JPEG 2000 picture; "save" still gives the file as received.
  const imgUrl = rec.preview ? URL.createObjectURL(rec.preview) : IMAGE_TYPES[ext] ? url : null;
  const fig = document.createElement('figure');
  const when = new Date(rec.time);
  const time = when.toISOString().slice(0, 16).replace('T', ' ') + 'Z';
  fig.innerHTML = (imgUrl ? `<a class="open" target="_blank"><img alt=""></a>` : '<div class="nofile">file</div>') +
    `<figcaption><b></b><br>de <span></span> · ${time}${rec.freqHz ? ' · ' + formatFrequency(rec.freqHz) : ''}<br>${imgUrl ? '<a class="print" href="#" title="Print this picture, one to a page, with its name, sender, mode, time and frequency">print</a> · ' : ''}<a class="save" download>save</a> · <a class="del" href="#">delete</a></figcaption>`;
  // alt: the file and its sender, the picture's name for a screen reader (and its link's).
  if (imgUrl) Object.assign(fig.querySelector('img'), { src: imgUrl, alt: `${rec.name} de ${rec.callsign || '?'}` });
  if (imgUrl) fig.querySelector('a.open').href = imgUrl;
  fig.querySelector('b').textContent = rec.name;
  fig.querySelector('span').textContent = rec.callsign || '?';
  Object.assign(fig.querySelector('a.save'), { href: url, download: rec.name });
  if (imgUrl) fig.querySelector('a.print').onclick = (e) => { e.preventDefault(); printPicture(imgUrl, rec); };
  for (const link of links.filter((l) => l.test(rec))) {
    const a = Object.assign(document.createElement('a'), { href: '#', textContent: link.text, title: link.title || '' });
    a.onclick = (e) => { e.preventDefault(); link.open(rec); };
    // data-mode: app.js shows it only in that mode, as it does the panels.
    const item = document.createElement('span');
    if (link.mode) { item.dataset.mode = link.mode; item.hidden = document.body.dataset.activeMode !== link.mode; }
    item.append(a, ' · ');
    (fig.querySelector('a.print') || fig.querySelector('a.save')).before(item);
  }
  fig.querySelector('a.del').onclick = async (e) => {
    e.preventDefault();
    if (rec.id != null) await deleteReceived(rec.id);
    URL.revokeObjectURL(url);
    if (imgUrl && imgUrl !== url) URL.revokeObjectURL(imgUrl);
    fig.remove();
    updateGalleryCount();
  };
  gallery.prepend(fig);
  updateGalleryCount();
}

function updateGalleryCount() {
  const n = $('gallery').querySelectorAll('figure').length;
  $('gallery-count').textContent = n ? plural(n, '{1} file, kept in this browser', '{1} files, kept in this browser') : '';
  $('gallery-clear').disabled = n === 0;
  if (!n && !$('gallery').querySelector('.hint')) $('gallery').innerHTML = '<p class="hint">Nothing received yet.</p>';
}

$('gallery-clear').onclick = async () => {
  if (!confirm(t('Delete every received file from this browser?'))) return;
  await clearReceived();
  $('gallery').innerHTML = '';
  updateGalleryCount();
};

export async function loadGallery() {
  try {
    for (const rec of await allReceived()) showInGallery(rec);
  } catch (err) {
    console.warn('gallery not loaded:', err);
  }
}

