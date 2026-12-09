// The Winlink mailbox (a preview, Station setup → Previews): a dialog opened from the header, as Station setup is.
// Folders (Inbox, Outbox, Sent items, Archive) kept in this browser by winlink/store.js; reading a message (attachments
// are offered as downloads and never opened); Compose, Reply, Forward (winlink/compose.js); Archive and Delete;
// .b2f export and import. Send/Receive stays disabled: the B2F session and the radio link are not built yet. No
// Winlink password is asked for, kept or shown here.
import { createMailbox } from './winlink/store.js';
import { buildMessage, replyDraft, forwardDraft, checkAddresses, attachmentBytes, attachmentsLarge, b2fName } from './winlink/compose.js';
import { settings, onSettingsChange } from './settings.js';
import { $, setStatus, keyActivates } from './ui.js';
import { t } from './i18n.js';

export const mailbox = createMailbox();

const FOLDER_NAMES = { inbox: 'Inbox', outbox: 'Outbox', sent: 'Sent items', archive: 'Archive' };
let folder = 'inbox';
let current = null;          // the record being read
let currentMessage = null;   // its parsed Message, so Reply and Forward open at once
let draft = { files: [] };   // Compose's attachments: [{ name, data: Uint8Array }]
let lastOpener = null;       // the list's button that opened a message, to go back to
const urls = [];             // object URLs of the message shown (its attachments and its .b2f)

const fmtDate = (ms) => (ms ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : '');
export function fmtSize(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} kB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}
const freeUrls = () => { while (urls.length) URL.revokeObjectURL(urls.pop()); };
const download = (bytes) => { const u = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' })); urls.push(u); return u; };

function show(view) {
  for (const id of ['mb-list-view', 'mb-read-view', 'mb-compose-view']) $(id).hidden = id !== view;
}

// ---------------------------------------------------------------- the folder list
async function renderList() {
  const [recs, counts] = await Promise.all([mailbox.list(folder), mailbox.counts()]);
  for (const b of document.querySelectorAll('.mb-folders button')) {
    const f = b.dataset.folder;
    b.setAttribute('aria-pressed', String(f === folder));
    const n = f === 'inbox' ? counts.unread : counts[f];
    b.querySelector('.mb-count').textContent = n ? `(${n})` : '';
  }
  $('mb-list').setAttribute('aria-label', t(FOLDER_NAMES[folder]));
  $('mb-col-who').textContent = folder === 'outbox' || folder === 'sent' ? 'To' : 'From';
  const body = $('mb-list').tBodies[0];
  body.replaceChildren();
  for (const r of recs) {
    const tr = body.insertRow();
    if (r.unread) tr.className = 'unread';
    const who = folder === 'outbox' || folder === 'sent' ? [...r.to, ...r.cc].join(', ') : r.from;
    tr.insertCell().textContent = who;
    const subj = tr.insertCell();
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'mb-open';
    b.dataset.mid = r.mid;
    if (r.unread) {
      const n = document.createElement('span');
      n.className = 'mb-new';
      n.setAttribute('translate', 'yes');   // the page's word, in a row of the message's own
      n.textContent = 'new';
      b.append(n);
    }
    b.append(r.subject || '–');
    b.title = r.subject;
    b.onclick = () => { lastOpener = r.mid; openMessage(r.mid); };
    subj.append(b);
    tr.insertCell().textContent = fmtDate(r.date ?? r.added);
    tr.insertCell().textContent = fmtSize(r.size);
  }
  $('mb-empty').hidden = recs.length > 0;
  $('mb-list').hidden = recs.length === 0;
}

function pickFolder(f) {
  folder = f;
  show('mb-list-view');
  return renderList();
}

// ---------------------------------------------------------------- reading
async function openMessage(mid) {
  const rec = await mailbox.get(mid);
  if (!rec) { setStatus('mb-status', 'That message is no longer here.', 'bad'); return renderList(); }
  let m;
  try { m = await mailbox.message(mid); } catch (err) { setStatus('mb-status', t('This message could not be read: {1}', [err.message]), 'bad'); return; }
  current = rec;
  currentMessage = m;
  freeUrls();
  if (rec.unread) await mailbox.markRead(mid);
  $('mb-read-subject').textContent = m.subject() || '–';
  const dl = $('mb-read-headers');
  dl.replaceChildren();
  const row = (dt, value) => {
    if (!value) return;
    const dd = document.createElement('dd');
    dd.setAttribute('translate', 'no');
    dd.textContent = value;
    dl.append(dt, dd);
  };
  let date = '';
  try { date = m.date ? `${fmtDate(m.date.getTime())} UTC` : ''; } catch { date = m.header.get('Date'); }
  const dt = () => document.createElement('dt');
  row(Object.assign(dt(), { textContent: 'From' }), rec.from);
  row(Object.assign(dt(), { textContent: 'To' }), rec.to.join(', '));
  row(Object.assign(dt(), { textContent: 'Cc' }), rec.cc.join(', '));
  row(Object.assign(dt(), { textContent: 'Date' }), date);
  row(Object.assign(dt(), { textContent: 'Message ID' }), rec.mid);
  $('mb-read-body').textContent = m.bodyText().replace(/\r\n/g, '\n');
  const list = $('mb-read-file-list');
  list.replaceChildren();
  for (const f of m.files) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.setAttribute('translate', 'no');
    name.textContent = f.name;
    // Offered as a download only (octet-stream, with download=): never shown or run in the page.
    const a = Object.assign(document.createElement('a'), { href: download(f.data), download: f.name.replace(/[/\\]/g, '_') || 'attachment', textContent: 'Save' });
    a.setAttribute('aria-label', t('Save {1}', [f.name]));
    li.append(name, ` (${fmtSize(f.data.length)}) · `, a);
    list.append(li);
  }
  $('mb-read-files').hidden = m.files.length === 0;
  const exp = $('mb-export');
  exp.href = download(rec.bytes);
  exp.download = b2fName(rec.mid);
  $('mb-archive').hidden = rec.folder === 'archive';
  const mine = rec.folder === 'outbox' || rec.folder === 'sent';
  $('mb-reply').hidden = mine;
  $('mb-reply-all').hidden = mine;
  setStatus('mb-status', '');
  show('mb-read-view');
  $('mb-read-subject').focus();
}

