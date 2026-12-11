// RSID, fldigi's mode identifier, for the whole page: fldigi's RxID and TxID.
//
// RxID: while listening, the detector (rsid-worker.js, fldigi's rsid.cxx) watches the whole
// passband for an RSID, in the keyboard modes (any mode with "in every mode" on). When it hears one,
// a notice above the waterfall names the mode and its frequency ("RSID: MFSK16 at 1520 Hz") with a
// button to switch to that mode and tune there, as fldigi's "Notify only"; with Auto-switch on it
// switches at once, as fldigi's default. An RSID for a mode the page doesn't have is named only.
//
// TxID: a keyboard mode's over starts with the RSID for its mode and submode, at its frequency
// (modes/keyboard/panel.js asks rsidAhead() for it), as fldigi's TxID.
//
// The modes take part through two hooks (app.js): tuning() -> { submode, hz, fec? }, what the mode
// is set to, and tuneTo({ submode, hz, fec }), switching it to that (rsid-core.js names the
// submodes). Keyboard modes have both; SSTV and weather fax are switched to without tuning.
import { settings, addDefaults, onSettingsChange } from './settings.js';
import { addInputTap, isListening } from './audio.js';
import { onTxChange, transmitting } from './transmit.js';
import { $ } from './ui.js';
import { heardRsid, rsidFor } from './rsid-core.js';
import { workerClient } from './worker-client.js';

addDefaults({
  rsidRx: false,         // fldigi's RxID: listen for RSIDs
  rsidTx: false,         // fldigi's TxID: send the RSID before each over in a keyboard mode
  rsidAuto: false,       // switch to the mode heard at once (fldigi's default), not only say so ("Notify only")
  rsidAllModes: false,   // listen in every mode, not only the keyboard modes
});

// ---------------------------------------------------------------- the worker
// Started when first needed: RxID or TxID turned on. If it fails (the RSID modem did not load, or
// the worker crashed) it stays failed: requests waiting are rejected, and so is each one after
// (./worker-client.js), so TxID ends a transmission with a message instead of waiting for ever.
let client = null;
function start() {
  if (client) return client;
  client = workerClient(new Worker(new URL('./rsid-worker.js', import.meta.url), { type: 'module' }), {
    onEvent(m) { if (m.type === 'heard') heard(heardRsid(m)); },
    onFailed(why) { show({ text: `RSID did not load: ${why}` }); },
  });
  addInputTap((port) => client.post({ type: 'rxPort' }, [port]));
  return client;
}
const request = (msg) => start().request(msg);

// ---------------------------------------------------------------- TxID
// The RSID to send before an over in this mode (Int16Array, 48 kHz), or null: TxID off, or no RSID
// for the mode's submode (fldigi has none for RTTY at 85, 425 or 850 Hz shift, MFSK4 and others).
export async function rsidAhead(modeId, tuning) {
  if (!settings.rsidTx || !tuning) return null;
  const name = rsidFor(modeId, tuning);
  if (!name) return null;
  // TxID on but no RSID to be had (the modem did not load): the transmission says so and doesn't
  // start, rather than going out without the RSID asked for.
  const pcm = await request({ type: 'encode', name, hz: tuning.hz }).catch((err) => {
    throw new Error(client.failed ? `RSID did not load: ${client.failed}` : err.message);
  });
  return pcm?.length ? pcm : null;
}

// ---------------------------------------------------------------- RxID
let modes = [], activate = null, active = null;

// From app.js: the modes, how to switch to one, and each switch.
export function initRsid(list, activateMode) {
  modes = list;
  activate = activateMode;
  if (settings.rsidRx || settings.rsidTx) start();
  showListening();
}
export function setRsidMode(m) {
  active = m;
  showListening();
}

