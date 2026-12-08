// EasyPal's repeater mode: the repeater itself, with no browser APIs, so web/test/repeater.test.mjs
// runs it in Node against a simulated station. repeater.js gives it the page's modem, transmitter,
// store and log; the file formats are in repeater-format.js.
//
// It answers requests heard over the air (interrogate, directory, get a file, remote control) one at
// a time, after a short random pause so two repeaters hearing the same request don't start
// together, and sends a beacon every 10-60 minutes when the channel is clear: its status as text, or
// (rptrBeaconPic) a small picture instead, a card drawn with its callsign or one the user chose (the
// text status if the picture can't be made or would take longer than the airtime limit). It does
// nothing while settings.rptrOn is off.
import {
  COMMANDS, CONTROLS, encodeStatus, encodeDirectory, offeredFiles, refusal, addressedTo, callListed, parseCallList,
  beaconDue, beaconMinutes, baseCall,
} from './repeater-format.js';

const MAX_QUEUE = 4;

export class RepeaterCore {
  // deps:
  //   settings     the live settings object (rptr*, callsign)
  //   now()        ms;  sleep(ms);  random() in [0, 1)
  //   files()      async -> received records ({ name, callsign, time, data, repeater })
  //   encode(bytes, name, { text })  async -> { pcm, seconds, transportId, opts }; text: a status or
  //                directory (no Reed-Solomon), else a file in the station's TX mode
  //   send(item)   async -> true if it went out in full (sendAudio, with its wait for a clear channel)
  //   transmitting()  -> true while sending;  busy() -> true while the channel is in use or we send
  //   modeName()   the TX mode, for the status;  save(changes);  log(entry)
//   beaconPicture({ kind, call, date, files, state })  optional: async -> { name, bytes } (a .jp2), or
//                null; kind 'card' or 'pictures' (rptrBeaconPic)
  constructor(deps) {
    this.d = deps;
    this.queue = [];
    this.running = null;         // the queue being sent
    this.paused = false;          // stopped by remote control: answers only a control station
    this.lastBeacon = deps.now();
    this.beaconNote = null;       // why the last beacon was text when a picture was wanted: { why, … }
  }

  get on() { return !!this.d.settings.rptrOn; }
  // Turned on (again): the first beacon goes one interval from now.
  restart() { this.paused = false; this.lastBeacon = this.d.now(); }

  async offered() {
    const s = this.d.settings;
    return offeredFiles(await this.d.files(), { maxAgeDays: s.rptrMaxAgeDays, maxMB: s.rptrMaxMB, maxFiles: s.rptrMaxFiles, now: this.d.now() });
  }

  // A request heard on the air (from parseRepeaterFile). -> 'queued', or why it was not answered.
  // Requests for us are logged, answered or not.
  async onRequest(req, { snr = null } = {}) {
    const s = this.d.settings;
    if (!this.on) return 'off';
    if (!s.callsign) return 'no callsign';
    if (!addressedTo(req.to, s.callsign)) return 'for another repeater';
    if (baseCall(req.from) === baseCall(s.callsign)) return 'our own';
    const what = req.cmd === 'get' ? `get ${req.file}` : req.cmd === 'ctl' ? `remote control: ${req.control}` : COMMANDS[req.cmd];
    let why = refusal(req.from, { banned: s.rptrBanned, allowed: s.rptrAllowed });
    if (!why && req.cmd === 'ctl') {
      if (!callListed(req.from, parseCallList(s.rptrControl))) why = 'not a control station';
      else if (!CONTROLS.includes(req.control)) why = 'unknown control';
    }
    if (!why && this.paused && req.cmd !== 'ctl') why = 'paused by remote control';
    if (!why && this.queue.some((q) => q.from === req.from && q.cmd === req.cmd && q.file === req.file)) why = 'already waiting';
    if (!why && this.queue.length >= MAX_QUEUE) why = 'too many requests waiting';
    this.d.log({ dir: 'rx', kind: 'rptrreq', callsign: req.from, name: what, snr, note: why ? `not answered: ${why}` : '' });
    if (why) return why;
    if (req.cmd === 'ctl') this.control(req.control);
    this.queue.push({ ...req, snr });
    this.pump();
    return 'queued';
  }

  control(c) {
    if (c === 'pause') this.paused = true;
    if (c === 'resume') this.paused = false;
    if (c === 'beacon-off') this.d.save({ rptrBeacon: false });
    if (c === 'beacon-on') { this.d.save({ rptrBeacon: true }); this.lastBeacon = this.d.now(); }
  }