function backToList() {
  current = null; currentMessage = null;
  freeUrls();
  show('mb-list-view');
  return renderList().then(() => {
    const b = lastOpener && document.querySelector(`#mb-list button[data-mid="${window.CSS.escape(lastOpener)}"]`);
    (b || document.querySelector('.mb-folders button[aria-pressed=true]')).focus();
  });
}

// ---------------------------------------------------------------- writing
function renderAttachments() {
  const list = $('mb-attach-list');
  list.replaceChildren();
  draft.files.forEach((f, i) => {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.setAttribute('translate', 'no');
    name.textContent = f.name;
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'secondary';
    rm.textContent = 'Remove';
    rm.setAttribute('aria-label', t('Remove {1}', [f.name]));
    rm.onclick = () => { draft.files.splice(i, 1); renderAttachments(); $('mb-attach').closest('label').focus(); };
    li.append(name, ` (${fmtSize(f.data.length)})`, rm);
    list.append(li);
  });
  const total = attachmentBytes(draft.files);
  if (!draft.files.length) setStatus('mb-attach-size', '');
  else if (attachmentsLarge(draft.files)) setStatus('mb-attach-size', [t('Attachments: {1} in all.', [fmtSize(total)]), ' ', 'That is large for the radio: it can take many minutes on the air, and some gateways refuse big messages.'], 'warn');
  else setStatus('mb-attach-size', t('Attachments: {1} in all.', [fmtSize(total)]));
}

function compose(start = {}, title = 'New message') {
  freeUrls();
  draft = { files: [...(start.files || [])] };
  $('mb-compose-title').textContent = title;
  $('mb-from').textContent = settings.callsign || '–';
  $('mb-to').value = start.to || '';
  $('mb-cc').value = start.cc || '';
  $('mb-subject').value = start.subject || '';
  $('mb-body').value = start.body || '';
  for (const id of ['mb-to', 'mb-cc', 'mb-subject', 'mb-body']) $(id).removeAttribute('aria-invalid');
  setStatus('mb-compose-error', '');
  setStatus('mb-status', '');
  renderAttachments();
  show('mb-compose-view');
  if (!settings.callsign) setStatus('mb-compose-error', 'Set your callsign in Station setup first: Winlink messages go out under it.', 'bad');
  // A reply starts in the text, above the quote; anything else at the first empty box.
  const first = ['mb-to', 'mb-subject', 'mb-body'].find((id) => !$(id).value) || 'mb-body';
  $(first).focus();
  if (first === 'mb-body') $('mb-body').setSelectionRange(0, 0);
}

const FIELD_INPUT = { To: 'mb-to', Cc: 'mb-cc', 'To/Cc': 'mb-to', Subject: 'mb-subject', Body: 'mb-body' };
function composeError(err) {
  if (err.field === 'From') return ['mb-to', t('Set your callsign in Station setup first: Winlink messages go out under it.')];
  if (err.addresses) return [FIELD_INPUT[err.field], t('Not a callsign or address: {1}', [err.addresses.join(', ')])];
  if (err.field === 'To' || err.field === 'To/Cc') return ['mb-to', t('Add at least one recipient.')];
  if (err.field === 'Subject') return ['mb-subject', /too long/i.test(err.message) ? t('The subject is too long (128 characters at most).') : t('Add a subject.')];
  if (err.field === 'Body') return ['mb-body', t('Write a message.')];
  return [null, t('The message could not be made: {1}', [err.message])];
}

