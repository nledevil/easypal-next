// B2F proposals, their answers and checksum, the SID's feature flags, the choice of compression, and the framing
// of a compressed message on the link. Follows wl2k-go v1.0.2 (fbb/proposal.go, b2f.go, handshake.go, wl2k.go;
// github.com/la5nta/wl2k-go commit 1d59b0a, MIT, Copyright Martin Hebnes Pedersen LA5NTA; ported to JavaScript).
// The session state machine (handshake, turnover, FF/FQ) is in session.js.
//
// Compression. Every B2F station handles "C" proposals: LZHUF with its CRC16 and length header (lzhuf.js).
// Pat's gzip experiment adds:
//   - a "G" in the SID, put just before the closing "$": [PAT-1.0-B2FHMG$] says "I accept D proposals";
//   - "D" proposals, the same line as C (FD EM <MID> <size> <compressed size> 0) but the data is a plain gzip
//     stream (RFC 1952) with no CRC or length header of its own.
// A sender uses D only if it has gzip switched on and the remote's SID has G; otherwise C. So a station that only
// knows LZHUF (no G in its SID) never gets a D proposal. A receiver accepts C and D (wl2k-go accepts D whether or not
// it offers G itself) and defers anything else.

import { compress as lzhufCompress, decompress as lzhufDecompress } from './lzhuf.js';
import { gzip, gunzip } from './gzip.js';
import { qEncode, decodeHeaderText, bytesToByteString, byteStringToBytes, Message, B2fError } from './message.js';

// Size limits for what a remote proposes to us. A proposal's sizes come from the other station and are not trusted:
// a size that isn't a plain decimal safe integer makes the proposal line malformed (a protocol error); a size over
// these limits is deferred ("FS =", so the sender keeps the message) before we answer, and nothing is read for it.
// Our own choice, not a number from Pat or the Winlink spec (wl2k-go sets no limit; Winlink's own clients cap
// messages far lower than this): Winlink traffic is a few kilobytes and attachments are small (compose.js warns
// above ATTACHMENT_WARN_BYTES), and over radio even 1 MB takes hours, so 8 MiB is generous for a real message
// while a hostile peer can't make the page allocate or inflate more than that.
export const MAX_MESSAGE_BYTES = 8 << 20;      // a proposal's (uncompressed) size
export const MAX_COMPRESSED_BYTES = 8 << 20;   // a proposal's compressed size

/** Why a parsed proposal is too large to accept (a short reason), or '' if its sizes are within the limits. */
export function proposalSizeProblem(p) {
  if (!Number.isSafeInteger(p.size) || !Number.isSafeInteger(p.compressedSize) || p.size < 0 || p.compressedSize < 0) return 'bad size';
  if (p.size > MAX_MESSAGE_BYTES) return `size ${p.size} over the ${MAX_MESSAGE_BYTES}-byte limit`;
  if (p.compressedSize > MAX_COMPRESSED_BYTES) return `compressed size ${p.compressedSize} over the ${MAX_COMPRESSED_BYTES}-byte limit`;
  return '';
}

export const PROPOSAL = { basic: 'B', ascii: 'A', lzhuf: 'C', gzip: 'D' };
export const ANSWER = { accept: '+', reject: '-', defer: '=' };

// SID feature codes (wl2k-go fbb/handshake.go).
export const SID_CODES = { b2f: 'B2', fbbBasic: 'F', hierarchical: 'H', mid: 'M', bid: '$', gzip: 'G' };
const LOCAL_SID = 'B2FHM$';

/** Our SID line, as wl2k-go writes it (without the trailing \r): "[name-version-B2FHM$]", or B2FHMG$ with gzip. */
export function buildSid(appName, appVersion, { gzip: withGzip = true } = {}) {
  const sid = withGzip ? `${LOCAL_SID.slice(0, -1)}G$` : LOCAL_SID;
  return `[${appName}-${appVersion}-${sid}]`;
}
export const isSid = (line) => line.startsWith('[') && line.endsWith(']');
/** The feature codes of a SID line, upper case ("[WL2K-5.0-B2FWIHJM$]" -> "B2FWIHJM$"). Throws on a bad line. */
export function parseSid(line) {
  const m = /\[.*-(.*)\]/.exec(line);
  if (!m) throw new B2fError(`Bad SID line: ${line}`, 'SID');
  return m[1].toUpperCase();
}
/** wl2k-go's sid.Has: a plain substring test on the codes. */
export const sidHas = (codes, code) => codes.includes(code.toUpperCase());

