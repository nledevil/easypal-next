// Winlink B2F session (handshake, secure login, proposals, transfers, turnover, errors):
//   node web/test/winlink-session.test.mjs
// Everything runs in memory: our client (runSession) against our answering side (answerSession) or a scripted
// remote that replays wl2k-go v1.0.2's own session tests (fbb/wl2k_test.go, with test calls in place of real ones).
// Secure-login vectors are wl2k-go's fbb/secure_test.go. Nothing here opens a network connection.
import {
  runSession, answerSession, secureLoginResponse, isLoginFailure, errLine, parseFW, parsePM, sortProposals, SessionError,
  Message, createProposal, encodeTransfer, proposalChecksum, buildSid, MAX_MESSAGE_BYTES, PROPOSAL,
} from '../winlink/index.js';
import zlib from 'node:zlib';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const latin1 = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const text = (b) => String.fromCharCode(...b);
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const prng = (seed) => () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 16) & 0xff;
const DATE = new Date(Date.UTC(2026, 11, 8, 12, 0, 0));

/**
 * An in-memory link: two ends with the session's conn API. Each write is cut into pieces of 1..maxChunk bytes so
 * the reader sees arbitrary boundaries; tap.ab / tap.ba record everything each way. dropAfter: { dir, bytes } closes
 * the link once that many bytes have gone that way (the rest of that write is lost), like a link failing mid-block.
 */
function link({ maxChunk = 0, seed = 1, dropAfter = null } = {}) {
  const sides = [{ q: [], waiters: [] }, { q: [], waiters: [] }];
  const tap = { ab: [], ba: [] };
  const rnd = prng(seed);
  let closed = false;
  const closeAll = () => { if (closed) return; closed = true; for (const s of sides) while (s.waiters.length) s.waiters.shift()(null); };
  const deliver = (s, chunk) => { if (s.waiters.length) s.waiters.shift()(chunk); else s.q.push(chunk); };
  const end = (me, them, dir) => ({
    closes: 0,
    async read() { if (me.q.length) return me.q.shift(); if (closed) return null; return new Promise((r) => me.waiters.push(r)); },
    async write(bytes) {
      if (closed) throw new Error('link closed');
      let data = Uint8Array.from(bytes);
      let cut = false;
      if (dropAfter && dropAfter.dir === dir && tap[dir].length + data.length >= dropAfter.bytes) {
        data = data.subarray(0, Math.max(0, dropAfter.bytes - tap[dir].length));
        cut = true;
      }
      tap[dir].push(...data);
      for (let i = 0; i < data.length;) {
        const n = maxChunk ? 1 + (rnd() % maxChunk) : data.length;
        deliver(them, data.slice(i, i + n));
        i += n;
      }
      await new Promise((r) => setTimeout(r, 0));
      if (cut) { closeAll(); throw new Error('link dropped'); }
    },
    close() { this.closes++; closeAll(); },
  });
  return { a: end(sides[0], sides[1], 'ab'), b: end(sides[1], sides[0], 'ba'), tap, text: (dir) => text(tap[dir]) };
}

/** A scripted remote on one end of a link: send lines, read lines (split on \r) and raw bytes. */
function scripted(conn) {
  let buf = [];
  const more = async () => { const c = await conn.read(); if (c == null) return false; buf.push(...c); return true; };
  return {
    send: (s) => conn.write(latin1(s)),
    sendBytes: (b) => conn.write(b),
    async line() {
      for (;;) {
        const i = buf.indexOf(13);
        if (i >= 0) { const s = text(buf.slice(0, i)); buf = buf.slice(i + 1); return s.replace(/^\n/, ''); }
        if (!(await more())) return null;
      }
    },
    async rest() { while (await more()); const s = text(buf); buf = []; return s; },
    close: () => conn.close(),
  };
}

function makeMessage(from, to, mid, subject, body, file) {
  const m = Message.create({ from, date: DATE, mid });
  m.addTo(to);
  m.setSubject(subject);
  m.setBody(body);
  if (file) m.addFile(file.name, file.data);
  return m;
}

/** A tiny mailbox for one side: outbox removes messages once onSent reports them. */
function mailbox(messages, { answers = {} } = {}) {
  const box = { out: [...messages], received: [], sent: [], rejected: [], log: [] };
  box.opts = {
    outbox: async () => box.out,
    onReceived: async (m) => { box.received.push(m); },
    onSent: async (mid, info) => { (info && info.rejected ? box.rejected : box.sent).push(mid); box.out = box.out.filter((m) => m.mid !== mid); },
    answerInbound: (p) => answers[p.mid] || '+',
    log: (l) => box.log.push(l),
  };
  return box;
}

const settle = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, e }));

