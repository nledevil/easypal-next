// A tiny in-memory FTP server, for testing hybrid mode without a real one. Not for real use.
//   const srv = await startFtpServer({ user: 'u', password: 'p', pasvOnly: false });
//   srv.port; srv.files (Map "dir/name" -> Buffer); await srv.close();
//   streams: { "dir/name": async (dataSocket) => {...} }   RETR of that path runs the function
//            instead (to test servers that send slowly or without end); 226 follows once it returns.
// Run alone for a manual test:  node web/test/ftp-server.mjs [port] [user] [password]
import net from 'node:net';
import { fileURLToPath } from 'node:url';

export function startFtpServer({ port = 0, user = 'test', password = 'test', pasvOnly = false, log = false, streams = {} } = {}) {
  const files = new Map();
  const dirs = new Set(['']);
  const sockets = new Set();

  const server = net.createServer((ctl) => {
    sockets.add(ctl);
    ctl.on('close', () => sockets.delete(ctl));
    ctl.on('error', () => {});
    let cwd = '';
    let loggedIn = false;
    let pendingUser = null;
    let dataServer = null;
    let dataSocket = null;
    const reply = (line) => { if (log) console.log('<', line); ctl.write(line + '\r\n'); };
    const path = (name) => (name.startsWith('/') ? name.slice(1) : [cwd, name].filter(Boolean).join('/'));

    // Passive data connection: resolves with the socket once the client connects.
    const openData = () => new Promise((resolve) => {
      dataServer?.close();
      dataServer = net.createServer((s) => { dataSocket = s; resolve(s); dataServer.close(); });
      dataServer.listen(0, '127.0.0.1');
      dataServer.ready = new Promise((r) => dataServer.on('listening', r));
    });
    let dataReady = null;
    const withData = async (fn) => {
      if (!dataReady) return reply('425 Use PASV first');
      const s = await dataReady;
      dataReady = null;
      reply('150 Opening data connection');
      await fn(s);
    };

    reply('220 test FTP server');
    let buf = '';
    ctl.setEncoding('latin1');
    ctl.on('data', async (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, '');
        buf = buf.slice(i + 1);
        if (log) console.log('>', line);
        const sp = line.indexOf(' ');
        const cmd = (sp < 0 ? line : line.slice(0, sp)).toUpperCase();
        const arg = sp < 0 ? '' : line.slice(sp + 1);
        if (cmd === 'USER') { pendingUser = arg; reply('331 Password required'); continue; }
        if (cmd === 'PASS') {
          loggedIn = pendingUser === user && arg === password;
          reply(loggedIn ? '230 Logged in' : '530 Login incorrect');
          continue;
        }
        if (cmd === 'QUIT') { reply('221 Bye'); ctl.end(); continue; }
        if (!loggedIn) { reply('530 Not logged in'); continue; }
        switch (cmd) {
          case 'TYPE': reply('200 Type set'); break;
          case 'SYST': reply('215 UNIX Type: L8'); break;
          case 'PWD': reply(`257 "/${cwd}"`); break;
          case 'CWD': {
            const p = arg === '/' ? '' : path(arg);
            if (dirs.has(p)) { cwd = p; reply('250 OK'); } else reply('550 No such directory');
            break;
          }
          case 'MKD': {
            const p = path(arg);
            if (dirs.has(p)) reply('550 Exists'); else { dirs.add(p); reply(`257 "/${p}" created`); }
            break;
          }
          case 'EPSV':
            if (pasvOnly) { reply('500 EPSV not understood'); break; }
          // fall through
          case 'PASV': {
            dataReady = openData();
            await dataServer.ready;
            const p = dataServer.address().port;
            if (cmd === 'EPSV') reply(`229 Entering Extended Passive Mode (|||${p}|)`);
            // announce a private address, as a server behind NAT would: clients must ignore it
            else reply(`227 Entering Passive Mode (10,9,8,7,${p >> 8},${p & 255})`);
            break;
          }
          case 'STOR': {
            const p = path(arg);
            await withData(async (s) => {
              const chunks = [];
              for await (const c of s) chunks.push(c);
              files.set(p, Buffer.concat(chunks));
              reply('226 Transfer complete');
            });
            break;
          }
          case 'RETR': {
            const p = path(arg);
            if (streams[p]) {
              await withData(async (s) => { s.on('error', () => {}); await streams[p](s); if (!ctl.destroyed) reply('226 Transfer complete'); });
              break;
            }
            if (!files.has(p)) { dataReady?.then((s) => s.destroy()); dataReady = null; reply('550 No such file'); break; }
            await withData(async (s) => { s.end(files.get(p)); await new Promise((r) => s.on('close', r)); reply('226 Transfer complete'); });
            break;
          }
          case 'NLST': {
            const prefix = cwd ? cwd + '/' : '';
            const names = [...files.keys()].filter((k) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/'))
              .map((k) => k.slice(prefix.length));
            await withData(async (s) => { s.end(names.map((n) => n + '\r\n').join('')); await new Promise((r) => s.on('close', r)); reply('226 Done'); });
            break;
          }
          case 'DELE': {
            const p = path(arg);
            if (files.delete(p)) reply('250 Deleted'); else reply('550 No such file');
            break;
          }
          default: reply('502 Not implemented');
        }
      }
    });
    ctl.on('close', () => { dataServer?.close(); dataSocket?.destroy(); });
  });

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        files,
        dirs,
        close: () => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(r); }),
      });
    });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [port = 2121, user = 'test', password = 'test'] = process.argv.slice(2);
  const srv = await startFtpServer({ port: Number(port), user, password, log: true });
  console.log(`test FTP server on 127.0.0.1:${srv.port}, login ${user}/${password}`);
}