/**
 * Which proposal code to send with: 'D' (gzip) if we have gzip switched on and the remote's SID offers G,
 * else 'C' (LZHUF). `remoteSid` is the remote's codes or its whole SID line.
 */
export function chooseProposalCode(remoteSid, { gzip: withGzip = true } = {}) {
  const codes = isSid(remoteSid) ? parseSid(remoteSid) : remoteSid.toUpperCase();
  return withGzip && sidHas(codes, SID_CODES.gzip) ? PROPOSAL.gzip : PROPOSAL.lzhuf;
}

// ---- proposals ---------------------------------------------------------------------------------------------

/**
 * A proposal for message bytes `data`, compressed with `code` ('C' LZHUF, 'D' gzip). `title` is the subject as
 * text ("No title" if empty). Returns { code, msgType, mid, title, size, compressedSize, compressedData, offset }.
 */
export async function createProposal({ mid, title, data, code = PROPOSAL.lzhuf }) {
  if (code !== PROPOSAL.lzhuf && code !== PROPOSAL.gzip) throw new B2fError(`Can't make a proposal of type ${code}`, 'Proposal');
  const compressedData = code === PROPOSAL.gzip ? await gzip(data) : lzhufCompress(data);
  return { code, msgType: 'EM', mid, title: title || 'No title', size: data.length, compressedSize: compressedData.length, compressedData, offset: 0 };
}

/** A proposal for a Message (wl2k-go's Message.Proposal); the message must pass validate(). */
export async function proposalForMessage(message, code = PROPOSAL.lzhuf) {
  message.validate();
  return createProposal({ mid: message.mid, title: message.subject(), data: message.toBytes(), code });
}

/** The message bytes a received proposal carries (its compressedData filled in by decodeTransfer). */
export async function proposalData(prop) {
  if (!prop.compressedData || prop.compressedData.length !== prop.compressedSize) throw new B2fError('Proposal data incomplete', 'Proposal');
  // Never inflate more than the proposal said (or the limit, if it said 0): a gzip bomb or a lying LZHUF length
  // header stops there instead of filling memory.
  const limit = prop.size > 0 ? Math.min(prop.size, MAX_MESSAGE_BYTES) : MAX_MESSAGE_BYTES;
  const data = prop.code === PROPOSAL.gzip ? await gunzip(prop.compressedData, { maxBytes: limit }) : lzhufDecompress(prop.compressedData, { maxSize: limit });
  if (prop.size && data.length !== prop.size) throw new B2fError(`Message is ${data.length} bytes, the proposal said ${prop.size}`, 'Proposal');
  return data;
}

/** The Message a received proposal carries. */
export async function proposalMessage(prop) { return Message.parse(await proposalData(prop)); }

/** The proposal line, as wl2k-go sends it (without \r): "FC EM <MID> <size> <compressed size> 0". */
export function formatProposal(p) {
  return `F${p.code} ${p.msgType || 'EM'} ${p.mid} ${p.size} ${p.compressedSize} 0`;
}

/**
 * Parses a proposal line. C and D lines give { code, msgType, mid, size, compressedSize, offset: 0 }; A and B
 * (old FBB forms Winlink doesn't use) give { code, supported: false }. Throws B2fError on anything else.
 */
export function parseProposal(line) {
  if (line.length < 2 || line[0] !== 'F') throw new B2fError(`Not a proposal: ${line}`, 'Proposal');
  const code = line[1];
  if (code === PROPOSAL.ascii || code === PROPOSAL.basic) return { code, supported: false };
  if (code !== PROPOSAL.lzhuf && code !== PROPOSAL.gzip) throw new B2fError(`Unsupported proposal code '${code}'`, 'Proposal');
  if (line.length < 4) throw new B2fError('Unexpected end of proposal line', 'Proposal');
  const parts = line.slice(3).split(' ');
  if (parts.length < 5) throw new B2fError(`Malformed proposal: ${line.slice(2)}`, 'Proposal');
  if (parts.length > 5) throw new B2fError(`Too many parts in proposal: ${line}`, 'Proposal');
  const [msgType, mid, size, csize] = parts;
  if (msgType !== 'EM' && msgType !== 'CM') throw new B2fError(`Expected message type CM or EM, but found ${msgType}`, 'Proposal');
  // wl2k-go reads a bad number as 0; we refuse the line instead.
  // Sizes must be plain decimal safe integers: a 400-digit field would otherwise become Infinity.
  if (!/^\d{1,15}$/.test(size) || !/^\d{1,15}$/.test(csize) || mid === '') throw new B2fError(`Malformed proposal: ${line}`, 'Proposal');
  return { code, msgType, mid, size: +size, compressedSize: +csize, offset: 0 };
}

