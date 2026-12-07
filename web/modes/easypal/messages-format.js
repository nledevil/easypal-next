// EasyPal's text messages as files: the name, the bytes sent and the text received. No browser
// APIs, so the tests run in Node; messages.js puts them on the page.

// EasyPal's "Send Text" goes out as an ordinary file whose name ends in "-chat.chat"; EasyPal and
// QSSTV show a received .chat or .txt file as a message instead of a picture. The EasyPal binary
// builds the name from FormatDateTime('ddd-dd-mmm-yyy-hh-mm') and puts "de <call>" in the text.
// We add seconds to the name: the transport ID is a hash of the name, and two messages in the same
// minute must not look like one file to a receiver. Receivers go by the ".chat" suffix only.
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n) => String(n).padStart(2, '0');

export const MAX_MESSAGE = 2000;   // characters

export function chatFileName(date = new Date()) {
  const d = date;
  return `${DAYS[d.getUTCDay()]}-${two(d.getUTCDate())}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()}-` +
    `${two(d.getUTCHours())}-${two(d.getUTCMinutes())}-${two(d.getUTCSeconds())}-chat.chat`;
}

export const isMessageFile = (name) => /\.(chat|txt)$/i.test(name || '');

// "de CALL" line, then the text, CRLF line ends (EasyPal is a Windows program). Plain ASCII stays
// ASCII; anything else goes as UTF-8, which old EasyPal shows as odd characters.
export function encodeMessage(callsign, text) {
  const body = `de ${callsign}\r\n${text.replace(/\r?\n/g, '\r\n').trimEnd()}\r\n`;
  return new TextEncoder().encode(body);
}

// Bytes -> text. UTF-8 if it is valid UTF-8, else Windows-1252 (what EasyPal, a Delphi 7 program,
// writes). A first line "de <the sender's call>" is dropped: the page shows the callsign anyway.
export function decodeMessage(bytes, callsign = '') {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder('windows-1252').decode(bytes);
  }
  text = text.replace(/\r\n?/g, '\n').replace(/\0+$/, '').trim();
  const first = text.split('\n', 1)[0].trim();
  if (/^de\s+\S+$/i.test(first) && (!callsign || first.slice(3).trim().toUpperCase() === callsign.toUpperCase())) {
    text = text.slice(text.indexOf('\n') + 1 || text.length).trim();
  }
  return text;
}
