// EasyPal's "Send Form": Default, ICS213, ICS213-1 (official), ICS213 (ARES) and MARS.
// A form travels as a small text file whose name ends in the form's file name ("…-mars.frm");
// a receiving EasyPal opens a form window when the name contains it. Read from EasyPal.exe
// (07-Oct-2014): every box is written with Writeln, so one CRLF line each, in the order below.
// All forms but the plain ICS213 also write a marker line after the boxes, a single byte
// 0xC0, 0xC1, 0xC2… that ends the box before it, so a box can hold several lines. The ICS213
// (ARES) form writes one after its last box too; the others don't. The plain ICS213 form has no
// markers: one line per box, then the message to the end of the file. Text is ANSI
// (Windows-1252), as a Delphi 7 program writes it.
//
// Pure module (no DOM), tested by web/test/forms.test.mjs.

// field: { id, label, multi (several lines), span (of 4 grid columns), def (preset), section
// (heading shown before it), auto: 'origin' (filled with the UTC time when empty) }
export const FORMS = [
  {
    key: 'default', file: 'default.frm', title: 'Default', layout: 'markers', trailingMarker: false,
    fields: [
      { id: 'site', label: 'Site name', span: 4, def: 'Type your site name here' },
      { id: 'to', label: 'To', multi: true, span: 1 },
      { id: 'from', label: 'From', multi: true, span: 1 },
      { id: 'inform', label: 'Inform also', multi: true, span: 1 },
      { id: 'origin', label: 'Origin (dd mmm yyyy hh:mm:ss)', span: 1, auto: 'origin' },
      { id: 'text', label: 'Text', multi: true, span: 4, rows: 8 },
    ],
  },
  {
    key: 'ics213', file: 'ics213.frm', title: 'ICS 213', layout: 'lines',
    fields: [
      { id: 'title1', label: 'Heading', span: 4 },
      { id: 'title2', label: 'Heading, second line', span: 4 },
      { id: 'incidentNumber', label: 'Incident number', span: 2 },
      { id: 'incidentName', label: 'Incident name', span: 2 },
      { id: 'opsDate', label: 'Operational period: date', span: 2 },
      { id: 'opsTime', label: 'Operational period: time', span: 2 },
      { id: 'to', label: 'To', span: 2 },
      { id: 'toPosition', label: 'Position', span: 2 },
      { id: 'from', label: 'From', span: 2 },
      { id: 'fromPosition', label: 'Position', span: 2 },
      { id: 'subject', label: 'Subject', span: 2 },
      { id: 'date', label: 'Date', span: 1 },
      { id: 'time', label: 'Time', span: 1 },
      { id: 'receivedBy', label: 'Received by', span: 2 },
      { id: 'receivedDate', label: 'Date', span: 1 },
      { id: 'receivedTime', label: 'Time', span: 1 },
      { id: 'message', label: 'Message', multi: true, span: 4, rows: 10 },
    ],
  },
  {
    key: 'ics213-1', file: 'ics213-1.frm', title: 'ICS 213 (official)', layout: 'markers', trailingMarker: false,
    fields: [
      { id: 'title', label: 'Heading', span: 4, def: 'GENERAL MESSAGE' },
      { id: 'to', label: 'To', span: 2 },
      { id: 'toPosition', label: 'Position', span: 2 },
      { id: 'from', label: 'From', span: 2 },
      { id: 'fromPosition', label: 'Position', span: 2 },
      { id: 'subject', label: 'Subject', span: 2 },
      { id: 'date', label: 'Date', span: 1 },
      { id: 'time', label: 'Time', span: 1 },
      { id: 'messageHeading', label: 'Message heading', span: 4, section: 'Message' },
      { id: 'message', label: 'Message', multi: true, span: 4, rows: 8 },
      { id: 'signature', label: 'Signature', span: 2 },
      { id: 'signaturePosition', label: 'Position', span: 2 },
      { id: 'replyHeading', label: 'Reply heading', span: 4, section: 'Reply' },
      { id: 'reply', label: 'Reply', multi: true, span: 4, rows: 5 },
      { id: 'replyDate', label: 'Date', span: 1 },
      { id: 'replyTime', label: 'Time', span: 1 },
      { id: 'replySignature', label: 'Signature / position', span: 2 },
    ],
  },
  {
    key: 'ics213-ares', file: 'ics213-ares.frm', title: 'ICS 213 (ARES)', layout: 'markers', trailingMarker: true,
    fields: [
      { id: 'title', label: 'Heading', span: 4, def: 'ICS 213 (ARES VERSION)' },
      { id: 'number', label: 'Number', span: 1 },
      { id: 'precedence', label: 'Precedence', span: 1 },
      { id: 'fromStation', label: 'From station', span: 1 },
      { id: 'check', label: 'Check', span: 1 },
      { id: 'placeOfOrigin', label: 'Place of origin', span: 2 },
      { id: 'timeFiled', label: 'Time filed', span: 1 },
      { id: 'dateFiled', label: 'Date filed (mm/dd/yyyy)', span: 1 },
      { id: 'hxb', label: 'HXB: cancel if not delivered within (hours)', span: 2, section: 'Handling instructions (choose one if required)' },
      { id: 'hxc', label: 'HXC: report date and time of delivery', span: 1 },
      { id: 'hxe', label: 'HXE: get reply from addressee', span: 1 },
      { id: 'to', label: 'To', span: 2 },
      { id: 'toPosition', label: 'Position', span: 2 },
      { id: 'from', label: 'From', span: 2 },
      { id: 'fromPosition', label: 'Position', span: 2 },
      { id: 'subject', label: 'Subject', span: 4 },
      { id: 'message', label: 'Message body', multi: true, span: 4, rows: 8 },
      { id: 'receivedFrom', label: 'Received from', span: 3 },
      { id: 'wordCount', label: 'Word count', span: 1 },
      { id: 'receivedBy', label: 'Received by', span: 2 },
      { id: 'receivedTime', label: 'Received time', span: 1 },
      { id: 'receivedDate', label: 'Received date (mm/dd/yyyy)', span: 1 },
      { id: 'replyWordCount', label: 'Word count', span: 1, section: 'Reply' },
      { id: 'replyFromStation', label: 'From station', span: 1 },
      { id: 'replyCheck', label: 'Check', span: 1 },
      { id: 'replyPlace', label: 'Place of origin', span: 1 },
      { id: 'replyTime', label: 'Time filed', span: 2 },
      { id: 'replyDate', label: 'Date filed (mm/dd/yyyy)', span: 2 },
      { id: 'reply', label: 'Reply', multi: true, span: 4, rows: 5 },
      { id: 'replyReceivedFrom', label: 'Received from', span: 2 },
      { id: 'initials', label: 'Initials', span: 1 },
      { id: 'position', label: 'Position', span: 1 },
    ],
  },
  {
    key: 'mars', file: 'mars.frm', title: 'MARS', layout: 'markers', trailingMarker: false,
    fields: [
      { id: 'email', label: 'Your email address', span: 2 },
      { id: 'marsCall', label: 'Your MARS call sign', span: 1 },
      { id: 'msgNr', label: 'Msg Nr', span: 1 },
      { id: 'relayTo', label: 'Relay to', span: 2 },
      { id: 'dtg', label: 'DTG', span: 1 },
      { id: 'fm', label: 'FM', span: 1 },
      { id: 'incidentName', label: 'Incident name', span: 4 },
      { id: 'to', label: 'To: name', span: 2 },
      { id: 'toPosition', label: 'Position', span: 2 },
      { id: 'from', label: 'From: name', span: 2 },
      { id: 'fromPosition', label: 'Position', span: 2 },
      { id: 'subject', label: 'Subject', span: 2 },
      { id: 'date', label: 'Date', span: 1 },
      { id: 'time', label: 'Time', span: 1 },
      { id: 'message', label: 'Message', multi: true, span: 4, rows: 6 },
      { id: 'approvedBy', label: 'Approved by: signature', span: 2 },
      { id: 'approvedPosition', label: 'Position', span: 2 },
      { id: 'reply', label: 'Reply', multi: true, span: 4, rows: 5 },
      { id: 'replySignature', label: 'Signature', span: 2 },
      { id: 'replyPosition', label: 'Position', span: 2 },
      { id: 'replyDate', label: 'Date', span: 2 },
      { id: 'replyTime', label: 'Time', span: 2 },
    ],
  },
];

