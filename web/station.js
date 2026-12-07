// Station setup: callsign, TX level, and the radio connection (PTT and CAT through Web Serial).
// The frequency the radio reports is shown in the header; modes read it with currentFrequency().
import { settings, save, refreshBound, onSettingsChange } from './settings.js';
import {
  serialSupported, choosePort, restorePort, reconfigure, setPtt, needsPort, portInfo,
  catEnabled, catProtocols, onFrequency, readFrequencyNow, canTune, initFrequency,
} from './ptt.js';
import { formatFrequency } from './cat.js';
import { bandOf } from './log-format.js';
import { setTxState } from './transmit.js';
import { $, setStatus, sleep, openSetup } from './ui.js';

function showCallsign() {
  $('station-call').textContent = settings.callsign || 'No callsign set';
  $('station-call').className = 'pill' + (settings.callsign ? ' ok' : ' bad');
}

function showTxLevel() { $('tx-level-db').textContent = `${settings.txLevelDb} dB`; }

function showPttControls() {
  const port = needsPort();
  const cat = catEnabled();
  $('ptt-port').disabled = !port || !serialSupported;
  $('serial-baud').disabled = !port;
  $('civ-row').hidden = settings.catRig !== 'civ';
  $('ptt-test').disabled = settings.pttMethod === 'none' || settings.pttMethod === 'vox';
  $('cat-test').disabled = !cat || !portInfo();
  if (port && !serialSupported) $('ptt-port-name').textContent = 'Needs Chrome or Edge (Web Serial)';
  else $('ptt-port-name').textContent = port ? (portInfo() || 'none chosen') : '';
}

// Radio types for the CAT menu, from cat.js.
for (const [key, p] of Object.entries(catProtocols)) {
  $('cat-rig').append(new Option(p.label, key));
}

const civHex = () => settings.civAddress.toString(16).toUpperCase().padStart(2, '0');
$('civ-address').value = civHex();
$('civ-address').onchange = () => {
  const v = parseInt($('civ-address').value, 16);
  if (v >= 1 && v <= 0xdf) save({ civAddress: v });
  $('civ-address').value = civHex();
};

// The dial in the header, with its band; from CAT, or picked by hand (FT8's band list) without it.
onFrequency((hz) => {
  const pill = $('radio-freq'), band = bandOf(hz);
  pill.hidden = !hz;
  pill.textContent = (band ? band + ' · ' : '') + formatFrequency(hz);
  pill.title = canTune() || catEnabled() ? 'Dial frequency, from the radio (CAT)' : 'Dial frequency, as picked in the page: the radio is not read (no CAT), so set it to this by hand';
  pill.classList.toggle('by-hand', !!hz && !catEnabled());
});

$('ptt-port').onclick = async () => {
  try {
    await choosePort();
    setStatus('ptt-status', 'Port open, PTT off.', 'ok');
  } catch (err) {
    if (err.name !== 'NotFoundError') setStatus('ptt-status', err.message, 'bad');   // NotFoundError: dialog cancelled
  }
  showPttControls();
};

$('ptt-test').onclick = async () => {
  $('ptt-test').disabled = true;
  try {
    await setPtt(true);
    setTxState(true);
    setStatus('ptt-status', 'PTT on (no audio)…');
    await sleep(1000);
    setStatus('ptt-status', 'PTT test done.', 'ok');
  } catch (err) {
    setStatus('ptt-status', err.message, 'bad');
  } finally {
    await setPtt(false).catch(() => {});
    setTxState(false);
    showPttControls();
  }
};

$('cat-test').onclick = async () => {
  try {
    setStatus('ptt-status', `Radio is on ${formatFrequency(await readFrequencyNow())}.`, 'ok');
  } catch (err) {
    setStatus('ptt-status', err.message, 'bad');
  }
};

// Settings that change how the port is opened or spoken to.
let reconfiguring = Promise.resolve();
function reopenPort() {
  reconfiguring = reconfiguring.then(() => reconfigure()).catch((err) => setStatus('ptt-status', err.message, 'bad')).then(showPttControls);
}

onSettingsChange((changes) => {
  if ('callsign' in changes) showCallsign();
  if ('txLevelDb' in changes) showTxLevel();
  if ('catRig' in changes && catProtocols[changes.catRig]) {
    save({ pttBaud: catProtocols[changes.catRig].baud });   // the usual default for that radio
    refreshBound('pttBaud');
    if (settings.pttMethod === 'none' || settings.pttMethod === 'vox') save({ pttMethod: 'cat' }), refreshBound('pttMethod');
  }
  if (['pttMethod', 'catRig', 'pttBaud', 'civAddress'].some((k) => k in changes)) {
    if (['catRig', 'pttBaud', 'civAddress', 'pttMethod'].some((k) => k in changes)) reopenPort();
    showPttControls();
  }
});

export function initStation() {
  $('setup-open').onclick = () => openSetup();
  $('station-call').onclick = () => openSetup(settings.callsign ? null : 'callsign');
  showCallsign();
  showTxLevel();
  showPttControls();
  initFrequency();
  if (needsPort()) restorePort().then((name) => { if (name) setStatus('ptt-status', `Port reopened (${name}), PTT off.`, 'ok'); showPttControls(); });
}