/** The checksum of a block of proposal lines: the sum of their characters and a \r each, negated, low byte. */
export function proposalChecksum(lines) {
  let sum = 0;
  for (const line of lines) {
    for (const ch of line) sum += ch.codePointAt(0);
    sum += 13;
  }
  return -sum & 0xff;
}

/** The lines to send for a block of proposals (at most 5), ending with the "F> XX" checksum line. */
export function formatProposalBlock(props) {
  if (props.length === 0 || props.length > 5) throw new B2fError('A proposal block holds 1 to 5 proposals', 'Proposal');
  const lines = props.map(formatProposal);
  return [...lines, `F> ${proposalChecksum(lines).toString(16).toUpperCase().padStart(2, '0')}`];
}

/**
 * Parses a received block: proposal lines (FA..FD) and the "F> XX" line that ends it; comment lines (";...")
 * and empty lines are skipped, as wl2k-go does. Throws on a bad checksum or an unknown line.
 */
export function parseProposalBlock(lines) {
  const props = [];
  const seen = [];
  for (const line of lines) {
    if (line === '' || line[0] === ';') continue;
    if (/^F[ABCD]/.test(line)) { seen.push(line); props.push(parseProposal(line)); continue; }
    if (line.startsWith('F>')) {
      const theirs = parseInt(line.slice(3), 16);
      const ours = proposalChecksum(seen);
      if (!/^[0-9a-fA-F]{1,2}$/.test(line.slice(3).trim()) || theirs !== ours) {
        throw new B2fError(`Checksum error (${ours}-${Number.isNaN(theirs) ? line.slice(3) : theirs})`, 'Proposal');
      }
      return props;
    }
    throw new B2fError(`Got unexpected protocol line: '${line}'`, 'Proposal');
  }
  throw new B2fError('Proposal block has no F> line', 'Proposal');
}

/**
 * Our answers to a received block, as wl2k-go chooses before asking the user's handler: a MID already proposed in
 * this block is deferred, an unsupported format (A/B, or unknown) is deferred, a size over the limits is deferred; the rest get `decide(prop)`
 * (default accept). Returns the answer characters.
 */
export function answerProposals(props, decide = () => ANSWER.accept) {
  const seen = new Set();
  return props.map((p) => {
    let a;
    if (seen.has(p.mid)) a = ANSWER.defer;
    else if (p.code !== PROPOSAL.lzhuf && p.code !== PROPOSAL.gzip) a = ANSWER.defer;
    else if (proposalSizeProblem(p)) a = ANSWER.defer;
    else a = decide(p);
    if (p.mid) seen.add(p.mid);
    return a;
  });
}
export const formatProposalAnswer = (answers) => `FS ${answers.join('')}`;

/**
 * Parses an "FS ..." answer for `count` proposals: [{ answer: '+'|'-'|'=', offset }]. Accepts the other
 * stations' letters too (Y/N/L/H/R, and A or ! with an offset), as wl2k-go does.
 */
export function parseProposalAnswer(line, count) {
  let s = line.startsWith('FS ') ? line.slice(3) : line;
  const out = [];
  while (s.length) {
    if (out.length >= count) throw new B2fError('Got answer for more proposals than expected', 'Answer');
    const c = s[0];
    s = s.slice(1);
    if ('Yy+'.includes(c)) out.push({ answer: ANSWER.accept, offset: 0 });
    else if ('NnRr-'.includes(c)) out.push({ answer: ANSWER.reject, offset: 0 });
    else if ('Ll=Hh'.includes(c)) out.push({ answer: ANSWER.defer, offset: 0 });
    else if ('Aa!'.includes(c)) {
      const m = /^\d+/.exec(s);
      if (!m) throw new B2fError('Got offset request without offset index', 'Answer');
      let offset = +m[0];
      s = s.slice(m[0].length);
      if (offset > 999999) offset = 0; // beyond what B2F can say; wl2k-go ignores it
      out.push({ answer: ANSWER.accept, offset });
    } else throw new B2fError(`Invalid character (${c}) in proposal answer line`, 'Answer');
  }
  return out;
}

