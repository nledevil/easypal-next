// The B2F exchange (a Winlink session) over any byte link: the handshake (SID, ;FW, ;PQ/;PR secure login), proposal
// blocks (FC/FD, F> checksum, FS answers), the compressed transfers, turnover (FF/FQ), errors and timeouts.
// Ported from wl2k-go v1.0.2 (fbb/wl2k.go, b2f.go, handshake.go, secure.go, helpers.go; github.com/la5nta/wl2k-go
// commit 1d59b0a, MIT, Copyright Martin Hebnes Pedersen LA5NTA). See VENDORED.md. Nothing here opens a connection:
// the caller hands in `conn`, and the transport (telnet through a local relay, ARDOP, VARA...) is someone else's job.
//
// ---- API ------------------------------------------------------------------------------------------------------
//
// runSession({ conn, mycall, targetcall, locator, password, gzip = true, outbox, onReceived, onSent, log, ... })
//   The client side: we called a CMS or an RMS gateway (or a P2P station), which speaks first.
//   - conn: { read(): Promise<Uint8Array|null>, write(bytes): Promise<void>, close() }. read() gives the next chunk
//     of received bytes (any size) or null once the link is closed. close() may be called more than once and must
//     make a pending read() resolve (null is fine).
//   - mycall, targetcall, locator: strings ("K1ABC", "W1AW-10", "FN31pr"); calls are upper-cased.
//   - password: the Winlink account password, used only if the remote sends a ;PQ challenge, to compute the ;PR
//     answer. It is passed in per call and kept nowhere: not on any object, not in the log (the ;PR line is logged as
//     ";PR: ********"), not in errors or the summary.
//   - gzip: offer Pat's gzip ("G" in our SID). We send FD proposals only when this is on AND the remote's SID has G;
//     otherwise FC (LZHUF), so a station that only knows LZHUF never gets gzip. We accept FD only when we offered G
//     (an FD from a station we didn't offer G to is deferred, never decoded). In a browser without
//     CompressionStream/DecompressionStream gzip is off whatever this says (no G in the SID, FC only).
//   - outbox(info): Promise<Message[]> of messages (message.js Message) to send. Called at the start of each of our
//     turns, with info = { remoteForwarders: [calls the remote asked traffic for] }. MIDs already sent, rejected or
//     deferred in this session are left out of later turns, so the mailbox needn't do that itself. Invalid messages
//     are skipped (logged). At most 5 go in one block, Flash/Immediate/Priority first, then smallest first.
//   - onReceived(message, { mid, code }): async; called once a received message has arrived whole and parsed (and its
//     MID matches the proposal's; a mismatch is a protocol error and onReceived is not called). If it
//     throws, the session stops (the error is reported to the remote, as wl2k-go does).
//   - onSent(mid, { rejected }): async; called when the remote has confirmed a message (its next line after our
//     transfers starts its turn). rejected: true means the remote said it already has it (wl2k-go's SetSent(mid,
//     true)): the mailbox should treat it as sent too.
//   - log(line): optional; protocol lines as they pass ("> ..." sent, "< ..." received) and notes ("# ...").
//   Optional extras: answerInbound(proposal) -> '+' | '-' | '=' (accept, reject = "I already have it", defer; may be
//   async; default accept; a proposal whose sizes are over proposal.js's MAX_MESSAGE_BYTES / MAX_COMPRESSED_BYTES is
//   deferred before this is asked); ua = { name, version } for our SID (no dashes; default EasyPalNext 0.1);
//   timeoutMs (default 300000): give up if the remote sends nothing for this long (0 = never).
//   Returns Promise<summary>: { sent: [mids], received: [mids], rejected: [mids], deferred: [mids], inboundRejected,
//   inboundDeferred, remoteSid, remoteForwarders, pendingMessages }. sent/rejected/deferred are OUR messages, as the
//   remote answered them; inboundRejected/inboundDeferred are the remote's proposals we turned down.
//   On failure it throws a SessionError: .code is 'connLost' (link closed early), 'timeout', 'login' (secure login
//   failed or no password for a challenge), 'remote' (the remote sent a "***" error line), 'protocol' (the remote
//   broke the protocol: bad checksum, bad line, corrupt data) or 'handler' (outbox/onReceived/onSent threw);
//   .summary holds what was done before it failed (onSent/onReceived have been called for exactly those).
//   The connection is always closed when the session ends.
//
// answerSession({ conn, mycall, locator, gzip, outbox, onReceived, onSent, log, challenge, password, motd, forwarders,
//   ... }) — the answering side (wl2k-go's "master"), for tests and P2P: it speaks first (motd lines, ;FW, SID, ;PQ if
//   `challenge` is given, "; <target> DE <mycall> (<locator)>"), then lets the caller send first. With a challenge
//   it checks the caller's ;PR against `password` and refuses the session if it doesn't match.