console.log('Secure login (wl2k-go fbb/secure_test.go vectors)');
{
  check(secureLoginResponse('23753528', 'FOOBAR') === '72768415', 'challenge 23753528, FOOBAR -> 72768415');
  check(secureLoginResponse('23753528', 'FooBar') === '95074758', 'challenge 23753528, FooBar -> 95074758');
  check(/^\d{8}$/.test(secureLoginResponse('00000000', '')), 'always 8 digits');
  check(isLoginFailure(new Error('[1] Secure login failed - account password does not match. - Disconnecting (192.0.2.1)')), 'isLoginFailure: CMS message');
  check(!isLoginFailure(new Error('Connection lost')) && !isLoginFailure(null), 'isLoginFailure: other errors');
}

console.log('Helpers (wl2k-go helpers_test.go, handshake_test.go, wl2k_test.go TestSortProposals)');
{
  check(errLine('*** Unable to decompress received binary compressed message - Disconnecting (192.0.2.1)') === 'Unable to decompress received binary compressed message - Disconnecting (192.0.2.1)', 'errLine: *** line');
  check(errLine('FF ***') === null && errLine('*') === null && errLine('* foobar') === 'foobar', 'errLine: FF ***, *, * foobar');
  check(JSON.stringify(parseFW(';FW: K1ABC')) === '["K1ABC"]' && JSON.stringify(parseFW(';FW: N0XYZ K1ABC')) === '["N0XYZ","K1ABC"]', 'parseFW');
  check(JSON.stringify(parseFW(';FW: w1aw')) === '["W1AW"]' && JSON.stringify(parseFW(';FW: K1ABC N0XYZ|12345678')) === '["K1ABC","N0XYZ"]', 'parseFW: upper case, password hash dropped');
  let threw = false; try { parseFW(';FW:'); } catch (e) { threw = e instanceof SessionError; }
  check(threw, 'parseFW: malformed line refused');
  const pm = parsePM(';PM: K1ABC FOOBARBAZ 869 SERVICE@winlink.org Your new Winlink Account');
  check(pm.to === 'K1ABC' && pm.mid === 'FOOBARBAZ' && pm.size === 869 && pm.from.addr === 'SERVICE' && pm.subject === 'Your new Winlink Account', 'parsePM');
  const subjects = ['Just a test', 'Re://WL2K O/Very important', "//WL2K R/Read this sometime, or don't", '//WL2K P/ Pretty important', '//WL2K Z/The world is on fire!'];
  const props = [];
  for (const [i, s] of subjects.entries()) {
    const m = makeMessage('N0XYZ', 'N0XYZ', `SORT${i}`, s, 'Satisfies validation');
    props.push(await createProposal({ mid: m.mid, title: m.subject(), data: m.toBytes() }));
  }
  const order = sortProposals(props).map((p) => p.title);
  check(order[0] === subjects[4] && order[1] === subjects[1] && order[2] === subjects[3] && order[3] === subjects[0] && order[4] === subjects[2], 'sortProposals: Flash, Immediate, Priority, then Routine by size');
}

const UA = { name: 'wl2kgo', version: '0.1a' };
const clientLines = [';FW: K1ABC\r', '[wl2kgo-0.1a-B2FHM$]\r', '; W1AW-10 DE K1ABC (FN31PR)\r', 'FF\r'];
const readExpect = async (s, lines) => { const got = []; for (let i = 0; i < lines.length; i++) got.push(`${await s.line()}\r`); return got.join('') === lines.join('') ? '' : JSON.stringify(got); };