// ---- a compressed message on the link -----------------------------------------------------------------------

const SOH = 1, STX = 2, EOT = 4, NUL = 0;
export const MAX_BLOCK = 125; // wl2k-go's block size (fits AX.25 with paclen 128)

/**
 * The bytes that carry an accepted proposal (wl2k-go's writeCompressed): SOH, header length, the title Q-encoded
 * in UTF-8, NUL, the offset, NUL; the compressed data from the offset in STX blocks of up to 125 bytes; EOT and a
 * checksum byte (the negated sum of the data bytes).
 */
export function encodeTransfer(prop, { blockSize = MAX_BLOCK } = {}) {
  const offset = prop.offset || 0;
  if (!prop.compressedData || prop.compressedSize < 6) throw new B2fError('Invalid compressed data', 'Transfer');
  const title = qEncode('utf-8', prop.title || 'No title');
  const off = String(offset);
  const headLen = title.length + off.length + 2;
  if (headLen > 255) throw new B2fError('Title too long for the transfer header', 'Transfer');
  const data = prop.compressedData.subarray(offset);
  const out = [SOH, headLen, ...byteStringToBytes(title), NUL, ...byteStringToBytes(off), NUL];
  let sum = 0;
  for (let i = 0; i < data.length; i += blockSize) {
    const block = data.subarray(i, i + blockSize);
    out.push(STX, block.length);
    for (const b of block) { out.push(b); sum += b; }
  }
  out.push(EOT, -sum & 0xff);
  return Uint8Array.from(out);
}

/**
 * Reads one compressed message from received bytes (wl2k-go's readCompressed) for the proposal `prop` (its
 * compressedSize and offset). Returns { title, offset, compressedData, consumed }. Throws B2fError on any framing,
 * length or checksum error, or if the bytes end early.
 */
export function decodeTransfer(bytes, prop) {
  let at = 0;
  const need = (n) => { if (at + n > bytes.length) throw new B2fError('Transfer cut short', 'Transfer'); };
  need(1);
  const first = bytes[at++];
  if (first === 0x2a) { // '*': an error line from the CMS
    const end = bytes.indexOf(13, at);
    throw new B2fError(`Got error from CMS: ${bytesToByteString(bytes.subarray(at, end < 0 ? bytes.length : end))}`, 'Transfer');
  }
  if (first !== SOH) throw new B2fError(`First byte not as expected, got ${first}`, 'Transfer');
  need(1);
  const headLen = bytes[at++];
  const readZ = () => {
    const z = bytes.indexOf(NUL, at);
    if (z < 0) throw new B2fError('Transfer cut short', 'Transfer');
    const s = bytesToByteString(bytes.subarray(at, z));
    at = z + 1;
    return s;
  };
  const rawTitle = readZ();
  const offStr = readZ();
  if (headLen !== rawTitle.length + offStr.length + 2) {
    throw new B2fError(`Header length mismatch: expected ${headLen}, got ${rawTitle.length + offStr.length + 2}`, 'Transfer');
  }
  if (!/^\d+$/.test(offStr)) throw new B2fError(`Offset header not parseable as integer: ${offStr}`, 'Transfer');
  const offset = +offStr;
  if (offset !== (prop.offset || 0)) throw new B2fError(`Expected offset ${prop.offset || 0}, got ${offset}`, 'Transfer');
  const data = [];
  let sum = 0;
  for (;;) {
    need(1);
    const c = bytes[at++];
    if (c === STX) {
      need(1);
      const len = bytes[at++] || 256;
      need(len);
      for (let i = 0; i < len; i++) { const b = bytes[at++]; data.push(b); sum = (sum + b) & 0xff; }
      if (data.length > prop.compressedSize) throw new B2fError('More data than the proposal said', 'Transfer');
    } else if (c === EOT) {
      need(1);
      sum = (sum + bytes[at++]) & 0xff;
      if (sum !== 0) throw new B2fError('Bad checksum', 'Transfer');
      if (data.length !== prop.compressedSize) throw new B2fError('Length mismatch after EOT', 'Transfer'); // offsets aren't received, as in wl2k-go
      return { title: decodeHeaderText(rawTitle), offset, compressedData: Uint8Array.from(data), consumed: at };
    } else throw new B2fError(`Unexpected byte in compressed stream: ${c}`, 'Transfer');
  }
}
