// The keyboard modes' panel, shared by PSK, RTTY and CW: received text with clickable callsigns
// and the echo of what is sent, the type-ahead TX box with Send/End, Stop, Clear, the CQ and
// "call de me" macros and Tune, the QSO box (Call, Name, RST both ways, Log QSO), decoding a
// recording, and the plumbing to the mode's modem worker. A mode supplies only what differs: its
// worker and how it encodes, its controls row, and its log entry. keyboardMode() builds the panel
// and returns the mode object the shell (../../app.js) plugs in.
//
// The page has, for each keyboard mode, an empty panel holding just its controls row:
//   <section id="psk-panel" class="panel wide kbd-panel" data-mode="psk" hidden>
//     <div class="row kbd-controls">…the mode's own controls…</div>
//   </section>
// and keyboardMode() fills it from index.html's <template id="kbd-panel">. Each part of the
// template with data-part="x" gets the id "<mode>-x" (psk-rx, psk-tx, psk-send, psk-call…).
//
// keyboardMode(spec), spec (only id, name, title and worker are needed):
//   id, name, title          as any mode (app.js); heading: the panel's title (default: name)
//   worker                   the URL of the modem's worker module (made with new URL from import.meta.url). It
//                            answers {type:'ping', id} once loaded, takes {type:'rxPort'} + port,
//                            {type:'rx', samples} (a recording) and {type:'txActive', on}, and
//                            posts {type:'text', text}, {type:'failed', message} and
//                            {type:'result', id, result} | {type:'error', id, message}
//   onMessage(m)             the worker's other messages (signal readings)
//   tx: {                    how the mode sends
//     open()                 -> a transmission: { encode(text, { finish }), close?() }, as
//                               TxFeeder (stream.js) uses it; called on Send
//     prepare(text)          the text as it will go out (RTTY: capitals, Baudot only); default as typed
//     note(boxText)          the hint under the TX box (what can't be sent, the airtime): a string, or sentences for setText
//     item()                 sendAudio()'s fields: { name, mode, noWait } (noId: the panel adds the IDs)
//     withId                 add the shell's waterfall text before and CW ID after, when they are on
//     idleHoldMs             the box empty this long ends the transmission (3000)
//   }
//   macros: { cq(me), callDe(call, me) }   the macros' text; cqSends: CQ also sends (PSK)
//   qso: { entry({ call, name, rstSent, rstRcvd, timeOn, time, dialHz }) -> a log entry,
//          check(q) -> '' or what is wrong, label?() -> "PSK31" for the status line }
//   decodeFile               offer "Decode a recording" (default true)
//   tips: { rx, rxHint, tx, send, cq, callDe, call, log }   tooltips that differ from the
//                            defaults (rxHint: the line beside "Received")
//   tour: { controls: { title, text }, idle, logMode, rx }   the guided tour's words for this mode:
//                            its controls row, what fills a pause in typing, how its QSOs are
//                            logged, and (rx) what the received pane shows
//   rxView(pane)             optional: the mode shows what it receives itself, in the received
//                            pane (an element, emptied for it), instead of the panel's text (Hell
//                            paints columns, it has no text). Returns { addText(kind, text),
//                            clear() }: the panel hands it the echo of what we send ('tx', as each
//                            character starts going out), the worker's {type:'text'}, and Clear.
//   tuning(), tuneTo(to)     what the mode is set to, { submode, hz } (fec: DominoEX's), and switching it there
//                            (an RSID heard, ../../rsid.js); with TxID on, an over starts with tuning()'s RSID
//   init(), activate(), deactivate(), txActive(on), waterfallClick(hz), signalPresent(), and the
//   optional hooks signalName, waterfallHint and waterfallHelp: passed on to the shell (app.js)
//
// The result is the mode object, plus: worker ({ post, request }), panel (the section), part(x)
// (an element of the panel), addText(kind, text) ('rx' or 'tx'), addBlock(el) (an element in the
// received pane after the text so far, the text going on after it: MFSK's and THOR's pictures),
// callIn(), the Call box's callsign, onCall(fn) (fn(call) when it changes: THOR's avatars),
// setHeading(text), setStatus(text, kind), setTxStatus(text, kind), showTxState(), showMacros(),
// showTxNote() and isActive().
import { settings, onSettingsChange } from '../../settings.js';
import { currentFrequency } from '../../ptt.js';
import { formatFrequency } from '../../cat.js';
import { SAMPLE_RATE, decodeAudioFile, isListening } from '../../audio.js';
import { sendAudio, sendTune, transmitting, stopTransmitting, onTxChange, waterfallTextPcm } from '../../transmit.js';
import { morsePcm, joinPcm } from '../../ops.js';
import { log } from '../../log.js';
import { $, setStatus as setStatusOf, showHeaderState, openSetup, setText } from '../../ui.js';
import { rsidAhead } from '../../rsid.js';
import { withRsid } from '../../rsid-core.js';
import { splitCalls, takePiece, insertAt, qsoProblem } from './text.js';
import { TxFeeder } from './stream.js';
import { keyboardSpotter } from '../../pskreporter-ui.js';