import { MAX_BLOCK, PROPOSAL, ANSWER, buildSid, isSid, parseSid, sidHas, chooseProposalCode, proposalForMessage,
  proposalMessage, formatProposal, parseProposal, proposalChecksum, formatProposalAnswer, parseProposalAnswer,
  encodeTransfer, proposalSizeProblem } from './proposal.js';
import { gzipAvailable } from './gzip.js';
import { md5 } from './mid.js';
import { bytesToByteString, byteStringToBytes, decodeHeaderText, parseAddress } from './message.js';

export const MAX_PROPOSALS_PER_BLOCK = 5;
export const DEFAULT_TIMEOUT_MS = 300000;
const DEFAULT_UA = { name: 'EasyPalNext', version: '0.1' };

export class SessionError extends Error {
  constructor(message, code = 'protocol') { super(message); this.name = 'SessionError'; this.code = code; }
}

// ---- secure login (wl2k-go fbb/secure.go, itself from paclink-unix) ----------------------------------------------

// The salt from paclink-unix's source, as wl2k-go has it.
const SECURE_SALT = Uint8Array.of(
  77, 197, 101, 206, 190, 249, 93, 200, 51, 243, 93, 237, 71, 94, 239, 138, 68, 108, 70, 185, 225, 137, 217, 16,
  51, 122, 193, 48, 194, 195, 198, 175, 172, 169, 70, 84, 61, 62, 104, 186, 114, 52, 61, 168, 66, 129, 192, 208,
  187, 249, 232, 193, 41, 113, 41, 45, 240, 16, 29, 228, 208, 228, 61, 20);

/** The ;PR answer to a ;PQ challenge: MD5 of challenge + password (UTF-8) + salt, folded to 8 decimal digits. */
export function secureLoginResponse(challenge, password) {
  const enc = new TextEncoder();
  const a = enc.encode(String(challenge)), b = enc.encode(String(password));
  const payload = new Uint8Array(a.length + b.length + SECURE_SALT.length);
  payload.set(a); payload.set(b, a.length); payload.set(SECURE_SALT, a.length + b.length);
  const sum = md5(payload);
  payload.fill(0);
  let pr = sum[3] & 0x3f;
  for (let i = 2; i >= 0; i--) pr = (pr << 8) | sum[i];
  return String(pr).padStart(8, '0').slice(-8);
}

/** wl2k-go's IsLoginFailure: does this error say the secure login failed? */
export const isLoginFailure = (err) => !!err && (err.code === 'login' || /secure login failed/i.test(String(err.message || err)));

// ---- line helpers (wl2k-go fbb/helpers.go, handshake.go) -------------------------------------------------------

/** wl2k-go's errLine: "*** text" (or "* text") from the remote is an error; returns its text, or null. */
export function errLine(str) {
  if (!str || str[0] !== '*') return null;
  const idx = str.lastIndexOf('*');
  if (idx + 1 >= str.length) return null;
  return str.slice(idx + 1).trim();
}

/** wl2k-go's cleanString: trimmed, a leading NUL dropped; a trailing NUL drops two characters, as wl2k-go does. */
export function cleanString(str) {
  str = str.trim();
  if (str.length < 1) return str;
  if (str[0] === '\0') str = str.slice(1);
  if (str.length && str[str.length - 1] === '\0') str = str.slice(0, -2);
  return str;
}

/** ";FW: K1ABC N0XYZ|12345678" -> ['K1ABC', 'N0XYZ'] (password hashes of auxiliary addresses dropped). */
export function parseFW(line) {
  if (!line.startsWith(';FW: ')) throw new SessionError('Malformed forward line', 'protocol');
  return line.slice(5).split(' ').map((s) => parseAddress(s.split('|')[0]).addr);
}