console.log('Replays of wl2k-go v1.0.2 fbb/wl2k_test.go');
{
  // TestSessionCMS
  const L = link({ maxChunk: 3 });
  const p = settle(runSession({ conn: L.a, mycall: 'k1abc', targetcall: 'w1aw-10', locator: 'FN31PR', gzip: false, ua: UA }));
  const s = scripted(L.b);
  await s.send('[WL2K-2.8.4.8-B2FWIHJM$]\r');
  await s.send('Foobar should be ignored\r');
  await s.send('Test CMS >\r');
  const bad = await readExpect(s, clientLines);
  check(bad === '', `TestSessionCMS: the client's lines are wl2k-go's, byte for byte ${bad}`);
  await s.send('FQ\r');
  s.close();
  const r = await p;
  check(r.ok && r.v.remoteSid === 'B2FWIHJM$' && r.v.sent.length === 0, 'TestSessionCMS: session ends cleanly on FQ');
}
{
  // TestSessionCMSWithMessage: one proposal that the client defers ("FS ="), then the CMS sends FQ and hangs up.
  const L = link({ maxChunk: 5 });
  const p = settle(runSession({ conn: L.a, mycall: 'K1ABC', targetcall: 'W1AW-10', locator: 'FN31PR', gzip: false, ua: UA, answerInbound: () => '=' }));
  const s = scripted(L.b);
  await s.send('[WL2K-2.8.4.8-B2FWIHJM$]\rTest CMS >\r');
  check((await readExpect(s, clientLines)) === '', 'TestSessionCMSWithMessage: handshake and FF');
  await s.send('FC EM TJKYEIMMHSRB 527 123 0\r');
  await s.send('F> 3b\r');
  check((await s.line()) === 'FS =', 'TestSessionCMSWithMessage: answer is "FS ="');
  await s.send('FQ\r');
  s.close();
  const r = await p;
  check(r.ok && JSON.stringify(r.v.inboundDeferred) === '["TJKYEIMMHSRB"]', 'TestSessionCMSWithMessage: ends cleanly, proposal deferred');
}
{
  // TestSessionCMSv4: ;PM and ;WARNING lines from a CMS v4.
  const L = link({ maxChunk: 2 });
  const p = settle(runSession({ conn: L.a, mycall: 'K1ABC', targetcall: 'W1AW-10', locator: 'FN31PR', gzip: false, ua: UA, answerInbound: () => '=' }));
  const s = scripted(L.b);
  await s.send('[WL2K-4.0-B2FWIHJM$]\rTest CMS >\r');
  check((await readExpect(s, clientLines)) === '', 'TestSessionCMSv4: handshake and FF');
  await s.send(';PM: K1ABC TJKYEIMMHSRB 123 someone@example.com\r');
  await s.send(';WARNING: Foo bar baz\r');
  await s.send('FC EM TJKYEIMMHSRB 527 123 0\rF> 3b\r');
  check((await s.line()) === 'FS =', 'TestSessionCMSv4: answer is "FS ="');
  check((await s.line()) === 'FF', 'TestSessionCMSv4: then FF (turnover, nothing to send)');
  await s.send(';WARNING: Foo bar baz\rFQ\r');
  const r = await p;
  check(r.ok, `TestSessionCMSv4: ends cleanly on FQ ${r.ok ? '' : r.e.message}`);
}
{
  // TestSessionP2P: our client and our answering side, nothing to send; the transcript has wl2k-go's shape.
  const L = link({ maxChunk: 4 });
  const [c, m] = await Promise.all([
    settle(runSession({ conn: L.a, mycall: 'K1ABC', targetcall: 'N0XYZ', locator: 'FN31PR', gzip: false, ua: UA })),
    settle(answerSession({ conn: L.b, mycall: 'N0XYZ', targetcall: 'K1ABC', locator: 'FN31PR', gzip: false, ua: UA })),
  ]);
  check(c.ok && m.ok, 'TestSessionP2P: both sides end without error');
  check(L.text('ba') === ';FW: N0XYZ\r[wl2kgo-0.1a-B2FHM$]\r; K1ABC DE N0XYZ (FN31PR)>\rFQ\r', 'TestSessionP2P: answering side sends ;FW, SID, prompt, then FQ');
  check(L.text('ab') === ';FW: K1ABC\r[wl2kgo-0.1a-B2FHM$]\r; N0XYZ DE K1ABC (FN31PR)\rFF\r', 'TestSessionP2P: client sends ;FW, SID, "; N0XYZ DE K1ABC (FN31PR)", FF');
  check(L.a.closes > 0 && L.b.closes > 0, 'TestSessionP2P: both close the link');
}

