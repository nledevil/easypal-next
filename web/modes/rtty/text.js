// RTTY text, with no page or modem: what Baudot can carry, callsigns in received text, and the
// macros. Tested in test/rtty.test.mjs.

// Baudot (ITA2 letters, US figures, as fldigi sends by default) has capitals, digits, space, new
// line and these. Anything else is left out when sending.
const FIGURES = "-'!:(\")#?&./;$,";
export function baudotChar(c) {
  return /^[A-Z0-9 \n]$/.test(c) || FIGURES.includes(c);
}

// The text as it will go out: capitals, CR LF as a new line, the rest dropped. Also says what was dropped.
export function sendableText(text) {
  const up = String(text).toUpperCase().replace(/\r\n?/g, '\n').replace(/\t/g, ' ');
  let out = '';
  const dropped = new Set();
  for (const c of up) {
    if (baudotChar(c)) out += c;
    else dropped.add(c);
  }
  return { text: out, dropped: [...dropped] };
}

// An amateur callsign: a prefix (one or two letters, a digit and one or two letters, or a letter,
// digit and letter) then a digit then one to four letters, with an optional /P-style part.
// RTTY's own words (RST, 599, 5NN, TU, 73) don't match.
const CALL = /^(?:[A-Z0-9]{1,4}\/)?(?:[A-Z]{1,2}|[0-9][A-Z]{1,2}|[A-Z][0-9][A-Z]?)[0-9][A-Z]{1,4}(?:\/[A-Z0-9]{1,4})?$/;
export function looksLikeCall(word) {
  return CALL.test(String(word).toUpperCase());
}

// Received text split into words and the spaces between them, each word marked if it looks like a
// callsign: [{text, call}]. Joining the texts gives back the input.
export function splitWords(text) {
  return String(text).split(/(\s+)/).filter((s) => s !== '').map((s) => ({ text: s, call: !/\s/.test(s) && looksLikeCall(s.replace(/[.,:;!?)(]+$/g, '').replace(/^[(]+/, '')) }));
}

// The callsign in a word clicked (without the punctuation around it), or ''.
export function callIn(word) {
  const w = String(word).toUpperCase().replace(/[.,:;!?)(]+$/g, '').replace(/^[(]+/, '');
  return looksLikeCall(w) ? w : '';
}

// What the receiver prints: CR dropped (LF makes the new line), the bell (figures S) dropped.
export function cleanRx(text) {
  return String(text).replace(/[\r\x07\0]/g, '');
}

// The macros. A new line before and after, as is usual on RTTY so the text starts on a clean line.
export function cqText(myCall) {
  const me = myCall || 'MYCALL';
  return `\nCQ CQ CQ DE ${me} ${me} ${me}\nCQ CQ CQ DE ${me} ${me} ${me} K\n`;
}
export function callDeText(call, myCall) {
  return `${call || 'CALL'} DE ${myCall || 'MYCALL'} `;
}

// Keeps the receive text to its last max characters, cutting at a line start where it can.
export function trimText(text, max = 20000) {
  if (text.length <= max) return text;
  const cut = text.length - max;
  const nl = text.indexOf('\n', cut);
  return text.slice(nl >= 0 && nl - cut < 200 ? nl + 1 : cut);
}