/** ";PM: TO MID SIZE FROM SUBJECT" (a CMS's pending-message note) -> { to, mid, size, from, subject }. */
export function parsePM(str) {
  const s = str.startsWith(';PM: ') ? str.slice(5) : str;
  const parts = [];
  let rest = s;
  for (let i = 0; i < 4; i++) {
    const sp = rest.indexOf(' ');
    if (sp < 0) break;
    parts.push(rest.slice(0, sp));
    rest = rest.slice(sp + 1);
  }
  parts.push(rest);
  if (parts.length !== 5) throw new SessionError(`Unexpected number of fields (${parts.length}): ${s}`, 'protocol');
  const size = parseInt(parts[2], 10);
  return { to: parseAddress(parts[0]).addr, mid: parts[1], size: Number.isFinite(size) ? size : 0, from: parseAddress(parts[3]), subject: parts[4] };
}

// wl2k-go's message precedence from the title: Flash, Immediate, Priority, Routine.
function precedence(title) {
  if (title.includes('//WL2K Z/')) return 0;
  if (title.includes('//WL2K O/')) return 1;
  if (title.includes('//WL2K P/')) return 2;
  return 3;
}

/** wl2k-go's sortProposals: ascending compressed size (then MID), then stably by precedence. Sorts in place. */
export function sortProposals(props) {
  props.sort((a, b) => (a.compressedSize !== b.compressedSize ? a.compressedSize - b.compressedSize : (a.mid < b.mid ? -1 : a.mid > b.mid ? 1 : 0)));
  props.sort((a, b) => precedence(a.title) - precedence(b.title));
  return props;
}

// ---- reading the link ------------------------------------------------------------------------------------------

function withTimeout(promise, ms, what) {
  if (!ms) return promise;
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new SessionError(`Timed out waiting for ${what}`, 'timeout')), ms); }),
  ]).finally(() => clearTimeout(timer));
}

class LinkReader {
  constructor(conn, timeoutMs) { this.conn = conn; this.timeoutMs = timeoutMs; this.buf = new Uint8Array(0); this.pos = 0; this.eof = false; }
  async fill() {
    while (this.pos >= this.buf.length) {
      if (this.eof) throw new SessionError('Connection lost', 'connLost');
      const chunk = await withTimeout(this.conn.read(), this.timeoutMs, 'the remote station');
      if (chunk == null) { this.eof = true; throw new SessionError('Connection lost', 'connLost'); }
      this.buf = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
      this.pos = 0;
    }
  }
  async peek() { await this.fill(); return this.buf[this.pos]; }
  async readByte() { await this.fill(); return this.buf[this.pos++]; }
  /** Bytes up to the next \r (dropped), as a byte string. */
  async readLine() {
    let s = '';
    for (;;) {
      await this.fill();
      const cr = this.buf.indexOf(13, this.pos);
      const end = cr < 0 ? this.buf.length : cr;
      s += bytesToByteString(this.buf.subarray(this.pos, end));
      this.pos = end;
      if (cr >= 0) { this.pos++; return s; }
    }
  }
  async readUntil(byte) {
    let s = '';
    for (;;) {
      await this.fill();
      const at = this.buf.indexOf(byte, this.pos);
      const end = at < 0 ? this.buf.length : at;
      s += bytesToByteString(this.buf.subarray(this.pos, end));
      this.pos = end;
      if (at >= 0) { this.pos++; return s; }
    }
  }
}

// ---- the session -----------------------------------------------------------------------------------------------