// Listening when RxID is on and the mode is a keyboard mode, or "in every mode" is on.
function showListening() {
  const on = settings.rsidRx && !!active && (!!active.tuning || settings.rsidAllModes);
  if (on) start();
  client?.post({ type: 'listen', on });
  document.body.classList.toggle('rsid-rx', on);
}
onSettingsChange((c) => {
  if ('rsidRx' in c || 'rsidAllModes' in c) showListening();
  if ('rsidTx' in c && settings.rsidTx) start();
  if ('rsidRx' in c && !settings.rsidRx) show(null);
});
onTxChange((on) => {
  client?.post({ type: 'txActive', on });
  if ($('rsid-go')) $('rsid-go').disabled = on;
});

function heard(h) {
  if (!isListening()) return;
  const m = h.mode && modes.find((x) => x.id === h.mode);
  const time = new Date().toISOString().slice(11, 16);
  if (!m) {
    show({ text: (h.hz == null ? `RSID: ${h.label}: a mode EasyPal Next doesn't have.` : `RSID: ${h.label} at ${h.hz} Hz: a mode EasyPal Next doesn't have.`), title: `fldigi's RSID ${h.name}, heard ${time} UTC` });
    return;
  }
  if (settings.rsidAuto && !transmitting()) {
    switchTo(m, h);
    show({ text: (h.hz == null ? `RSID: ${h.label}: switched to it.` : `RSID: ${h.label} at ${h.hz} Hz: switched to it.`), title: `Heard ${time} UTC; switched by itself, as set in Station setup` });
    return;
  }
  const here = m === active && sameTuning(m, h);
  show({
    // Whole sentences, each in the dictionaries.
    text: (!here ? (h.hz == null ? `RSID: ${h.label}` : `RSID: ${h.label} at ${h.hz} Hz`) : h.hz == null ? `RSID: ${h.label}: where you are.` : `RSID: ${h.label} at ${h.hz} Hz: where you are.`),
    title: `fldigi's RSID ${h.name}, heard ${time} UTC`,
    button: here ? null : {
      label: m === active && sameTuning(m, { ...h, hz: null }) ? 'Tune' : 'Switch',   // the submode as it is: only the frequency moves
      // Whole sentences: switch to another mode or not, a frequency or not.
      title: m === active ? (h.hz == null ? h.label : `${h.label}, tuned to ${h.hz} Hz`)
        : h.hz == null ? `Switch to ${m.name}, ${h.label}` : `Switch to ${m.name}, ${h.label}, tuned to ${h.hz} Hz`,
      go: () => { switchTo(m, h); show(null); },
    },
  });
}

function sameTuning(m, h) {
  const t = m.tuning?.();
  if (!t) return true;
  return (h.submode == null || t.submode === h.submode) && (h.fec == null || !!t.fec === h.fec) && (h.hz == null || Math.abs(t.hz - h.hz) < 3);
}

function switchTo(m, h) {
  if (transmitting()) return;
  if (m !== active) activate(m);
  if (h.submode != null || h.hz != null) m.tuneTo?.({ submode: h.submode, hz: h.hz, ...(h.fec == null ? {} : { fec: h.fec }) });
}

// The notice: { text, title, button: { label, title, go } }, or null to hide it.
function show(n) {
  const box = $('rsid-note');
  box.textContent = '';
  box.hidden = !n;
  if (!n) return;
  const text = Object.assign(document.createElement('span'), { className: 'grow', textContent: n.text });
  if (n.title) text.title = n.title;
  box.append(text);
  if (n.button) {
    const b = Object.assign(document.createElement('button'), { type: 'button', id: 'rsid-go', textContent: n.button.label, title: n.button.title, disabled: transmitting() });
    b.onclick = n.button.go;
    box.append(b);
  }
  const x = Object.assign(document.createElement('button'), { type: 'button', className: 'secondary', textContent: '×', title: 'Close' });
  x.setAttribute('aria-label', 'Close the RSID notice');
  x.onclick = () => show(null);
  box.append(x);
}
