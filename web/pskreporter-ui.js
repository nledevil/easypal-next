// PSK Reporter in the page: the "Report spots to PSK Reporter" setting (Station setup, off by
// default), the line saying what happened, and the hooks FT8/FT4 (reportFt8) and the keyboard
// modes (keyboardSpotter) call with what they hear. The protocol and the queue are pskreporter.js.
//
// A browser can't send UDP, which is how PSK Reporter takes reports, so here the spots are
// collected and the page says so; a desktop wrapper that offers
// globalThis.easypalDesktop.udpSend(host, port, bytes) -> Promise makes them go. Nothing goes
// through easypal.org.
import { settings, addDefaults, onSettingsChange } from './settings.js';
import { isListening } from './audio.js';
import { $, setStatus } from './ui.js';
import { plural } from './i18n.js';
import { PskReporter, PSKR_HOST, PSKR_PORT, CallSpotter, spotsFromFt8, reportProblem, mapUrl } from './pskreporter.js';

addDefaults({
  pskrEnabled: false,    // report the stations heard to pskreporter.info
  pskrKeyboard: false,   // ... including callsigns heard in the keyboard modes (after CQ, DE, QRZ)
  pskrAntenna: '',       // optional: sent as antennaInformation
});

const software = () => {
  const commit = document.getElementById('app-version')?.dataset.commit;
  return `EasyPal Next ${commit ? commit.slice(0, 7) : 'dev'}`;
};

// The transport: the desktop wrapper's UDP, or one set by a test; null in a plain browser.
let override = null;
export function setPskReporterTransport(fn) { override = fn; reporter.transport = currentTransport(); show(); }
function currentTransport() {
  if (override) return override;
  const udp = globalThis.easypalDesktop?.udpSend;
  return typeof udp === 'function' ? (bytes) => udp(PSKR_HOST, PSKR_PORT, bytes) : null;
}

export const reporter = new PskReporter({
  transport: currentTransport(),
  receiver: () => ({ call: settings.callsign, locator: settings.grid, software: software(), antenna: settings.pskrAntenna }),
  onChange: () => show(),
});

const ready = () => settings.pskrEnabled && !reportProblem({ call: settings.callsign, grid: settings.grid, canSend: true });

// FT8/FT4: one period's live decodes.
export function reportFt8(list, { mode, dialHz, timeMs }) {
  if (!ready()) return;
  for (const s of spotsFromFt8(list, { mode, dialHz, timeMs, me: settings.callsign })) reporter.add(s);
}

// A keyboard mode's received text, as it comes: where() -> { freqHz, mode } at that moment.
export function keyboardSpotter(where) {
  const spotter = new CallSpotter({ me: () => settings.callsign });
  return {
    feed(text) {
      const calls = spotter.feed(text);
      if (!calls.length || !settings.pskrKeyboard || !ready() || !isListening()) return;
      const { freqHz, mode } = where();
      if (!(freqHz > 0)) return;
      for (const call of calls) reporter.add({ call, locator: '', snr: undefined, freqHz, mode, timeMs: Date.now() });
    },
    reset() { spotter.reset(); },
  };
}

const hm = (ms) => new Date(ms).toISOString().slice(11, 16);
function show() {
  const el = document.getElementById('pskr-state');
  if (!el) return;
  const link = $('pskr-map');
  link.href = mapUrl(settings.callsign);
  link.hidden = !settings.callsign;
  $('pskr-keyboard').disabled = $('pskr-antenna').disabled = !settings.pskrEnabled;
  if (!settings.pskrEnabled) { setStatus('pskr-state', 'Off.'); return; }
  const s = reporter.state();
  const why = reportProblem({ call: settings.callsign, grid: settings.grid, canSend: s.canSend });
  // Whole sentences, each in the dictionaries (setStatus shows them as one line).
  const heard = s.pending && plural(s.pending, ' {1} station waiting.', ' {1} stations waiting.');
  if (why && s.canSend) { setStatus('pskr-state', `Not reporting: ${why}.`, 'bad'); return; }
  if (why) { setStatus('pskr-state', [`${why}: a web page can't send it, so spots are only collected here.`, heard], 'bad'); return; }
  if (s.failures) { setStatus('pskr-state', [`Not sent (${s.error}); trying again at ${hm(s.retryAt)} UTC.`, heard], 'bad'); return; }
  setStatus('pskr-state', [s.sent && plural(s.sent, 'Sent {1} spot, last at {2} UTC. ', 'Sent {1} spots, last at {2} UTC. ', [s.sent, hm(s.lastSentAt)]),
    `Next batch at ${hm(s.nextFlush)} UTC.`, heard], s.sent ? 'ok' : '');
}

onSettingsChange((c) => {
  if ('pskrEnabled' in c && !settings.pskrEnabled) reporter.clear();
  if (['pskrEnabled', 'callsign', 'grid'].some((k) => k in c)) show();
});
setInterval(() => { if (settings.pskrEnabled) reporter.tick(); }, 1000);
setTimeout(show);   // after the page's settings are bound