class B2fSession {
  constructor(o, master) {
    if (!o.conn) throw new TypeError('conn is required');
    if (!o.mycall) throw new TypeError('mycall is required');
    this.master = master;
    this.conn = o.conn;
    this.mycall = String(o.mycall).toUpperCase();
    this.targetcall = String(o.targetcall || '').toUpperCase();
    this.locator = o.locator || '';
    // Offer G only if this runtime can actually gzip (CompressionStream/DecompressionStream; see gzip.js).
    this.gzip = o.gzip !== false && gzipAvailable();
    this.ua = o.ua || DEFAULT_UA;
    if (/-/.test(this.ua.name) || /-/.test(this.ua.version)) throw new TypeError('ua name and version must not contain dashes');
    this.outbox = o.outbox || (async () => []);
    this.onReceived = o.onReceived || (async () => {});
    this.onSent = o.onSent || (async () => {});
    this.answerInbound = o.answerInbound || (() => ANSWER.accept);
    this.logFn = typeof o.log === 'function' ? o.log : null;
    this.timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.motd = o.motd || [];
    this.localFW = master ? (o.forwarders ?? [this.mycall]) : [this.mycall];
    this.challenge = master ? (o.challenge || '') : '';
    this.rd = new LinkReader(this.conn, this.timeoutMs);
    this.remoteSid = '';
    this.remoteFW = [];
    this.remoteNoMsgs = false;
    this.quitSent = false;
    this.quitReceived = false;
    this.pending = new Map();
    this.handled = new Set(); // our MIDs answered in this session
    this.summary = { sent: [], received: [], rejected: [], deferred: [], inboundRejected: [], inboundDeferred: [], remoteSid: '', remoteForwarders: [], pendingMessages: [] };
  }

  log(s) { if (this.logFn) try { this.logFn(s); } catch { /* a logger must not break the session */ } }

  async write(str) {
    for (const line of str.split('\r')) if (line) this.log(`> ${line.startsWith(';PR:') ? ';PR: ********' : line}`);
    await this.writeBytes(byteStringToBytes(str));
  }
  async writeBytes(bytes) {
    try { await withTimeout(this.conn.write(bytes), this.timeoutMs, 'the link to take our data'); }
    catch (e) { if (e instanceof SessionError) throw e; throw new SessionError(`Connection lost (${e.message || e})`, 'connLost'); }
  }

  /** wl2k-go nextLineRemoteErr: a cleaned line; a "***" line throws if `remoteErr`. */
  async nextLine(remoteErr = true) {
    const line = cleanString(await this.rd.readLine());
    this.log(`< ${line}`);
    const e = errLine(line);
    if (remoteErr && e) throw new SessionError(e, /secure login failed/i.test(e) ? 'login' : 'remote');
    return line;
  }

  async handler(fn) {
    try { return await fn(); } catch (e) {
      if (e instanceof SessionError) throw e;
      throw new SessionError(`Mailbox error: ${e.message || e}`, 'handler');
    }
  }

  async run(password) {
    try {
      await this.handshake(password);
      password = undefined;
      this.summary.remoteSid = this.remoteSid;
      this.summary.remoteForwarders = this.remoteFW;
      if (this.gzip && sidHas(this.remoteSid, 'G')) this.log('# gzip compression (Pat\'s experiment) on in this session');
      for (let myTurn = !this.master; !this.done(); myTurn = !myTurn) {
        if (myTurn) this.quitSent = await this.handleOutbound();
        else this.quitReceived = await this.handleInbound();
      }
      return this.summary;
    } catch (e) {
      password = undefined;
      const err = e instanceof SessionError ? e : new SessionError(String(e.message || e), 'protocol');
      // As wl2k-go: a protocol error goes back to the remote as a "***" line before we hang up.
      if (!['connLost', 'timeout', 'remote'].includes(err.code)) {
        try { await withTimeout(this.conn.write(byteStringToBytes(`*** ${err.message}\r\n`)), 5000, 'the error line'); } catch { /* the link may be gone */ }
        this.log(`> *** ${err.message}`);
      }
      err.summary = this.summary;
      throw err;
    } finally {
      try { await this.conn.close(); } catch { /* already closed */ }
    }
  }

  done() { return this.quitReceived || this.quitSent; }

  // ---- handshake (wl2k-go handshake.go) ----