async function saveDraft(e) {
  e.preventDefault();
  for (const id of ['mb-to', 'mb-cc', 'mb-subject', 'mb-body']) $(id).removeAttribute('aria-invalid');
  let m;
  try {
    m = buildMessage({ from: settings.callsign, to: $('mb-to').value, cc: $('mb-cc').value, subject: $('mb-subject').value, body: $('mb-body').value, files: draft.files });
    await mailbox.addOutgoing(m);
  } catch (err) {
    const [id, text] = composeError(err);
    setStatus('mb-compose-error', text, 'bad');
    if (id) { $(id).setAttribute('aria-invalid', 'true'); $(id).focus(); }
    return;
  }
  draft = { files: [] };
  lastOpener = m.mid;
  await pickFolder('outbox');
  setStatus('mb-status', 'Put in the Outbox. It goes out at a Send/Receive, once that is built.', 'ok');
  document.querySelector(`#mb-list button[data-mid="${window.CSS.escape(m.mid)}"]`)?.focus();
}

// ---------------------------------------------------------------- import
async function importFiles(files) {
  let added = 0, dup = 0;
  const bad = [];
  for (const f of files) {
    try {
      const r = await mailbox.importB2f(new Uint8Array(await f.arrayBuffer()));
      if (r.added) added++; else dup++;
    } catch { bad.push(f.name); }
  }
  await pickFolder('inbox');
  const parts = [
    added > 0 && t('Imported {1} into the Inbox.', [added]),
    dup > 0 && t('{1} already in the mailbox (same message ID), skipped.', [dup]),
    bad.length > 0 && t('Not a Winlink message: {1}', [bad.join(', ')]),
  ].filter(Boolean);
  setStatus('mb-status', parts.flatMap((p, i) => (i ? [' ', p] : [p])), bad.length ? 'bad' : 'ok');
}

// ---------------------------------------------------------------- wiring
function showButton() {
  $('mailbox-open').hidden = !settings.winlinkMailbox;
  if (!settings.winlinkMailbox && $('mailbox').open) $('mailbox').close();
}

export function initMailbox() {
  showButton();
  onSettingsChange((changes) => { if ('winlinkMailbox' in changes) showButton(); });
  $('mailbox-open').onclick = () => {
    const d = $('mailbox');
    if (!d.open) d.showModal();
    if (!$('mb-compose-view').hidden) $('mb-from').textContent = settings.callsign || '–';
    else if (!$('mb-read-view').hidden && current) openMessage(current.mid);
    else renderList();
  };
  // Closed while reading: the list next time (a message being written stays, to go on with).
  $('mailbox').addEventListener('close', () => { if (!$('mb-read-view').hidden) { current = null; currentMessage = null; freeUrls(); show('mb-list-view'); } });
  for (const b of document.querySelectorAll('.mb-folders button')) b.onclick = () => { lastOpener = null; setStatus('mb-status', ''); pickFolder(b.dataset.folder); };
  $('mb-new').onclick = () => compose();
  $('mb-back').onclick = backToList;
  $('mb-reply').onclick = () => compose(replyDraft(currentMessage, { mycall: settings.callsign }), 'Reply to sender');
  $('mb-reply-all').onclick = () => compose(replyDraft(currentMessage, { all: true, mycall: settings.callsign }), 'Reply to all');
  $('mb-forward').onclick = () => compose(forwardDraft(currentMessage), 'Forward');
  $('mb-archive').onclick = async () => {
    await mailbox.move(current.mid, 'archive');
    await backToList();
    setStatus('mb-status', 'Moved to the Archive.', 'ok');
  };
  $('mb-delete').onclick = async () => {
    if (!confirm(t('Delete this message from this browser for good? This cannot be undone.'))) return;
    await mailbox.remove(current.mid);
    lastOpener = null;
    await backToList();
    setStatus('mb-status', 'Message deleted.', 'ok');
  };
  $('mb-compose-view').addEventListener('submit', saveDraft);
  $('mb-cancel').onclick = () => {
    const typed = $('mb-body').value.trim() || $('mb-subject').value.trim() || draft.files.length;
    if (typed && !confirm(t('Close this message without keeping it?'))) return;
    draft = { files: [] };
    pickFolder(folder).then(() => document.querySelector('.mb-folders button[aria-pressed=true]').focus());
  };
  // Recipients checked as they are typed, once a box is left.
  for (const id of ['mb-to', 'mb-cc']) {
    $(id).addEventListener('change', () => {
      const { bad } = checkAddresses($(id).value);
      if (bad.length) { $(id).setAttribute('aria-invalid', 'true'); setStatus('mb-compose-error', t('Not a callsign or address: {1}', [bad.join(', ')]), 'bad'); } else { $(id).removeAttribute('aria-invalid'); setStatus('mb-compose-error', ''); }
    });
  }
  const attach = $('mb-attach');
  keyActivates(attach.closest('label'));
  attach.onchange = async () => {
    for (const f of attach.files) draft.files.push({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) });
    attach.value = '';
    renderAttachments();
  };
  const imp = $('mb-import');
  keyActivates(imp.closest('label'));
  imp.onchange = async () => { const files = [...imp.files]; imp.value = ''; await importFiles(files); };
  mailbox.onChange(() => { if ($('mailbox').open && !$('mb-list-view').hidden) renderList(); });
}