console.log('Secure login in a session');
{
  // A CMS-style challenge; the answer must be wl2k-go's vector, and the password must appear nowhere.
  const L = link({ maxChunk: 3 });
  const log = [];
  const p = settle(runSession({ conn: L.a, mycall: 'K1ABC', targetcall: 'W1AW-10', locator: 'FN31PR', password: 'FOOBAR', gzip: false, ua: UA, log: (l) => log.push(l) }));
  const s = scripted(L.b);
  await s.send('[WL2K-5.0-B2FWIHJM$]\r;PQ: 23753528\rCMS via W1AW-10 >\r');
  const bad = await readExpect(s, [';FW: K1ABC\r', '[wl2kgo-0.1a-B2FHM$]\r', ';PR: 72768415\r', '; W1AW-10 DE K1ABC (FN31PR)\r', 'FF\r']);
  check(bad === '', `;PQ 23753528 answered ";PR: 72768415" (wl2k-go's vector) ${bad}`);
  await s.send('FQ\r');
  const r = await p;
  const everything = JSON.stringify([log, r.v]);
  check(r.ok && !everything.includes('FOOBAR') && !everything.includes('72768415') && log.includes('> ;PR: ********'), 'password and ;PR answer are not in the log or summary');
}
{
  // Our answering side challenges; right and wrong passwords.
  for (const [pw, ok] of [['FooBar', true], ['wrong', false]]) {
    const L = link({ maxChunk: 7 });
    const log = [];
    const [c, m] = await Promise.all([
      settle(runSession({ conn: L.a, mycall: 'K1ABC', targetcall: 'W1AW', locator: 'FN31PR', password: pw, log: (l) => log.push(l) })),
      settle(answerSession({ conn: L.b, mycall: 'W1AW', targetcall: 'K1ABC', locator: 'FN42', challenge: '23753528', password: 'FooBar' })),
    ]);
    if (ok) check(c.ok && m.ok && L.text('ab').includes(';PR: 95074758\r'), 'right password: ;PR 95074758 accepted, session completes');
    else {
      check(!c.ok && c.e.code === 'login' && isLoginFailure(c.e) && !m.ok && m.e.code === 'login', `wrong password: both sides fail with a login error (${c.ok ? '' : c.e.message})`);
      check(L.text('ba').includes('*** Secure login failed'), 'wrong password: the answering side says so with a *** line');
      check(!JSON.stringify([log, c.e.message, c.e.summary]).includes(pw), 'wrong password: not in the log, error or summary');
    }
  }
  // A challenge and no password: refuse, tell the remote.
  const L = link();
  const p = settle(runSession({ conn: L.a, mycall: 'K1ABC', targetcall: 'W1AW-10', locator: '' }));
  const s = scripted(L.b);
  await s.send('[WL2K-5.0-B2FWIHJM$]\r;PQ: 23753528\rCMS >\r');
  const rest = await s.rest();
  const r = await p;
  check(!r.ok && r.e.code === 'login' && rest.startsWith('*** ') && !rest.includes(';PR'), 'challenge without a password: login error, no ;PR sent, *** line to the remote');
}

// ---- full sessions between our two sides ----
const attachment = Uint8Array.from({ length: 3000 }, prng(3));
const clientMsgs = () => [
  makeMessage('K1ABC', 'N0XYZ', 'CLIENTMSG001', 'Hello from K1ABC', 'First message.\nTwo lines.'),
  makeMessage('K1ABC', 'N0XYZ', 'CLIENTMSG002', '//WL2K P/ Priority test', 'Second message '.repeat(200)),
  makeMessage('K1ABC', 'W1AW', 'CLIENTMSG003', 'With a file', 'See attached.', { name: 'data.bin', data: attachment }),
];
const answerMsgs = () => [
  makeMessage('N0XYZ', 'K1ABC', 'ANSWERMSG001', 'Reply one', 'Reply body one.'),
  makeMessage('N0XYZ', 'K1ABC', 'ANSWERMSG002', 'Reply two, ünïcödé', 'Reply body two with Latin-1: café.'),
];
const props = (s) => s.match(/F[CD] EM \S+ \d+ \d+ 0\r/g) || [];
const byMid = (list) => Object.fromEntries(list.map((m) => [m.mid, m]));

async function exchange({ clientGzip, answerGzip, client = clientMsgs(), answer = answerMsgs(), answers = {}, clientAnswers = {}, maxChunk = 9, seed = 1 }) {
  const L = link({ maxChunk, seed });
  const cb = mailbox(client, { answers: clientAnswers });
  const ab = mailbox(answer, { answers });
  const [c, m] = await Promise.all([
    settle(runSession({ conn: L.a, mycall: 'K1ABC', targetcall: 'N0XYZ', locator: 'FN31PR', gzip: clientGzip, ...cb.opts })),
    settle(answerSession({ conn: L.b, mycall: 'N0XYZ', targetcall: 'K1ABC', locator: 'EM79', gzip: answerGzip, ...ab.opts })),
  ]);
  return { L, c, m, cb, ab };
}

console.log('Full sessions, both directions');
for (const [clientGzip, answerGzip, want] of [[true, true, 'FD'], [true, false, 'FC'], [false, true, 'FC'], [false, false, 'FC']]) {
  const name = `client ${clientGzip ? 'gzip' : 'LZHUF-only'}, answering side ${answerGzip ? 'gzip' : 'LZHUF-only'}`;
  const { L, c, m, cb, ab } = await exchange({ clientGzip, answerGzip, seed: clientGzip * 2 + answerGzip + 1 });
  check(c.ok && m.ok, `${name}: both sides end without error ${c.ok ? '' : c.e.message} ${m.ok ? '' : m.e.message}`);
  if (!c.ok || !m.ok) continue;
  const up = props(L.text('ab')), down = props(L.text('ba'));
  check(up.length === 3 && up.every((l) => l.startsWith(want)) && down.length === 2 && down.every((l) => l.startsWith(want)), `${name}: every proposal both ways is ${want}`);
  check(L.text('ab').includes(clientGzip ? 'B2FHMG$]' : 'B2FHM$]') && L.text('ba').includes(answerGzip ? 'B2FHMG$]' : 'B2FHM$]'), `${name}: SIDs offer G only where gzip is on`);
  const sentC = byMid(clientMsgs()), sentA = byMid(answerMsgs());
  check(ab.received.length === 3 && ab.received.every((r) => same(r.toBytes(), sentC[r.mid].toBytes())), `${name}: answering side got the client's 3 messages byte for byte`);
  check(cb.received.length === 2 && cb.received.every((r) => same(r.toBytes(), sentA[r.mid].toBytes())), `${name}: client got the answering side's 2 messages byte for byte`);
  check(cb.sent.length === 3 && ab.sent.length === 2 && c.v.sent.length === 3 && m.v.received.length === 3 && c.v.received.length === 2, `${name}: onSent and the summaries agree`);
  const att = ab.received.find((r) => r.mid === 'CLIENTMSG003');
  check(att && att.files.length === 1 && same(att.files[0].data, attachment), `${name}: the attachment arrives whole`);
  check(L.text('ab').endsWith('FF\r') || L.text('ba').endsWith('FQ\r'), `${name}: ends with FF/FQ turnover`);
}