  async handshake(password) {
    if (this.master) {
      let s = '';
      for (const line of this.motd) s += `${line}\r`;
      await this.write(s + this.handshakeText(''));
    }
    const hs = await this.readHandshake();
    if (!hs.sid) throw new SessionError('No sid in handshake', 'protocol');
    this.remoteSid = hs.sid;
    this.remoteFW = hs.fw;
    if (!this.master) {
      let resp = '';
      if (hs.challenge) {
        if (!password) throw new SessionError('The station asked for a secure login (;PQ) but no password was given', 'login');
        resp = secureLoginResponse(hs.challenge, password);
      }
      await this.write(this.handshakeText(resp));
    } else if (this.challenge) {
      const want = secureLoginResponse(this.challenge, password ?? '');
      if (hs.response !== want) throw new SessionError('Secure login failed - account password does not match. - Disconnecting', 'login');
    }
  }

  // Our handshake lines (wl2k-go sendHandshake; master adds ;PQ when it challenges, and a ">" prompt at the end).
  handshakeText(response) {
    let s = '';
    if (!this.master || this.localFW.length) s += `;FW:${this.localFW.map((a) => ` ${a}`).join('')}\r`;
    s += `${buildSid(this.ua.name, this.ua.version, { gzip: this.gzip })}\r`;
    if (this.master && this.challenge) s += `;PQ: ${this.challenge}\r`;
    if (response) s += `;PR: ${response}\r`;
    s += `; ${this.targetcall} DE ${this.mycall} (${this.locator})${this.master ? '>' : ''}\r`;
    return s;
  }

  async readHandshake() {
    const data = { sid: '', fw: [], challenge: '', response: '' };
    for (;;) {
      if ((await this.rd.peek()) === 0x46 /* F */ && this.master) return data; // the caller's first command
      // Remote "***" lines are not errors here: a CMS sends lines like "*** MTD Stats ...".
      const line = await this.nextLine(false);
      if (isSid(line)) {
        data.sid = parseSid(line);
        if (!sidHas(data.sid, 'B2')) throw new SessionError('Remote does not support B2 Forwarding Protocol', 'protocol');
      } else if (line.startsWith(';FW')) data.fw = parseFW(line);
      else if (line.startsWith(';PQ')) data.challenge = line.slice(5);
      else if (line.startsWith(';PR')) data.response = line.slice(5);
      else if (line.endsWith('>')) return data; // prompt
    }
  }

  // ---- our turn (wl2k-go b2f.go handleOutbound/sendOutbound) ----

  async outboundProposals() {
    const msgs = await this.handler(() => this.outbox({ remoteForwarders: [...this.remoteFW] }));
    const code = chooseProposalCode(this.remoteSid, { gzip: this.gzip });
    const props = [];
    for (const m of msgs || []) {
      if (!m || this.handled.has(m.mid)) continue;
      try {
        props.push(await proposalForMessage(m, code));
      } catch (e) {
        this.log(`# Ignoring invalid outbound message '${m.mid}': ${e.message}`);
      }
    }
    return sortProposals(props);
  }

  async handleOutbound() {
    const outbound = (await this.outboundProposals()).slice(0, MAX_PROPOSALS_PER_BLOCK);
    if (outbound.length === 0) {
      await this.write(`${this.remoteNoMsgs ? 'FQ' : 'FF'}\r`);
      return this.remoteNoMsgs;
    }
    const sent = await this.sendOutbound(outbound);
    // Rejected: the remote already has them; safe to report now even if something fails later.
    for (const [mid, rej] of sent) {
      if (!rej) continue;
      this.summary.rejected.push(mid);
      sent.delete(mid);
      await this.handler(() => this.onSent(mid, { rejected: true }));
    }
    // The remote's next turn starts with F or ; : that confirms our transfers arrived.
    const p = await this.rd.peek();
    if (p !== 0x46 && p !== 0x3b) {
      const line = await this.nextLine();
      throw new SessionError(`Unexpected response: '${line}'`, 'protocol');
    }
    for (const mid of sent.keys()) {
      this.summary.sent.push(mid);
      await this.handler(() => this.onSent(mid, { rejected: false }));
    }
    return false;
  }