  // Call every few seconds: queues the beacon when it is due and the channel is clear.
  tick() {
    const s = this.d.settings;
    if (!this.on || this.paused || !s.rptrBeacon || this.sending || this.queue.length) return false;
    const now = this.d.now();
    if (!beaconDue({ now, lastAt: this.lastBeacon, minutes: s.rptrBeaconMin, busy: this.d.busy() })) return false;
    this.lastBeacon = now;
    this.queue.push({ cmd: 'beacon' });
    this.pump();
    return true;
  }

  // Send what is queued, one at a time. -> a promise, resolved when the queue is empty.
  pump() {
    this.running ??= this.drain().finally(() => { this.running = null; });
    return this.running;
  }
  get sending() { return !!this.running; }

  async drain() {
    while (this.queue.length && this.on) {
      await this.d.sleep(1000 + this.d.random() * 3000);
      while (this.d.transmitting()) await this.d.sleep(1000);
      const job = this.queue.shift();
      if (!job || !this.on) break;
      try {
        const item = await this.reply(job);
        if (item) await this.d.send(item);
      } catch (err) {
        this.d.log({ dir: 'tx', kind: 'rptrerr', callsign: job.from || '', name: job.cmd, note: err.message });
      }
    }
  }

  // The transmission answering job. -> a sendAudio item, with the bytes and options for a FIX.
  async reply(job) {
    const s = this.d.settings, me = s.callsign;
    const to = job.cmd === 'beacon' ? '*' : job.from;
    const files = await this.offered();
    const status = async (info = '') => this.item(encodeStatus({
      from: me, to, state: this.paused ? 'paused' : 'on', files: files.length, beaconMin: s.rptrBeacon ? beaconMinutes(s.rptrBeaconMin) : 0,
      mode: this.d.modeName(), snr: job.snr ?? null, info, date: new Date(this.d.now()),
    }), job.cmd === 'beacon' ? 'rptrbeacon' : 'rptrstatus', to, true);
    if (job.cmd === 'beacon') this.beaconNote = null;
    if (job.cmd === 'beacon' && s.rptrBeaconPic && s.rptrBeaconPic !== 'text') {
      const pic = await this.pictureBeacon(files);
      if (pic) return pic;
    }
    if (job.cmd === 'dir') return this.item(encodeDirectory({ from: me, to, files, date: new Date(this.d.now()) }), 'rptrdir', to, true);
    if (job.cmd !== 'get') return status();
    const want = job.file.trim();
    const rec = files.find((f) => f.name === want) || files.find((f) => f.name.toLowerCase() === want.toLowerCase());
    if (!rec) return status(`Not in the directory: ${want}`);
    const bytes = rec.data instanceof Uint8Array ? rec.data : new Uint8Array(await new Blob([rec.data]).arrayBuffer());
    const item = await this.item({ name: rec.name, bytes }, 'rptrfile', to, false);
    const limit = Number(s.rptrMaxSeconds) || 600;
    if (item.seconds > limit) return status(`${rec.name} would take ${Math.round(item.seconds)} s, over this repeater's ${limit} s limit`);
    return item;
  }

  // The beacon as a picture, sent like the text status (no Reed-Solomon, so it stays short), or null
  // (and beaconNote says why: { why: 'failed', error } | { why: 'none' } | { why: 'long', seconds, limit })
  // to send the text status instead.
  async pictureBeacon(files) {
    const s = this.d.settings, limit = Number(s.rptrMaxSeconds) || 600;
    let pic = null;
    try {
      pic = this.d.beaconPicture && await this.d.beaconPicture({
        kind: s.rptrBeaconPic, call: s.callsign, date: new Date(this.d.now()), files: files.length, state: this.paused ? 'paused' : 'on',
      });
    } catch (err) {
      this.beaconNote = { why: 'failed', error: err.message };
      return null;
    }
    if (!pic) {
      this.beaconNote = { why: 'none' };
      return null;
    }
    const item = await this.item(pic, 'rptrbeacon', '*', true);
    if (item.seconds > limit) {
      this.beaconNote = { why: 'long', seconds: Math.round(item.seconds), limit };
      return null;
    }
    return { ...item, name: 'repeater picture beacon', logName: 'picture beacon' };
  }

  async item({ name, bytes }, kind, to, text) {
    const { pcm, seconds, transportId, opts } = await this.d.encode(bytes, name, { text });
    const label = { rptrstatus: `status for ${to}`, rptrbeacon: 'beacon', rptrdir: `directory for ${to}`, rptrfile: `${name} for ${to}` }[kind];
    return { pcm, seconds, name: `repeater ${label}`, logName: kind === 'rptrfile' ? name : label, kind, callsign: to === '*' ? '' : to,
      mode: this.d.modeName(opts), fileName: name, bytes, transportId, opts };
  }
}