console.log('Batches, reject and defer');
{
  // 7 messages from the client: two proposal blocks (5 and 2), all delivered.
  const many = Array.from({ length: 7 }, (_, i) => makeMessage('K1ABC', 'N0XYZ', `BATCHMSG00${i}`, `Batch ${i}`, `Body ${i} `.repeat(i * 30 + 1)));
  const { L, c, m, ab } = await exchange({ clientGzip: true, answerGzip: true, client: many, answer: [] });
  const blocks = L.text('ab').match(/F> [0-9A-F]{2}\r/g) || [];
  check(c.ok && m.ok && blocks.length === 2 && props(L.text('ab')).length === 7, `7 messages go in two blocks (5 + 2) ${c.ok ? '' : c.e.message}`);
  check(ab.received.length === 7 && c.v.sent.length === 7, 'all 7 arrive and are reported sent');
  check(L.text('ba').includes('FS +++++\r') && L.text('ba').includes('FS ++\r'), 'answers FS +++++ and FS ++');
}
{
  // The answering side rejects one (already has it) and defers one; the client accepts one and rejects the other.
  const { L, c, m, cb, ab } = await exchange({ clientGzip: true, answerGzip: true, answers: { CLIENTMSG001: '-', CLIENTMSG002: '=' }, clientAnswers: { ANSWERMSG002: '-' } });
  check(c.ok && m.ok, `reject/defer session ends without error ${c.ok ? '' : c.e.message}`);
  check(JSON.stringify(c.v.rejected) === '["CLIENTMSG001"]' && JSON.stringify(c.v.deferred) === '["CLIENTMSG002"]' && JSON.stringify(c.v.sent) === '["CLIENTMSG003"]', 'client summary: rejected 001, deferred 002, sent 003');
  check(JSON.stringify(cb.rejected) === '["CLIENTMSG001"]' && JSON.stringify(cb.sent) === '["CLIENTMSG003"]', 'onSent: 001 with rejected, 003 sent, nothing for the deferred 002');
  check(ab.received.length === 1 && ab.received[0].mid === 'CLIENTMSG003', 'answering side received only 003');
  check(JSON.stringify(m.v.inboundRejected) === '["CLIENTMSG001"]' && JSON.stringify(m.v.inboundDeferred) === '["CLIENTMSG002"]', 'answering side summary lists what it turned down');
  check(cb.received.length === 1 && cb.received[0].mid === 'ANSWERMSG001' && JSON.stringify(ab.rejected) === '["ANSWERMSG002"]', 'client accepted 001 and rejected 002 the other way');
  check(props(L.text('ab')).length === 3, 'the deferred message is not proposed again in the same session');
  check(/FS [-=+]{3}\r/.test(L.text('ba')), `the FS line carries - = + (${(L.text('ba').match(/FS \S+/) || [''])[0]})`);
}