  async sendOutbound(outbound) {
    const lines = outbound.map(formatProposal);
    const sum = proposalChecksum(lines).toString(16).toUpperCase().padStart(2, '0');
    await this.write(lines.map((l) => `${l}\r`).join('') + `F> ${sum}\r`);
    let reply = '';
    while (!reply) {
      const line = await this.nextLine();
      if (line.startsWith('FS ')) reply = line;
      else if (line.startsWith(';PM')) this.notePending(line);
      else if (line.startsWith(';')) continue;
      else throw new SessionError(`Expected proposal answer from remote. Got: '${line}'`, 'protocol');
    }
    let answers;
    try { answers = parseProposalAnswer(reply, outbound.length); } catch (e) { throw new SessionError(`Unable to parse proposal answer: ${e.message}`, 'protocol'); }
    if (answers.length !== outbound.length) throw new SessionError(`Got ${answers.length} answers for ${outbound.length} proposals`, 'protocol');
    const sent = new Map(); // mid -> rejected
    const transfers = [];
    outbound.forEach((prop, i) => {
      const { answer, offset } = answers[i];
      this.handled.add(prop.mid);
      if (answer === ANSWER.defer) { this.summary.deferred.push(prop.mid); this.log(`# Remote deferred ${prop.mid}`); }
      else if (answer === ANSWER.reject) { sent.set(prop.mid, true); this.log(`# Remote already has ${prop.mid}`); }
      else {
        if (offset >= prop.compressedSize) throw new SessionError(`Remote asked for ${prop.mid} from offset ${offset}, past its end`, 'protocol');
        transfers.push({ ...prop, offset });
        sent.set(prop.mid, false);
      }
    });
    for (const prop of transfers) {
      this.log(`# Sending ${prop.mid} [${prop.title}] (${prop.code === PROPOSAL.gzip ? 'gzip' : 'LZHUF'}, ${prop.compressedSize} bytes${prop.offset ? `, from ${prop.offset}` : ''})`);
      await this.writeBytes(encodeTransfer(prop, { blockSize: MAX_BLOCK }));
    }
    return sent;
  }

  notePending(line) {
    try { const pm = parsePM(line); this.pending.set(pm.mid, pm); this.summary.pendingMessages.push(pm); } catch { /* ignored, as wl2k-go */ }
  }

  // ---- their turn (wl2k-go b2f.go handleInbound) ----

  async handleInbound() {
    const checksum = [];
    const proposals = [];
    let quit = false;
    for (;;) {
      const line = await this.nextLine();
      if (line.startsWith(';PM')) { this.notePending(line); continue; }
      if (line === '' || line[0] === ';') continue;
      if (line.length < 2 || line[0] !== 'F') throw new SessionError(`Got unexpected protocol line: '${line}'`, 'protocol');
      const cmd = line.slice(0, 2);
      if (['FA', 'FB', 'FC', 'FD'].includes(cmd)) {
        checksum.push(line);
        let prop;
        try { prop = parseProposal(line); } catch (e) { throw new SessionError(`Unable to parse proposal: ${e.message}`, 'protocol'); }
        proposals.push(prop);
        if (proposals.length > 2 * MAX_PROPOSALS_PER_BLOCK) throw new SessionError('Too many proposals in one block', 'protocol');
      } else if (cmd === 'FF') { this.remoteNoMsgs = true; break; }
      else if (cmd === 'FQ') { quit = true; break; }
      else if (cmd === 'F>') {
        const ours = proposalChecksum(checksum);
        const theirsText = line.slice(3).trim();
        const theirs = /^[0-9a-fA-F]{1,2}$/.test(theirsText) ? parseInt(theirsText, 16) : NaN;
        if (theirs !== ours) throw new SessionError(`Checksum error (${ours}-${Number.isNaN(theirs) ? theirsText : theirs})`, 'protocol');
        if (proposals.length === 0) { this.remoteNoMsgs = true; return false; }
        this.remoteNoMsgs = false;
        this.log(`# ${proposals.length} proposal(s) received`);
        await this.answerProposals(proposals);
        break; // turnover is implied
      } else throw new SessionError(`Unknown protocol command ${line[1]}`, 'protocol');
    }
    for (const prop of proposals) {
      if (prop.answer !== ANSWER.accept) continue;
      await this.readCompressed(prop);
      let msg;
      try { msg = await proposalMessage(prop); } catch (e) { throw new SessionError(`Unable to decode ${prop.mid}: ${e.message}`, 'protocol'); }
      // The message must be the one proposed: a different MID inside would defeat the mailbox's duplicate check.
      if (msg.mid !== prop.mid) throw new SessionError(`Proposed ${prop.mid} but the message inside is ${msg.mid || '(no MID)'}`, 'protocol');
      await this.handler(() => this.onReceived(msg, { mid: prop.mid, code: prop.code }));
      this.summary.received.push(prop.mid);
    }
    return quit;
  }