const MARKER = 0xc0;
const byKey = Object.fromEntries(FORMS.map((f) => [f.key, f]));
export const formByKey = (key) => byKey[key];

// EasyPal checks the received name in this order with Pos(), so "x-ics213-ares.frm" is the ARES
// form even though it also contains "213-ares.frm"…, and "ics213.frm" never matches "ics213-1.frm".
const DETECT_ORDER = ['ics213-ares', 'ics213', 'ics213-1', 'default', 'mars'];
export function formOfName(name) {
  const n = (name || '').toLowerCase();
  for (const key of DETECT_ORDER) if (n.includes(byKey[key].file)) return byKey[key];
  return null;
}
export const isFormFile = (name) => !!formOfName(name);

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n) => String(n).padStart(2, '0');

// EasyPal names a saved form FormatDateTime('ddd-mmm-yyy-hh-mm-ss') + '-' + file, in local time;
// we use UTC, as for messages.
export function formFileName(key, date = new Date()) {
  const d = date;
  return `${DAYS[d.getUTCDay()]}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()}-` +
    `${two(d.getUTCHours())}-${two(d.getUTCMinutes())}-${two(d.getUTCSeconds())}-${byKey[key].file}`;
}

// The Default form's "Origin" box: "05 Dec 2026 22:41:07", UTC.
export function originTime(date = new Date()) {
  const d = date;
  return `${two(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`;
}