console.log('Pat\'s gzip rules against scripted peers');
{
  // A peer whose SID has G (Pat-style): we propose FD. A CMS without G: FC.
  for (const [sid, want] of [['[PAT-0.16.0-B2FHMG$]', 'FD'], ['[WL2K-5.0-B2FWIHJM$]', 'FC']]) {
    const L = link();
    const msg = makeMessage('K1ABC', 'N0XYZ', 'GZRULEMSG001', 'Gzip rule', 'Hello');
    const p = settle(runSession({ conn: L.a, mycall: 'K1ABC', targetcall: 'N0XYZ', locator: 'FN31PR', outbox: async () => [msg] }));
    const s = scripted(L.b);
    await s.send(`${sid}\rN0XYZ >\r`);
    let line;
    while ((line = await s.line()) !== null && !line.startsWith('F')) { /* handshake */ }
    check(line.startsWith(`${want} EM GZRULEMSG001 `), `remote SID ${sid}: we propose ${want}`);
    await s.send('FS =\rFF\r');
    await s.line(); // F> line
    s.close();
    await p;
  }
  // An FD to a station that did not offer G is deferred and never decoded.
  const L = link();
  const p = settle(runSession({ conn: L.a, mycall: 'K1ABC', targetcall: 'N0XYZ', locator: 'FN31PR', gzip: false }));
  const s = scripted(L.b);
  await s.send('[PAT-0.16.0-B2FHMG$]\rN0XYZ >\r');
  let line;
  while ((line = await s.line()) !== 'FF') { /* handshake */ }
  const pl = 'FD EM GZRULEMSG002 100 80 0';
  await s.send(`${pl}\rF> ${proposalChecksum([pl]).toString(16).toUpperCase().padStart(2, '0')}\r`);
  check((await s.line()) === 'FS =', 'an FD to an LZHUF-only station is deferred (FS =)');
  check(!L.text('ab').includes('B2FHMG$'), 'an LZHUF-only station does not offer G');
  await s.send('FQ\r');
  const r = await p;
  check(r.ok && JSON.stringify(r.v.inboundDeferred) === '["GZRULEMSG002"]', 'session ends cleanly');
}