  async answerProposals(proposals) {
    const seen = new Set();
    for (const p of proposals) {
      if (seen.has(p.mid)) { p.answer = ANSWER.defer; this.log(`# Deferring duplicate ${p.mid}`); }
      else if (p.code !== PROPOSAL.lzhuf && p.code !== PROPOSAL.gzip) { p.answer = ANSWER.defer; this.log(`# Deferring ${p.mid || '?'} (unsupported format)`); }
      else if (p.code === PROPOSAL.gzip && !this.gzip) { p.answer = ANSWER.defer; this.log(`# Deferring ${p.mid}: gzip proposed but we didn't offer it`); }
      else if (proposalSizeProblem(p)) { p.answer = ANSWER.defer; this.log(`# Deferring ${p.mid}: ${proposalSizeProblem(p)}`); }
      else {
        const a = await this.handler(() => this.answerInbound({ ...p }));
        p.answer = [ANSWER.accept, ANSWER.reject, ANSWER.defer].includes(a) ? a : ANSWER.defer;
      }
      if (p.mid) seen.add(p.mid);
      if (p.answer === ANSWER.reject) this.summary.inboundRejected.push(p.mid);
      if (p.answer === ANSWER.defer && p.mid) this.summary.inboundDeferred.push(p.mid);
    }
    await this.write(`${formatProposalAnswer(proposals.map((p) => p.answer))}\r`);
  }

  // wl2k-go readCompressed, on the stream.
  async readCompressed(p) {
    const c = await this.rd.readByte();
    if (c === 0x2a) { // '*'
      const line = cleanString(await this.rd.readLine());
      throw new SessionError(`Got error from CMS: ${line}`, 'remote');
    }
    if (c !== 1) throw new SessionError(`First byte not as expected, got ${c}`, 'protocol');
    const headLen = await this.rd.readByte();
    const rawTitle = await this.rd.readUntil(0);
    const offStr = await this.rd.readUntil(0);
    if (headLen !== rawTitle.length + offStr.length + 2) throw new SessionError(`Header length mismatch: expected ${headLen}, got ${rawTitle.length + offStr.length + 2}`, 'protocol');
    if (!/^\d+$/.test(offStr)) throw new SessionError(`Offset header not parseable as integer: ${offStr}`, 'protocol');
    if (+offStr !== (p.offset || 0)) throw new SessionError(`Expected offset ${p.offset || 0}, got ${offStr}`, 'protocol');
    p.title = decodeHeaderText(rawTitle);
    this.log(`# Receiving ${p.mid} [${p.title}] (${p.code === PROPOSAL.gzip ? 'gzip' : 'LZHUF'}, ${p.compressedSize} bytes)`);
    const data = new Uint8Array(p.compressedSize);
    let n = 0, sum = 0;
    for (;;) {
      const b = await this.rd.readByte();
      if (b === 2) { // STX
        const len = (await this.rd.readByte()) || 256;
        if (n + len > p.compressedSize) throw new SessionError('More data than the proposal said', 'protocol');
        for (let i = 0; i < len; i++) { const x = await this.rd.readByte(); data[n++] = x; sum = (sum + x) & 0xff; }
      } else if (b === 4) { // EOT
        sum = (sum + (await this.rd.readByte())) & 0xff;
        if (sum !== 0) throw new SessionError('Bad checksum', 'protocol');
        if (n !== p.compressedSize) throw new SessionError('Length mismatch after EOT', 'protocol');
        p.compressedData = data;
        return;
      } else throw new SessionError(`Unexpected byte in compressed stream: ${b}`, 'protocol');
    }
  }
}

/** The client side of a B2F exchange (see the header). Resolves to the summary; throws SessionError. */
export async function runSession({ password, ...opts }) {
  return new B2fSession(opts, false).run(password);
}

/** The answering side (wl2k-go's master), for tests and P2P (see the header). */
export async function answerSession({ password, ...opts }) {
  return new B2fSession(opts, true).run(password);
}