export function emptyValues(key) {
  return Object.fromEntries(byKey[key].fields.map((f) => [f.id, f.def || '']));
}

// ---------------------------------------------------------------- text <-> bytes
// Windows-1252 when every character fits (what EasyPal reads), else UTF-8 for the whole file.
const CP1252_HIGH = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';
function cp1252(text) {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80 || (c >= 0xa0 && c <= 0xff)) out[i] = c;
    else {
      const j = CP1252_HIGH.indexOf(text[i]);
      if (j < 0) return null;
      out[i] = 0x80 + j;
    }
  }
  return out;
}

const lineOf = (s) => s.replace(/\r?\n/g, ' ');            // one-line boxes can't hold a line break
const linesOf = (s) => s.replace(/\r\n?/g, '\n').replace(/\n+$/, '');

// values: { [field id]: string } -> the .frm file's bytes.
export function encodeForm(key, values) {
  const form = byKey[key];
  if (!form) throw new Error(`unknown form ${key}`);
  const parts = [];   // strings, and numbers for marker bytes
  const line = (s) => parts.push(s + '\r\n');
  form.fields.forEach((f, i) => {
    const v = String(values[f.id] ?? '');
    if (form.layout === 'lines') {
      // Plain ICS213: the message goes last, as many lines as it has (EasyPal writes Lines[i]).
      if (f.multi) { if (linesOf(v)) linesOf(v).split('\n').forEach(line); }
      else line(lineOf(v));
      return;
    }
    // A memo's Text is its lines each ending CRLF; Writeln adds one more.
    if (f.multi) line(linesOf(v) ? linesOf(v).replace(/\n/g, '\r\n') + '\r\n' : '');
    else line(lineOf(v));
    if (i < form.fields.length - 1 || form.trailingMarker) { parts.push(MARKER + i); parts.push('\r\n'); }
  });
  const text = parts.filter((p) => typeof p === 'string').join('');
  const ansi = cp1252(text);
  const enc = ansi ? cp1252 : (s) => new TextEncoder().encode(s);
  const chunks = parts.map((p) => (typeof p === 'number' ? Uint8Array.of(p) : enc(p)));
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

// bytes -> { form, values }. Lines are split on the bytes, so a marker line is found whatever
// the text's encoding; each line is then read as UTF-8 if valid, else Windows-1252.
export function decodeForm(name, bytes) {
  const form = formOfName(name);
  if (!form) return null;
  const lines = [];
  let start = 0;
  for (let i = 0; i <= bytes.length; i++) {
    if (i === bytes.length || bytes[i] === 0x0a) {
      let end = i;
      if (end > start && bytes[end - 1] === 0x0d) end--;
      lines.push(bytes.subarray(start, end));
      start = i + 1;
    }
  }
  if (lines.length && lines.at(-1).length === 0) lines.pop();   // after the final CRLF
  const text = (b) => {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return new TextDecoder('windows-1252').decode(b); }
  };
  const values = emptyValues(form.key);
  for (const f of form.fields) values[f.id] = '';
  if (form.layout === 'lines') {
    const single = form.fields.filter((f) => !f.multi);
    single.forEach((f, i) => { values[f.id] = lines[i] ? text(lines[i]) : ''; });
    const rest = lines.slice(single.length).map(text).join('\n');
    const memo = form.fields.find((f) => f.multi);
    if (memo) values[memo.id] = rest.replace(/\n+$/, '');
    return { form, values };
  }
  const isMarker = (b) => b.length === 1 && b[0] >= MARKER && b[0] < MARKER + form.fields.length;
  let field = 0, acc = [];
  const flush = () => {
    const f = form.fields[field];
    if (f) values[f.id] = acc.map(text).join('\n').replace(/\n+$/, '');
    field++;
    acc = [];
  };
  for (const l of lines) {
    if (isMarker(l)) flush();
    else acc.push(l);
  }
  if (acc.length || !form.trailingMarker) flush();
  return { form, values };
}