console.log('Errors');
async function clientAgainst(script, opts = {}) {
  const L = link({ maxChunk: 3 });
  const log = [];
  const p = settle(runSession({ conn: L.a, mycall: 'K1ABC', targetcall: 'W1AW-10', locator: 'FN31PR', log: (l) => log.push(l), ...opts }));
  const s = scripted(L.b);
  await s.send('[WL2K-5.0-B2FWIHJM$]\rCMS >\r');
  while ((await s.line()) !== 'FF') { /* handshake */ }
  const extra = await script(s);
  const tail = await s.rest();
  return { r: await p, tail, extra, L, log };
}
{
  const { r, tail } = await clientAgainst(async (s) => { await s.send('FC EM TJKYEIMMHSRB 527 123 0\rF> 3c\r'); });
  check(!r.ok && r.e.code === 'protocol' && /Checksum error/.test(r.e.message) && tail.includes('*** Checksum error'), 'bad F> checksum: protocol error, reported to the remote with ***');
}
{
  // A good proposal, but the transfer's checksum byte is wrong.
  const m = makeMessage('W1AW', 'K1ABC', 'BADSUMMSG001', 'Bad sum', 'Some body text');
  const prop = await createProposal({ mid: m.mid, title: m.subject(), data: m.toBytes() });
  const pl = `FC EM ${prop.mid} ${prop.size} ${prop.compressedSize} 0`;
  const bytes = encodeTransfer(prop);
  bytes[bytes.length - 1] ^= 0x55;
  let received = 0;
  const { r, tail, extra } = await clientAgainst(async (s) => {
    await s.send(`${pl}\rF> ${proposalChecksum([pl]).toString(16).padStart(2, '0')}\r`);
    const fs = await s.line();
    await s.sendBytes(bytes);
    return fs;
  }, { onReceived: async () => { received++; } });
  check(extra === 'FS +' && !r.ok && r.e.message === 'Bad checksum' && tail.includes('*** Bad checksum') && received === 0, 'bad transfer checksum: accepted, then refused with "Bad checksum", nothing delivered');
}
{
  const { r } = await clientAgainst(async (s) => { await s.send('*** Unable to decompress received binary compressed message - Disconnecting\r'); });
  check(!r.ok && r.e.code === 'remote' && r.e.message.startsWith('Unable to decompress'), 'a *** line from the remote ends the session with its text');
}
{
  const { r } = await clientAgainst(async (s) => { await s.send('HELLO\r'); });
  check(!r.ok && r.e.code === 'protocol' && /unexpected protocol line/.test(r.e.message), 'an unknown line is a protocol error');
}
{
  // The mailbox's onReceived throws: the session stops, the remote hears why.
  const m = makeMessage('W1AW', 'K1ABC', 'HANDLERMSG01', 'Handler', 'Body');
  const prop = await createProposal({ mid: m.mid, title: m.subject(), data: m.toBytes() });
  const pl = `FC EM ${prop.mid} ${prop.size} ${prop.compressedSize} 0`;
  const { r, tail } = await clientAgainst(async (s) => {
    await s.send(`${pl}\rF> ${proposalChecksum([pl]).toString(16)}\r`);
    await s.line();
    await s.sendBytes(encodeTransfer(prop));
  }, { onReceived: async () => { throw new Error('disk full'); } });
  check(!r.ok && r.e.code === 'handler' && tail.includes('*** Mailbox error: disk full') && r.e.summary.received.length === 0, 'onReceived throwing: handler error, reported, not counted as received');
}
{
  // The link drops in the middle of a transfer block: nothing is counted as sent or received on either side.
  const big = makeMessage('K1ABC', 'N0XYZ', 'DROPMSG00001', 'Big', 'x'.repeat(20000) + Array.from({ length: 4000 }, prng(5)).join(','));
  const L0 = link();
  const at = { n: 0 };
  // Find where the transfer starts on the wire with a dry run, then cut 300 bytes into it.
  {
    const box = mailbox([big]);
    await Promise.all([settle(runSession({ conn: L0.a, mycall: 'K1ABC', targetcall: 'N0XYZ', locator: 'FN31PR', ...box.opts })),
      settle(answerSession({ conn: L0.b, mycall: 'N0XYZ', locator: 'EM79' }))]);
    at.n = L0.tap.ab.indexOf(1) + 300;
  }
  const L = link({ maxChunk: 50, dropAfter: { dir: 'ab', bytes: at.n } });
  const cb = mailbox([big]), ab = mailbox([]);
  const [c, m] = await Promise.all([
    settle(runSession({ conn: L.a, mycall: 'K1ABC', targetcall: 'N0XYZ', locator: 'FN31PR', ...cb.opts })),
    settle(answerSession({ conn: L.b, mycall: 'N0XYZ', locator: 'EM79', ...ab.opts })),
  ]);
  check(at.n > 300 && !c.ok && c.e.code === 'connLost' && !m.ok && m.e.code === 'connLost', `dropped mid-block: both sides fail with connLost (${c.ok ? '' : c.e.message} / ${m.ok ? '' : m.e.message})`);
  check(cb.sent.length === 0 && c.e.summary.sent.length === 0 && ab.received.length === 0 && m.e.summary.received.length === 0, 'dropped mid-block: nothing reported sent or received');
}
{
  // The remote goes quiet: a timeout, and the link is closed.
  const L = link();
  const r = await settle(runSession({ conn: L.a, mycall: 'K1ABC', targetcall: 'W1AW-10', locator: '', timeoutMs: 50 }));
  check(!r.ok && r.e.code === 'timeout' && L.a.closes > 0, 'no answer: timeout error and the link is closed');
  const L2 = link();
  const s = scripted(L2.b);
  const p = settle(runSession({ conn: L2.a, mycall: 'K1ABC', targetcall: 'W1AW-10', locator: '', timeoutMs: 80 }));
  await s.send('[WL2K-5.0-B2FWIHJM$]\rCMS >\r');
  const r2 = await p; // handshake and FF go out, then the CMS says nothing
  check(!r2.ok && r2.e.code === 'timeout' && L2.text('ab').endsWith('FF\r'), 'quiet after the handshake: timeout too');
}
{
  // The link closes before the handshake ends; and a remote without B2.
  const L = link();
  const p = settle(runSession({ conn: L.a, mycall: 'K1ABC', targetcall: 'W1AW-10', locator: '' }));
  await L.b.write(latin1('[WL2K-5.0-B2FWIHJM$]\r'));
  L.b.close();
  const r = await p;
  check(!r.ok && r.e.code === 'connLost', 'closed during the handshake: connLost');
  const L2 = link();
  const p2 = settle(runSession({ conn: L2.a, mycall: 'K1ABC', targetcall: 'W1AW-10', locator: '' }));
  await L2.b.write(latin1('[FBB-7.0-FHM$]\rBBS >\r'));
  const r2 = await p2;
  check(!r2.ok && r2.e.code === 'protocol' && /B2 Forwarding/.test(r2.e.message), 'a remote without B2 in its SID is refused');
}
check(buildSid('EasyPalNext', '0.1') === '[EasyPalNext-0.1-B2FHMG$]', 'our default SID offers gzip');

