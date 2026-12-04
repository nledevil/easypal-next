// A small FTP client (Node), for hybrid mode: browsers cannot speak FTP, so serve.mjs does it
// for the page. Passive mode only (EPSV, else PASV), binary transfers.
//   const ftp = await FtpClient.connect({ host, port, user, password });
//   await ftp.cd('n0call/HybridFiles1', { create: true });
//   await ftp.put('de_N0CALL-1-photo.jp2', bytes);  const bytes = await ftp.get(name);
//   await ftp.list(); await ftp.delete(name); await ftp.close();
import net from 'node:net';

const TIMEOUT_MS = 20000;

export class FtpError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

export class FtpClient {
  static async connect({ host, port = 21, user = 'anonymous', password = '' }) {
    const c = new FtpClient(host);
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

  constructor(host) {
    this.host = host;
    this.lines = [];
    this.waiters = [];
    this.partial = '';
  }

  open(host, port) {
    return new Promise((resolve, reject) => {
      this.socket = net.connect({ host, port, timeout: TIMEOUT_MS }, resolve);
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
      const s = net.connect({ host: this.host, port, timeout: TIMEOUT_MS }, () => resolve(s));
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

  async put(name, bytes) {
    const data = await this.dataConnection();
    const closed = new Promise((resolve, reject) => { data.on('close', resolve); data.on('error', reject); });
    try {
      await this.send(`STOR ${name}`, [125, 150]);
    } catch (err) {
      data.destroy();
      throw err;
    }
    data.end(Buffer.from(bytes));
    await closed;
    await this.expect(null, [226, 250]);
  }

  async get(name) {
    const data = await this.dataConnection();
    const chunks = [];
    const done = new Promise((resolve, reject) => {
      data.on('data', (c) => chunks.push(c));
      data.on('end', resolve);
      data.on('error', reject);
    });
    try {
      await this.send(`RETR ${name}`, [125, 150]);
    } catch (err) {
      data.destroy();
      throw err;
    }
    await done;
    await this.expect(null, [226, 250]);
    return new Uint8Array(Buffer.concat(chunks));
  }

  // Names in the current directory.
  async list() {
    const data = await this.dataConnection();
    let text = '';
    const done = new Promise((resolve, reject) => {
      data.setEncoding('latin1');
      data.on('data', (c) => { text += c; });
      data.on('end', resolve);
      data.on('error', reject);
    });
    try {
      await this.send('NLST', [125, 150]);
    } catch (err) {
      data.destroy();
      if (err.code === 450 || err.code === 550) return [];   // empty or missing directory
      throw err;
    }
    await done;
    await this.expect(null, [226, 250]);
    return text.split(/\r?\n/).map((l) => l.replace(/^.*\//, '')).filter(Boolean);
  }

  async delete(name) { await this.send(`DELE ${name}`, [250]); }

  async close() {
    try { await this.send('QUIT', [221]); } catch {}
    this.socket.destroy();
  }
}
