// The weather fax and NAVTEX receivers in a worker: fldigi's modems (WebAssembly, wefax-core.js)
// decoding the live audio. One receiver at a time (fldigi's modems share their globals): a new
// submode makes a new one.
//
// Messages in:
//   {type:'rxPort'} + MessagePort transfer   live audio: 48 kHz Float32Array blocks (~100 ms)
//   {type:'stop'}                            the receiver is off (another mode is active)
//   {type:'config', cfg}                     {submode: 'fax' | 'navtex' | 'sitorb', fax: {ioc, lpm,
//                                            filter, afc, autoCenter, maxRows, slant, guard}, navtex: {afc, guard,
//                                            reverse, ita2}, freq (NAVTEX, Hz), dialHz, station}
//   {type:'freq', hz}                        NAVTEX: listen here (the centre between mark and space)
//   {type:'dial', hz}                        the radio's frequency, for the pictures' names
//   {type:'command', what, value}            fax: 'skipApt', 'skipPhasing', 'abort', 'manual'
//                                            (value: on), 'center' (value: px, relative), 'save',
//                                            'redraw'
//   {type:'txActive', on}                    ignore the audio while on (receive only: nothing is sent
//                                            here, but another program may key the radio)
//   {type:'ping', id}                        -> result: 'ready'
//   {type:'rx', samples}                     audio from a recording, decoded as live audio is
//   {type:'push', id, samples}               -> result: {state, ...} once decoded (as 'rx', and the
//                                            'fax' or 'navtex' message goes out as well)
// Messages out:
//   {type:'fax', state, metric, snr, carrier, manual, center, height, rows: {epoch, width, from,
//          height, pixels} | null}           after each block (rows: what changed)
//   {type:'faxSaved', name, time, png: Uint8Array, width, height, extra, comments}
//   {type:'faxSkipped', height, extra}       fldigi ended a picture too short to be one (noise)
//   {type:'navtex', text, messages, state, metric, snr, freq}
//   {type:'result', id, result} | {type:'error', id, message}
//   {type:'failed', message}                 the modem did not load
import createWefax from '../../wasm/wefax.mjs';
import { FaxModem, NavtexModem, greyPng, faxFileName, keepFax } from './wefax-core.js';

let module = null;
const loaded = createWefax().then((m) => { module = m; },
  (err) => { postMessage({ type: 'failed', message: err.message || String(err) }); throw err; });

let cfg = { submode: 'fax', fax: {}, navtex: {}, freq: 1000, dialHz: 0, station: '' };
let fax = null, nav = null;
let port = null;
let txOn = false;

// The receiver for the submode, made when first needed.
function receiver() {
  if (cfg.submode === 'fax') {
    if (nav) { nav.delete(); nav = null; }
    if (!fax) { fax = new FaxModem(module); fax.configure(cfg.fax); fax.setDial(cfg.dialHz); }
    return fax;
  }
  if (fax) { fax.delete(); fax = null; }
  if (!nav) { nav = new NavtexModem(module); nav.configure({ ...cfg.navtex, sitorB: cfg.submode === 'sitorb' }); nav.setFrequency(cfg.freq); }
  return nav;
}

async function keep(saved, asked = false) {
  if (!asked && !keepFax(saved)) {
    postMessage({ type: 'faxSkipped', height: saved.height, extra: saved.extra });
    return;
  }
  const time = Date.now();
  const name = faxFileName({ time, dialHz: cfg.dialHz, station: cfg.station, extra: saved.extra });
  const text = { Software: 'EasyPal Next (fldigi 4.2.13 wefax)', Comment: saved.comments };
  if (cfg.station) text.Title = cfg.station;
  const png = await greyPng(saved.pixels, saved.width, saved.height, text);
  postMessage({ type: 'faxSaved', name, time, png, width: saved.width, height: saved.height, extra: saved.extra,
    comments: saved.comments }, [png.buffer]);
}

function heard(samples) {
  if (txOn) return null;
  const rx = receiver();
  const r = rx.push(samples);
  if (rx === fax) {
    const { saved, ...rest } = r;
    const msg = { type: 'fax', ...rest };
    postMessage(msg, rest.rows ? [rest.rows.pixels.buffer] : []);
    for (const s of saved) keep(s);
    return { state: rest.state, height: rest.height, saved: saved.length };
  }
  postMessage({ type: 'navtex', ...r });
  return { state: r.state, text: r.text, messages: r.messages.length };
}

let queue = loaded;
onmessage = (e) => { queue = queue.then(() => handle(e)); };

function handle(e) {
  const m = e.data;
  try {
    switch (m.type) {
      case 'rxPort':
        port?.close();
        port = e.ports[0];
        port.onmessage = (p) => heard(p.data);
        break;
      case 'stop':
        port?.close();
        port = null;
        break;
      case 'config': {
        const c = m.cfg;
        cfg = { ...cfg, ...c, fax: { ...cfg.fax, ...c.fax }, navtex: { ...cfg.navtex, ...c.navtex } };
        // NAVTEX and SITOR-B are one receiver with a switch; fax is another (receiver() swaps).
        if (fax && cfg.submode === 'fax') { fax.configure(cfg.fax); fax.setDial(cfg.dialHz); }
        if (nav && cfg.submode !== 'fax') { nav.configure({ ...cfg.navtex, sitorB: cfg.submode === 'sitorb' }); nav.setFrequency(cfg.freq); }
        receiver();
        if (fax) postMessage({ type: 'fax', ...fax.stats(), rows: fax.changes(true) });
        break;
      }
      case 'freq':
        cfg.freq = m.hz;
        nav?.setFrequency(m.hz);
        break;
      case 'dial':
        cfg.dialHz = m.hz;
        fax?.setDial(m.hz);
        break;
      case 'command': {
        const f = receiver();
        if (f !== fax) break;
        if (m.what === 'skipApt') f.skipApt();
        else if (m.what === 'skipPhasing') f.skipPhasing();
        else if (m.what === 'abort') f.abort();
        else if (m.what === 'manual') f.setManual(m.value);
        else if (m.what === 'center') f.setCenter(f.center() + m.value);
        else if (m.what === 'save') {
          const s = f.saveNow();
          if (s.height > 0) keep(s, true);
        }
        const rows = f.changes(m.what === 'redraw');
        postMessage({ type: 'fax', ...f.stats(), rows }, rows ? [rows.pixels.buffer] : []);
        break;
      }
      case 'txActive':
        txOn = m.on;
        break;
      case 'ping':
        postMessage({ type: 'result', id: m.id, result: 'ready' });
        break;
      case 'rx':
        heard(m.samples);
        break;
      case 'push':
        postMessage({ type: 'result', id: m.id, result: heard(m.samples) });
        break;
    }
  } catch (err) {
    if (m.id) postMessage({ type: 'error', id: m.id, message: err.message || String(err) });
    else console.warn('wefax worker:', err);
  }
}