console.log('Untrusted input (issue #25)');
const ck = (pl) => proposalChecksum([pl]).toString(16).toUpperCase().padStart(2, '0');
{
  // E2: a proposal over the size limit is deferred before FS, and nothing is read for it.
  const pl = `FC EM HUGEMSG00001 ${MAX_MESSAGE_BYTES + 1} 1000 0`;
  let asked = 0;
  const { r, extra } = await clientAgainst(async (s) => {
    await s.send(`${pl}\rF> ${ck(pl)}\r`);
    const fs = await s.line();
    await s.send('FQ\r');
    return fs;
  }, { answerInbound: () => { asked++; return '+'; } });
  check(extra === 'FS =' && r.ok && JSON.stringify(r.v.inboundDeferred) === '["HUGEMSG00001"]' && asked === 0, `size over ${MAX_MESSAGE_BYTES}: deferred (FS =) without asking the mailbox`);
}
{
  // E2: a compressed size over the limit too.
  const pl = 'FC EM HUGEMSG00002 1000 999999999999 0';
  const { r, extra } = await clientAgainst(async (s) => { await s.send(`${pl}\rF> ${ck(pl)}\r`); const fs = await s.line(); await s.send('FQ\r'); return fs; });
  check(extra === 'FS =' && r.ok, 'a 1 TB compressed size: deferred, nothing allocated');
}
{
  // E2: a size that isn't a safe integer is a malformed proposal: a protocol error, never FS +.
  const pl = `FC EM HUGEMSG00003 ${'9'.repeat(400)} 100 0`;
  const { r, tail } = await clientAgainst(async (s) => { await s.send(`${pl}\rF> ${ck(pl)}\r`); });
  check(!r.ok && r.e.code === 'protocol' && /Unable to parse proposal/.test(r.e.message) && !tail.includes('FS'), 'a 400-digit size: protocol error, no answer sent');
}
{
  // E2: a gzip bomb behind a small FD proposal: inflating stops at the proposed size; nothing delivered.
  const seg = zlib.deflateRawSync(new Uint8Array(1 << 20), { level: 9, finishFlush: zlib.constants.Z_FULL_FLUSH });
  const parts = [Buffer.from('1f8b08000000000002ff', 'hex')];
  for (let i = 0; i < 16; i++) parts.push(seg);
  parts.push(Buffer.from([3, 0]), Buffer.alloc(8));
  const bomb = new Uint8Array(Buffer.concat(parts));
  const prop = { code: PROPOSAL.gzip, msgType: 'EM', mid: 'BOMBMSG00001', title: 'Bomb', size: 2000, compressedSize: bomb.length, compressedData: bomb, offset: 0 };
  const pl = `FD EM ${prop.mid} ${prop.size} ${prop.compressedSize} 0`;
  let received = 0;
  const t0 = Date.now();
  const { r, extra, tail } = await clientAgainst(async (s) => {
    await s.send(`${pl}\rF> ${ck(pl)}\r`);
    const fs = await s.line();
    await s.sendBytes(encodeTransfer(prop));
    return fs;
  }, { onReceived: async () => { received++; } });
  check(extra === 'FS +' && !r.ok && r.e.code === 'protocol' && /more than 2000 bytes/.test(r.e.message) && tail.includes('*** Unable to decode') && received === 0,
    `gzip bomb (${bomb.length} bytes -> 16 MiB) proposed as 2000 bytes: stopped at 2000, protocol error, nothing delivered (${Date.now() - t0} ms)`);
}
{
  // E4: the message inside must carry the proposed MID.
  const m = makeMessage('W1AW', 'K1ABC', 'INNERMSG0001', 'Inner', 'Body text');
  const prop = await createProposal({ mid: 'OUTERMSG0001', title: m.subject(), data: m.toBytes() });
  const pl = `FC EM ${prop.mid} ${prop.size} ${prop.compressedSize} 0`;
  let received = 0;
  const { r, tail } = await clientAgainst(async (s) => {
    await s.send(`${pl}\rF> ${ck(pl)}\r`);
    await s.line();
    await s.sendBytes(encodeTransfer(prop));
  }, { onReceived: async () => { received++; } });
  check(!r.ok && r.e.code === 'protocol' && /Proposed OUTERMSG0001 but the message inside is INNERMSG0001/.test(r.e.message) && tail.includes('*** Proposed OUTERMSG0001') &&
    received === 0 && r.e.summary.received.length === 0, 'MID mismatch between proposal and message: protocol error before onReceived');
}
{
  // E7: a browser without CompressionStream/DecompressionStream does not offer G, and proposes FC to a G peer.
  const { CompressionStream: CS, DecompressionStream: DS } = globalThis;
  delete globalThis.CompressionStream; delete globalThis.DecompressionStream;
  try {
    const L = link();
    const msg = makeMessage('K1ABC', 'N0XYZ', 'NOGZIPMSG001', 'No gzip here', 'Hello');
    const p = settle(runSession({ conn: L.a, mycall: 'K1ABC', targetcall: 'N0XYZ', locator: 'FN31PR', outbox: async () => [msg] }));
    const s = scripted(L.b);
    await s.send('[PAT-0.16.0-B2FHMG$]\rN0XYZ >\r');
    let line;
    while ((line = await s.line()) !== null && !line.startsWith('F')) { /* handshake */ }
    check(line.startsWith('FC EM NOGZIPMSG001 ') && L.text('ab').includes('-B2FHM$]') && !L.text('ab').includes('B2FHMG$'), 'no gzip in this runtime: no G in our SID, FC to a G peer');
    await s.send('FS =\rFF\r');
    await s.line();
    s.close();
    await p;
  } finally { globalThis.CompressionStream = CS; globalThis.DecompressionStream = DS; }
}


console.log(failures ? `\n${failures} FAILED` : '\nall ok');
process.exit(failures ? 1 : 0);