const MAX_SEGMENTS = 400;   // pieces of received and sent text kept on screen
const SEGMENT_CHARS = 400;  // a piece is closed at the next space after this many characters
const ID_GAP = 0.5;         // seconds between the waterfall text or CW ID and the text

// ---------------------------------------------------------------- the worker
// Requests get an id and a promise; other messages go to onEvent.
export function startWorker(url, { onEvent, onFailed }) {
  const w = new Worker(url, { type: 'module' });
  const pending = new Map();
  let nextId = 1;
  w.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'failed') { onFailed(m.message); return; }
    if ((m.type === 'result' || m.type === 'error') && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.type === 'error') p.reject(new Error(m.message)); else p.resolve(m.result);
      return;
    }
    onEvent(m);
  };
  w.onerror = (e) => onFailed(e.message || 'unknown error');
  return {
    post: (msg, transfer = []) => w.postMessage(msg, transfer),
    request(msg, transfer = []) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        w.postMessage({ ...msg, id }, transfer);
      });
    },
  };
}

export function keyboardMode(spec) {
  const { id, name } = spec;
  const tips = spec.tips || {};
  const txSpec = { prepare: (t) => t, note: () => '', item: () => ({ name }), idleHoldMs: 3000, ...spec.tx };
  const statusId = `${id}-status`, txStatusId = `${id}-tx-status`;

  // ---------------------------------------------------------------- the panel
  const panel = $(`${id}-panel`);
  const controls = panel.querySelector('.kbd-controls');
  panel.append($('kbd-panel').content.cloneNode(true));
  if (controls) panel.querySelector('.kbd-controls-slot').replaceWith(controls);
  else panel.querySelector('.kbd-controls-slot').remove();
  for (const el of panel.querySelectorAll('[data-part]')) el.id = `${id}-${el.dataset.part}`;
  const part = (p) => $(`${id}-${p}`);
  const setStatus = (text, kind = '') => setStatusOf(statusId, text, kind);
  const setTxStatus = (text, kind = '') => setStatusOf(txStatusId, text, kind);
  const setTip = (p, text) => { if (text) part(p).title = text; };
  part('title').textContent = spec.heading || name;
  setTip('rx', tips.rx);
  if (tips.rxHint) part('rx-hint').textContent = tips.rxHint;
  setTip('tx', tips.tx);
  setTip('send', tips.send);
  setTip('cq', tips.cq);
  setTip('call', tips.call);
  setTip('log', tips.log);
  if (tips.txPlaceholder) part('tx').placeholder = tips.txPlaceholder;
  if (spec.decodeFile === false) part('file-row').remove();
  const box = part('tx');
  let active = false, ready = false;

  // PSK Reporter (pskreporter-ui.js): a callsign heard after CQ, DE or QRZ, live (not a recording),
  // at the dial plus the frequency the log entry would have. Not for a mode that paints (Hell).
  let decodingFile = false;
  const spotter = spec.rxView || !spec.qso ? null : keyboardSpotter(() => {
    const e = spec.qso.entry({ call: '', rstSent: '', rstRcvd: '', timeOn: Date.now(), time: Date.now(), dialHz: currentFrequency() || 0 });
    return { freqHz: e?.freqHz || 0, mode: spec.qso.label?.() || name };
  });

  // ---------------------------------------------------------------- the worker
  const worker = startWorker(spec.worker, {
    onEvent(m) {
      if (m.type === 'text') { addText('rx', m.text); if (!decodingFile) spotter?.feed(m.text); }
      else spec.onMessage?.(m);
    },
    onFailed(why) {
      showHeaderState({ mode: id, ready: false, text: `${name} modem failed` });
      setStatus(`The ${name} modem did not load: ${why}`, 'bad');
    },
  });

  // ---------------------------------------------------------------- received text
  // Received text, and ours as it goes out, in pieces of one kind. Only the last piece changes;
  // words that look like callsigns are links that put the call in the Call box. Our own text
  // starts and ends on a new line, as fldigi does.
  const pane = part('rx');
  const segments = [];   // { kind: 'rx' | 'tx', text, el }
  const view = spec.rxView ? spec.rxView(pane) : null;
  function addText(kind, text) {
    if (!text) return;
    if (view) { view.addText(kind, text); return; }
    const atBottom = pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 30;
    let seg = segments.at(-1);
    if (seg && seg.kind !== kind && seg.text && !seg.text.endsWith('\n')) { seg.text += '\n'; render(seg); }
    for (const ch of text) {
      if (ch === '\b') { if (seg?.kind === kind) seg.text = seg.text.slice(0, -1); continue; }
      if (!seg || seg.kind !== kind || (seg.text.length > SEGMENT_CHARS && /\s$/.test(seg.text))) {
        if (seg) render(seg);
        seg = { kind, text: '', el: Object.assign(document.createElement('span'), { className: `kbd-seg-${kind}` }) };
        segments.push(seg);
        pane.append(seg.el);
      }
      seg.text += ch;
    }
    if (seg) render(seg);
    while (segments.length > MAX_SEGMENTS) segments.shift().el.remove();
    if (atBottom) pane.scrollTop = pane.scrollHeight;
  }
  // An element (a picture) in the pane: the text so far ends before it, and goes on after it.
  function addBlock(el) {
    if (view) return;
    const atBottom = pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 30;
    const seg = segments.at(-1);
    if (seg?.text && !seg.text.endsWith('\n')) { seg.text += '\n'; render(seg); }
    segments.push({ kind: 'block', text: '', el });
    pane.append(el);
    while (segments.length > MAX_SEGMENTS) segments.shift().el.remove();
    if (atBottom) pane.scrollTop = pane.scrollHeight;
  }
  function render(seg) {
    if (seg.kind === 'block') return;
    seg.el.textContent = '';
    for (const p of splitCalls(seg.text)) {
      if (!p.call) { seg.el.append(p.text); continue; }
      const a = Object.assign(document.createElement('span'), { className: 'kbd-call', textContent: p.text, title: `${p.call}: click to put in the Call box` });
      a.dataset.call = p.call;
      seg.el.append(a);
    }
  }
  pane.addEventListener('click', (e) => {
    const call = e.target.closest?.('.kbd-call')?.dataset.call;
    if (call && call !== (settings.callsign || '').toUpperCase()) setCall(call);
  });
  part('rx-clear').onclick = () => {
    if (view) { view.clear(); return; }
    segments.length = 0;
    pane.textContent = '';
  };

  // ---------------------------------------------------------------- the QSO
  let timeOn = null;   // when the station in the Call box was put there
  const callListeners = new Set();   // onCall(fn): the Call box changed (THOR shows their avatar)
  const callChanged = () => callListeners.forEach((fn) => fn(part('call').value.trim().toUpperCase()));
  function setCall(call) {
    if (call !== part('call').value) { part('call').value = call; timeOn = Date.now(); callChanged(); }
    showMacros();
  }
  part('call').addEventListener('input', () => {
    const v = part('call').value.toUpperCase().replace(/[^A-Z0-9/]/g, '');
    if (v !== part('call').value) part('call').value = v;
    timeOn = v ? timeOn ?? Date.now() : null;
    showMacros();
    callChanged();
  });
  // The frequency logged is the dial plus the audio frequency, as fldigi logs it (the radio on USB).
  part('log').onclick = () => {
    const q = { call: part('call').value.trim().toUpperCase(), name: part('name').value.trim(), rstSent: part('rst-sent').value.trim().toUpperCase(), rstRcvd: part('rst-rcvd').value.trim().toUpperCase() };
    const wrong = spec.qso.check ? spec.qso.check(q) : qsoProblem(q);
    if (wrong) { setTxStatus(wrong, 'bad'); return; }
    const e = spec.qso.entry({ ...q, timeOn, time: Date.now(), dialHz: currentFrequency() || 0 });
    log(e);
    const qsoMode = spec.qso.label?.() || name;
    setTxStatus(e.freqHz ? `Logged the ${qsoMode} QSO with ${e.callsign} on ${formatFrequency(e.freqHz)}.` : `Logged the ${qsoMode} QSO with ${e.callsign}.`, 'ok');
    part('call').value = part('name').value = '';
    part('rst-sent').value = part('rst-rcvd').value = '599';
    timeOn = null;
    showMacros();
    callChanged();
  };

  // ---------------------------------------------------------------- macros
  const me = () => (settings.callsign || 'MYCALL').toUpperCase();
  function showMacros() {
    const call = part('call').value;
    part('callde').textContent = spec.macros.callDe(call || 'CALL', me()).trim();
    part('callde').title = tips.callDe || (call ? `Type "${spec.macros.callDe(call, me()).trim()}" into the TX box`
    : `Type "${spec.macros.callDe('CALL', me()).trim()}" into the TX box (put their call in the Call box first)`);
  }
  function insert(text) {
    const r = insertAt(box.value, text, box.selectionStart ?? box.value.length, box.selectionEnd ?? box.value.length);
    box.value = r.value;
    box.setSelectionRange(r.caret, r.caret);
    box.focus();
    showTxNote();
  }
  part('callde').onclick = () => {
    const call = part('call').value;
    if (!call) { setTxStatus('Put their callsign in the Call box first (click it in the received text).'); return; }
    insert(spec.macros.callDe(call, me()));
  };
  part('cq').onclick = () => {
    if (!spec.cqSends) { insert(spec.macros.cq(me())); return; }
    // At the end of the box, on a line of its own, and sent (it goes in this over if one is on).
    const cq = spec.macros.cq(me());
    box.value = box.value && !box.value.endsWith('\n') ? `${box.value}\n${cq}` : box.value + cq;
    showTxNote();
    if (!feeder) send();
  };
  part('tune').onclick = () => sendTune();

  // ---------------------------------------------------------------- transmitting
  // Send starts a transmission with the first word in the box; while it plays, transmit.js asks for
  // more (TxFeeder, stream.js), and each word typed meanwhile is taken from the box and sent in
  // the same over. When the box runs empty the mode idles (PSK: phase reversals, RTTY: LTRS; CW:
  // key up); it ends idleHoldMs after the box ran empty, or as soon as it is empty after "End"
  // (Send pressed during the transmission). The text shows in the received pane as each character
  // starts to go out. Stop cuts it at once: what had not gone out goes back into the box.
  let feeder = null;   // TxFeeder while our transmission runs
  let t0 = null;       // performance.now() when its audio started
  let echoTimer = null;

  // The next piece of the box (a word), as it will go out; '' if the box is empty.
  function take() {
    for (;;) {
      const { piece, rest } = takePiece(box.value);
      if (!piece) return '';
      const caret = [box.selectionStart, box.selectionEnd];
      box.value = rest;
      box.setSelectionRange(Math.max(0, caret[0] - piece.length), Math.max(0, caret[1] - piece.length));
      showTxNote();
      const text = txSpec.prepare(piece);
      if (text) return text;
    }
  }

  // The mode's transmission, with the RSID first when TxID is on (fldigi sends it before anything).
  function encoder(tx) {
    const enc = idEncoder(tx);
    let first = true;
    return async (text, opts) => {
      const r = await enc(text, opts);
      if (!first || !r) return r;
      first = false;
      return withRsid(await rsidAhead(id, spec.tuning?.()), r);
    };
  }

  // ... with the shell's waterfall text first and CW ID last when the mode wants them (sendAudio
  // leaves them off a transmission with more).
  function idEncoder(tx) {
    if (!txSpec.withId) return tx.encode;
    let first = true;
    return async (text, opts) => {
      const r = await tx.encode(text, opts);
      if (first && r) {
        first = false;
        if (settings.wfId) {
          const wf = waterfallTextPcm();
          return { ...r, pcm: joinPcm([wf, r.pcm], ID_GAP), lead: (r.lead || 0) + wf.length + Math.round(ID_GAP * SAMPLE_RATE) };
        }
      }
      if (opts.finish && settings.cwId) {
        const id = morsePcm(`DE ${settings.callsign}`, { wpm: settings.cwWpm });
        return { starts: null, ...r, pcm: joinPcm([r?.pcm, id], ID_GAP) };
      }
      return r;
    };
  }

  function showEcho() {
    if (!feeder || t0 == null) return;
    addText('tx', feeder.due(((performance.now() - t0) / 1000) * SAMPLE_RATE));
  }

  async function send() {
    if (feeder) {   // during our transmission: end it once the box is empty
      feeder.end();
      setTxStatus('Ending after what is in the box.');
      showTxState();
      return;
    }
    if (transmitting()) return;
    if (!ready) { setTxStatus(`The ${name} modem is still loading.`); return; }
    if (!box.value.trim()) { setTxStatus('Type something in the TX box to send.'); box.focus(); return; }
    if (!settings.callsign) { setTxStatus('Set your callsign in Station setup before transmitting.', 'bad'); openSetup('callsign'); return; }
    let tx, first;
    const run = new TxFeeder({ take, encode: null, idleHoldMs: txSpec.idleHoldMs });
    feeder = run;
    t0 = null;
    try {
      tx = await txSpec.open();
      run.encode = encoder(tx);
      first = await run.first();
    } catch (err) {
      setTxStatus(`Could not make the signal: ${err.message}`, 'bad');
    }
    if (!first) {
      if (run.unsent()) box.value = run.unsent() + box.value;
      feeder = null;
      tx?.close?.();
      showTxState();
      return;
    }
    setTxStatus('');
    showTxState();
    const item = txSpec.item();
    const ok = await sendAudio({ ...item, pcm: first, seconds: first.length / SAMPLE_RATE, kind: id, more: () => run.more(), noId: true, noLog: true });
    clearInterval(echoTimer);
    echoTimer = null;
    // All of it went out, or only what had started when it stopped; the rest goes back in the box.
    addText('tx', run.due(ok ? Infinity : t0 == null ? -1 : ((performance.now() - t0) / 1000) * SAMPLE_RATE));
    const last = segments.at(-1);
    if (last?.kind === 'tx' && !last.text.endsWith('\n')) addText('tx', '\n');   // the next over starts a new line
    const unsent = run.unsent();
    if (unsent) {
      box.value = unsent + box.value;
      setTxStatus('Stopped. What had not gone out is back in the TX box.');
    }
    const text = run.shown.trim();
    if (text) {
      log({ dir: 'tx', kind: id, name: text.length > 60 ? text.slice(0, 57) + '…' : text, text, mode: item.mode || name,
        seconds: t0 == null ? null : Math.round(run.samples / SAMPLE_RATE * 10) / 10, freqHz: currentFrequency() || null });
    }
    feeder = null;
    t0 = null;
    tx.close?.();
    showTxNote();
    showTxState();
  }

  function stop() {
    if (transmitting()) stopTransmitting();
  }

  part('send').onclick = send;
  part('stop').onclick = stop;
  part('tx-clear').onclick = () => { box.value = ''; showTxNote(); box.focus(); };
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); }
    if (e.key === 'Escape' && transmitting()) { e.preventDefault(); stop(); }
  });
  box.addEventListener('input', showTxNote);
  function showTxNote() { setText(part('tx-note'), txSpec.note(box.value)); }

  function showTxState() {
    const on = transmitting();
    const ours = !!feeder;
    part('send').disabled = !ours && on;
    part('send').textContent = ours ? 'End' : 'Send';
    part('send').classList.toggle('secondary', ours && feeder.ending);
    part('send').title = ours
      ? (feeder.ending ? 'Ending: what is still in the box goes out first' : 'End this over: send what is still in the box, then go back to receive (Ctrl+Enter)')
      : tips.send || `Send the TX box's text (Ctrl+Enter). Keep typing while it goes out: it goes in the same over.`;
    part('stop').disabled = !on;
    part('cq').disabled = !ours && on;
  }
  onTxChange(() => showTxState());

  // ---------------------------------------------------------------- listening and recordings
  let idleTimer = null;
  const showIdle = () => { part('idle').hidden = isListening(); };
  part('listen').onclick = () => { if (!isListening()) $('listen').click(); };   // the shell's button
  part('file').onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      setStatus(`Decoding ${file.name}…`);
      const samples = await decodeAudioFile(file);
      decodingFile = true;
      for (let i = 0; i < samples.length; i += 4800) worker.post({ type: 'rx', samples: samples.slice(i, i + 4800) });
      await worker.request({ type: 'ping' });   // after the last block
      setStatus(`${file.name}: decoded ${(samples.length / SAMPLE_RATE).toFixed(1)} s.`, 'ok');
    } catch (err) {
      setStatus(`${file.name}: ${err.message}`, 'bad');
    }
    decodingFile = false;
    spotter?.reset();
    e.target.value = '';
  };

  onSettingsChange((c) => { if ('callsign' in c) showMacros(); });

  // ---------------------------------------------------------------- the guided tour
  // The steps for this mode's panel (tour.js shows them after the general ones).
  function tourSteps() {
    const t = spec.tour || {};
    return [
      { sel: `#${id}-rx`, title: t.rx?.title || 'Received text', text: t.rx?.text || `What fldigi's ${name} decoder reads at the frequency marked on the waterfall, and what you send, in red as it goes out. Click a callsign to put it in the Call box.` },
      ...(t.controls ? [{ sel: `#${id}-panel .kbd-controls`, ...t.controls }] : []),
      { sel: `#${id}-tx`, title: 'Send', text: `Type, then Send (or Ctrl+Enter). Keep typing while it goes out: each word goes in the same over as you type it${t.idle ? `, ${t.idle}` : ''}. It ends ${txSpec.idleHoldMs / 1000} s after the box runs empty, or as soon as it is empty if you press End (Send, while sending). Stop ends at once and puts what hadn't gone out back in the box. CQ and the "call de me" button put the usual text in the box; Tune sends a steady tone to set the TX level.` },
      { sel: `#${id}-panel .kbd-qso`, title: 'Log the QSO', text: `Their call (click it in the received text), name, and the reports both ways (599 unless you change them), then Log QSO: it goes in the station log as ${t.logMode || name}, with the frequency (the dial plus the audio frequency) when the dial is known.${spec.decodeFile === false ? '' : ' Decode a recording runs a WAV file through the same receiver.'}` },
      { sel: '#log-panel', title: 'Station log', text: `${name} QSOs and what you sent, ready to export as ADIF.` },
    ];
  }

  // ---------------------------------------------------------------- the mode
  const mode = {
    id, name, title: spec.title,
    logLabels: { tx: { [id]: name }, qso: { [id]: `${name} QSO with` } },
    txStatusId,   // no Transmit panel: the transmitter's status shows under the TX box
    init() {
      worker.request({ type: 'ping' }).then(() => {
        ready = true;
        showHeaderState({ mode: id, ready: true, text: `${name} ready` });
      }, () => {});
      if (!ready) showHeaderState({ mode: id, ready: false, text: `Loading ${name} modem…` });
      showMacros();
      showTxNote();
      showTxState();
      spec.init?.();
    },
    activate() {
      active = true;
      document.body.classList.add('keyboard-mode');
      showIdle();
      idleTimer = setInterval(showIdle, 500);
      spec.activate?.();
    },
    deactivate() {
      active = false;
      document.body.classList.remove('keyboard-mode');
      clearInterval(idleTimer);
      if (feeder) stop();
      spec.deactivate?.();
    },
    attachInput(port) { worker.post({ type: 'rxPort' }, [port]); },
    signalPresent: () => !!spec.signalPresent?.(),
    // The shell keys the radio; our audio starts after the PTT lead (the first piece, if ours).
    txActive(on) {
      worker.post({ type: 'txActive', on });
      if (on && feeder && t0 == null) {
        t0 = performance.now() + settings.pttLeadMs;
        clearInterval(echoTimer);
        echoTimer = setInterval(showEcho, 100);
      }
      spec.txActive?.(on);
    },
    ...(spec.waterfallClick ? { waterfallClick: spec.waterfallClick } : {}),
    ...Object.fromEntries(['signalName', 'waterfallHint', 'waterfallHelp', 'tuning', 'tuneTo'].filter((k) => spec[k]).map((k) => [k, spec[k]])),
    tourSteps: tourSteps(),
  };
  return Object.assign(mode, {
    worker, panel, part, addText, addBlock, setStatus, setTxStatus, showTxState, showMacros, showTxNote,
    callIn: () => part('call').value.trim().toUpperCase(),
    onCall: (fn) => callListeners.add(fn),
    setHeading: (text) => { part('title').textContent = text; },
    isActive: () => active,
  });
}
