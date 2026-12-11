// A small FTP client (Node), for hybrid mode: browsers cannot speak FTP, so serve.mjs does it
// for the page. Passive mode only (EPSV, else PASV), binary transfers.
//   const ftp = await FtpClient.connect({ host, port, user, password });
//   await ftp.cd('n0call/HybridFiles1', { create: true });
//   await ftp.put('de_N0CALL-1-photo.jp2', bytes);  const bytes = await ftp.get(name, { maxBytes });
//   await ftp.list(); await ftp.delete(name); await ftp.close();
// Deadlines: each command's reply, and a data connection that goes quiet, get timeoutMs. While a
// transfer runs the control connection is quiet by design, so its timeout is suspended then and
// the transfer as a whole gets transferMs instead. A download larger than maxBytes is cut off.
import net from 'node:net';

const TIMEOUT_MS = 20000;                 // a reply, or a stalled data connection
const TRANSFER_MS = 10 * 60 * 1000;       // a whole upload or download
export const MAX_GET_BYTES = 16 * 1024 * 1024;
const MAX_LIST_BYTES = 1024 * 1024;

export class FtpError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

export class FtpClient {
  static async connect({ host, port = 21, user = 'anonymous', password = '', timeoutMs = TIMEOUT_MS, transferMs = TRANSFER_MS }) {
    const c = new FtpClient(host, { timeoutMs, transferMs });
    await c.open(host, port);
    try {
      await c.expect(null, [220]);
      const r = await c.send(`USER ${user}`, [230, 331]);
      if (r.code === 331) await c.send(`PASS ${password}`, [230, 202]);
      await c.send('TYPE I', [200]);
    } catch (err) {
      c.socket.destroy();
      throw err;
    }
    return c;
  }

  constructor(host, { timeoutMs = TIMEOUT_MS, transferMs = TRANSFER_MS } = {}) {
    this.host = host;
    this.timeoutMs = timeoutMs;
    this.transferMs = transferMs;
    this.lines = [];
    this.waiters = [];
    this.partial = '';
  }

  open(host, port) {
    return new Promise((resolve, reject) => {
      this.socket = net.connect({ host, port, timeout: this.timeoutMs }, resolve);
      this.socket.setEncoding('latin1');
      this.socket.on('data', (d) => this.onData(d));
      this.socket.on('timeout', () => this.socket.destroy(new FtpError(`FTP: ${host} timed out`)));
      this.socket.on('error', (err) => { reject(err); this.fail(err); });
      this.socket.on('close', () => this.fail(new FtpError('FTP: connection closed')));
    });
  }

  onData(d) {
    this.partial += d;
    let i;
    while ((i = this.partial.indexOf('\n')) >= 0) {
      this.lines.push(this.partial.slice(0, i).replace(/\r$/, ''));
      this.partial = this.partial.slice(i + 1);
    }
    this.pump();
  }

  // A reply is "123 text", or "123-text" ... "123 text" over several lines.
  pump() {
    while (this.waiters.length && this.lines.length) {
      const first = this.lines[0];
      const m = /^(\d{3})([ -])/.exec(first);
      if (!m) { this.lines.shift(); continue; }
      let end = 0;
      if (m[2] === '-') {
        end = this.lines.findIndex((l, k) => k > 0 && l.startsWith(m[1] + ' '));
        if (end < 0) return;
      }
      const text = this.lines.splice(0, end + 1).join('\n');
      this.waiters.shift().resolve({ code: Number(m[1]), text });
    }
  }

  fail(err) {
    this.closed = true;
    for (const w of this.waiters.splice(0)) w.reject(err);
  }

  reply() {
    if (this.closed) return Promise.reject(new FtpError('FTP: connection closed'));
    return new Promise((resolve, reject) => { this.waiters.push({ resolve, reject }); this.pump(); });
  }

  async expect(_cmd, codes) {
    const r = await this.reply();
    if (codes && !codes.includes(r.code)) throw new FtpError(`FTP: ${r.text.split('\n').pop()}`, r.code);
    return r;
  }

  async send(cmd, codes) {
    this.socket.write(cmd + '\r\n');
    return this.expect(cmd, codes);
  }

