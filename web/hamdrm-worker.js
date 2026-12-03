// Runs the HamDRM modem (WebAssembly) off the main thread.
//
// in:  {type:'rx', samples: Float32Array}         48 kHz audio for the receiver
//      {type:'rxPort'} + MessagePort transfer      same, but straight from the capture worklet
//      {type:'resetRx'}
//      {type:'txActive', on}                           pause the receiver while we transmit
//      {type:'encode', id, bytes: Uint8Array, name, opts}      -> result: Int16Array, 48 kHz audio
//      {type:'encodeJp2', id, rgba, width, height, maxBytes}   -> result: Uint8Array .jp2 file
// out: {type:'ready', sampleRate}
//      {type:'file', name, callsign, data: Uint8Array, preview?: Blob}   preview: PNG of a JPEG 2000 picture
//      {type:'status', text}
//      {type:'stats', snr, sync}
//      {type:'result', id, value} | {type:'error', id, message}

import createHamdrm from './wasm/hamdrm.mjs';

const m = await createHamdrm();
let rx = null;
let lastStats = 0;
let txActive = false;

// EasyPal sends pictures as JPEG 2000, which browsers cannot show: decode them to PNG here.
async function jp2Preview(name, data) {
  if (!/\.(jp2|j2k|j2c)$/i.test(name)) return undefined;
  const img = m.decodeJp2(data);
  if (!img) return undefined;
  const canvas = new OffscreenCanvas(img.width, img.height);
  canvas.getContext('2d').putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
  return canvas.convertToBlob({ type: 'image/png' });
}

async function deliverFile(f) {
  let preview;
  try { preview = await jp2Preview(f.name, f.data); } catch { /* show it as a plain file */ }
  postMessage({ type: 'file', name: f.name, callsign: f.callsign, data: f.data, preview }, [f.data.buffer]);
}

function newReceiver() {
  if (rx) rx.delete();
  rx = new m.Receiver();
  rx.setCallbacks(
    (f) => { deliverFile(f); },
    (text) => { if (text.trim()) postMessage({ type: 'status', text }); },
  );
}

function pushRx(samples) {
  if (txActive) return;   // our own signal coming back through the radio's monitor
  if (!rx) newReceiver();
  rx.push(samples);
  const now = performance.now();
  if (now - lastStats > 250) {
    lastStats = now;
    postMessage({ type: 'stats', snr: rx.snr(), sync: rx.frameSync() });
  }
}

function reply(id, fn) {
  try {
    const value = fn();
    postMessage({ type: 'result', id, value }, value?.buffer ? [value.buffer] : []);
  } catch (err) {
    postMessage({ type: 'error', id, message: err?.message || String(err) });
  }
}

onmessage = (e) => {
  const msg = e.data;
  switch (msg.type) {
    case 'rx':
      pushRx(msg.samples);
      break;
    case 'rxPort':
      e.ports[0].onmessage = (p) => pushRx(p.data);
      break;
    case 'resetRx':
      newReceiver();
      break;
    case 'txActive':
      txActive = !!msg.on;
      break;
    case 'encode':
      reply(msg.id, () => m.encode(msg.bytes, msg.name, msg.opts));
      break;
    case 'encodeJp2':
      reply(msg.id, () => {
        const out = m.encodeJp2(msg.rgba, msg.width, msg.height, msg.maxBytes);
        if (!out) throw new Error('JPEG 2000 encoding failed');
        return out;
      });
      break;
  }
};

newReceiver();
postMessage({ type: 'ready', sampleRate: m.sampleRate });