  // Opens a passive data connection. Like curl, it always connects to the control host: servers
  // behind NAT often announce a private address in their PASV reply.
  async dataConnection() {
    let port;
    try {
      const r = await this.send('EPSV', [229]);
      port = Number(/\|\|\|(\d+)\|/.exec(r.text)?.[1]);
    } catch {
      const r = await this.send('PASV', [227]);
      const n = /(\d+),(\d+),(\d+),(\d+),(\d+),(\d+)/.exec(r.text);
      if (!n) throw new FtpError('FTP: bad PASV reply');
      port = Number(n[5]) * 256 + Number(n[6]);
    }
    if (!port) throw new FtpError('FTP: no data port');
    return new Promise((resolve, reject) => {
      const s = net.connect({ host: this.host, port, timeout: this.timeoutMs }, () => resolve(s));
      s.on('error', reject);
      s.on('timeout', () => s.destroy(new FtpError('FTP: data connection timed out')));
    });
  }

  // Changes into a path one directory at a time; with create, makes the missing ones.
  async cd(path, { create = false } = {}) {
    for (const part of path.split('/').filter(Boolean)) {
      try {
        await this.send(`CWD ${part}`, [250]);
      } catch (err) {
        if (!create) throw err;
        await this.send(`MKD ${part}`, [257]);
        await this.send(`CWD ${part}`, [250]);
      }
    }
  }

  // One transfer on a data connection: sends cmd and waits for the server's go-ahead (then calls
  // go, which may start sending), for done (the data connection finished) and the closing reply.
  // The control connection is quiet while the data flows, so its timeout is off until done; the
  // whole transfer gets transferMs. If the transfer fails part way (too large, too slow, cut off),
  // what the control connection will say next is unknown, so it is closed too.
  async transfer(data, cmd, done, { go, refused } = {}) {
    done.catch(() => {});   // it can fail before it is awaited
    try {
      await this.send(cmd, [125, 150]);
    } catch (err) {
      data.destroy();
      if (refused) return refused(err);
      throw err;
    }
    this.socket.setTimeout(0);
    const deadline = setTimeout(() => data.destroy(new FtpError('FTP: the transfer took too long')), this.transferMs);
    try {
      go?.();
      await done;
    } catch (err) {
      data.destroy();
      this.abandon(err);
      throw err;
    } finally {
      clearTimeout(deadline);
      if (!this.closed) this.socket.setTimeout(this.timeoutMs);
    }
    await this.expect(null, [226, 250]);
  }

  abandon(err) {
    this.fail(err);
    this.socket.destroy();
  }

  async put(name, bytes) {
    const data = await this.dataConnection();
    const done = new Promise((resolve, reject) => { data.on('close', resolve); data.on('error', reject); });
    await this.transfer(data, `STOR ${name}`, done, { go: () => data.end(Buffer.from(bytes)) });
  }

  // Reads the data connection, at most maxBytes: past that it is cut off and this fails, so a
  // server that streams without end can't fill the memory.
  readAll(data, maxBytes, what) {
    const chunks = [];
    let size = 0;
    const done = new Promise((resolve, reject) => {
      data.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) data.destroy(new FtpError(`FTP: ${what} is larger than ${maxBytes} bytes`, 'too-large'));
        else chunks.push(c);
      });
      data.on('end', resolve);
      data.on('error', reject);
      data.on('close', () => reject(new FtpError('FTP: data connection closed early')));   // no-op after end
    });
    return { done, bytes: () => Buffer.concat(chunks) };
  }

  async get(name, { maxBytes = MAX_GET_BYTES } = {}) {
    const data = await this.dataConnection();
    const r = this.readAll(data, maxBytes, name);
    await this.transfer(data, `RETR ${name}`, r.done);
    return new Uint8Array(r.bytes());
  }

  // Names in the current directory.
  async list() {
    const data = await this.dataConnection();
    const r = this.readAll(data, MAX_LIST_BYTES, 'the directory listing');
    let empty = false;
    // 450/550: an empty or missing directory.
    await this.transfer(data, 'NLST', r.done, { refused: (err) => { if (err.code === 450 || err.code === 550) empty = true; else throw err; } });
    if (empty) return [];
    return r.bytes().toString('latin1').split(/\r?\n/).map((l) => l.replace(/^.*\//, '')).filter(Boolean);
  }

  async delete(name) { await this.send(`DELE ${name}`, [250]); }

  async close() {
    if (!this.closed) try { await this.send('QUIT', [221]); } catch {}
    this.socket.destroy();
  }
}
