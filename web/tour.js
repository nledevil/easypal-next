// The guided tour: a popover that walks through the screen of the active mode, one part at a time,
// with that part highlighted. Started from the Help menu, from a link (?tour), and offered once to
// a new visitor. Steps whose part is hidden (another mode's, or a closed panel's) are skipped.
import { settings, save, addDefaults } from './settings.js';
import { $ } from './ui.js';

addDefaults({ tourOffered: false });   // the first-visit offer was shown (taken or not)

const activeMode = () => document.body.dataset.activeMode || 'easypal';
const modeName = () => ({ easypal: 'EasyPal', ft8: 'FT8', ft4: 'FT4', wspr: 'WSPR', psk: 'PSK', rtty: 'RTTY', cw: 'CW' })[activeMode()] || '';

// sel: the part to highlight (none: a note in the middle of the screen). text may depend on the mode.
const START = [
  { title: 'Welcome to EasyPal Next', text: () => `This tour shows the parts of the ${modeName()} screen and what to do with them. Use Next and Back, or the arrow keys; Esc ends it. The User guide in the Help menu has the details.` },
  { sel: '#mode-tabs', title: 'Modes', text: 'EasyPal sends pictures, files, messages and forms over HamDRM, compatible with EasyPal and QSSTV. FT8 and FT4 are the weak-signal QSO modes, compatible with WSJT-X. WSPR is the weak-signal beacon mode, also compatible with WSJT-X. PSK, RTTY and CW are the keyboard modes, with fldigi\'s modems. One mode has the radio at a time; the tour covers the one shown.' },
  { sel: '#setup-open', title: 'Station setup: do this first', text: 'Your callsign (needed to transmit), grid square (FT8/FT4 send it), the sound card the radio is on, the TX level, and radio control: CAT to read and set the frequency, and how the transmitter is keyed (PTT). It is saved in this browser.' },
  { sel: '#station-call', title: 'Station state', text: 'Your callsign (click it to open Station setup), then the dial frequency when the radio reports it, RX or TX (red while transmitting), and whether the mode is ready.' },
  { sel: '#listen', title: 'Start listening', text: 'Opens the sound card input, the audio from your radio. The browser asks once for permission. Nothing is decoded until you do this.' },
  { sel: '.lamps', title: 'Receive lamps', text: 'EasyPal\'s lamps: IO (audio is coming in), Time and Frame (a HamDRM signal is found and locked), FAC and MSC (its description and its data decode). Each needs the one before, so the first grey one shows what is missing; amber means seen but failing. Hover over one for details.' },
  { sel: '.wf-wrap', title: 'Waterfall', text: () => (activeMode() === 'easypal'
    ? 'The radio\'s audio from 0 to 3 kHz, newest at the top. A HamDRM signal is a solid block about 2.3 kHz wide. Hover to see the frequency. Gain and Zero above it set how bright it is; Auto follows the band noise.'
    : activeMode() === 'wspr' ? 'The radio\'s audio from 0 to 3 kHz; the shaded strip is WSPR\'s 200 Hz window, and the red mark your TX frequency (click in the strip to move it). A WSPR signal is a thin line about 6 Hz wide that lasts nearly 2 minutes; a line with the UTC time marks each slot\'s start.'
    : activeMode() === 'cw'
      ? 'The radio\'s audio from 0 to 3 kHz, newest at the top. A CW signal is a thin dashed line. Click one to receive it: the red mark shows the frequency and the receive filter\'s width, and you transmit there too.'
      : `The radio's audio from 0 to 3 kHz. Each ${modeName()} signal is a short stripe. Your TX frequency is the red mark and the station you're working the green one. Click a clear spot to transmit there. A line with the UTC time marks each period's start; Gain and Zero above set the brightness.`) },
];

const EASYPAL = [
  { sel: '#tx-file', title: 'Send a picture or file', text: 'Pick a picture: it is scaled and compressed to the target size below, and the preview shows what goes out. Any other file is sent as it is. Once you have sent some, "Sent lately" below it has them, to send again in one click.' },
  { sel: '#transmit', title: 'Transmit', text: 'Keys the radio and sends, showing the time left. Download WAV saves the audio instead. Before the first transmission, press Tune and set the TX level (Station setup) so the radio shows little or no ALC.' },
  { sel: '#tx-settings', title: 'How it is sent', text: 'This line shows the settings; click it to change them. Mode B, 16-QAM, 2.5 kHz suits most HF paths. Mode A and 64-QAM are faster on a clean channel; mode E and 4-QAM get through bad ones. Error correction (RS1–RS4) adds airtime but rebuilds lost segments. Setups 1–3 keep three sets of these, to switch in one click.' },
  { sel: '#received-panel', title: 'Received', text: 'Pictures and files you receive, kept in this browser. A picture fills in while it arrives. "send again" under one puts it in the Transmit panel, to pass it on. If parts were lost, "Ask for missing parts (BSR)" under Receive asks the sender for just those.' },
  { sel: '#messages-panel', title: 'Messages', text: 'Short text messages, sent in the mode set under Transmit. EasyPal and QSSTV stations show them as text.' },
  { sel: '#forms-panel', title: 'Forms', text: 'EasyPal\'s forms (Default, ICS 213, MARS), for traffic nets and emergency work. Open the panel to fill one in.' },
  { sel: '#log-panel', title: 'Station log', text: 'Every transmission and reception, with ADIF export for your logbook.' },
];

const FT8 = [
  { sel: '#ft8-band', title: 'Band', text: 'Pick the band: with CAT the radio is tuned to the usual dial frequency. Without CAT, tune the radio there yourself (USB, or USB-D on many radios); the pick goes into the log.' },
  { sel: '#ft8-clock', title: 'The clock', text: () => `${modeName()} runs in ${activeMode() === 'ft4' ? '7.5' : '15'} second periods on UTC. The bar shows where we are in the period. Your computer's clock must be right to within about ${activeMode() === 'ft4' ? 'half' : 'a'} second.` },
  { sel: '.ft8-list-wrap', title: 'Band activity', text: 'Every station decoded, each period. CQs are green and calls to you red; a CQ from a station you have never worked is bold and tagged "new", one you have worked on this band is grey. Click a CQ to answer it: the QSO box fills in and TX turns on.' },
  { sel: '.ft8-qso', title: 'QSO box', text: 'The QSO so far at the top (what you sent, calls to you, and what the station you work sends), then the station you\'re working and the six standard messages, Tx1 to Tx6. The bold one goes next. With Auto sequence on, each reply from the other station picks the next message, and the QSO is logged when it ends.' },
  { sel: '#ft8-cq', title: 'Call CQ, Enable, Halt, Tune', text: 'Call CQ to start a QSO yourself. Enable TX sends the selected message in each of your periods; Halt TX stops at once. Tune sends a steady tone for setting the TX level.' },
  { sel: '#ft8-tx-first', title: 'Which period', text: 'Stations take turns: one transmits in the 1st period, the other in the 2nd. Answering a CQ picks the right one for you.' },
  { sel: '#ft8-fix-clock', title: 'Clock correction', text: 'If the decodes show DT well away from 0, your clock is off. Once a few stations are decoded, this button sets the correction from them.' },
  { sel: '#log-panel', title: 'Station log', text: () => `${modeName()} QSOs, with reports, grids and band, ready to export as ADIF.` },
];

const CW = [
  { sel: '#cw-rx', title: 'Receive text', text: 'What fldigi\'s decoder reads at the frequency marked on the waterfall, and what you send, in grey. Click a callsign to put it in the Call field.' },
  { sel: '.cw-controls', title: 'Speed, filter, squelch', text: 'WPM sent is your speed; WPM heard is the speed the decoder follows by itself. Bandwidth is the receive filter (Matched: twice the WPM). Squelch keeps noise from printing; the Signal bar shows the signal over the noise.' },
  { sel: '#cw-tx', title: 'Send', text: 'Type, then Send (or Ctrl+Enter). Keep typing while it sends: it goes on with what you type, and stops a few seconds after the box runs empty. CQ and Call DE me put the usual text in the box. Stop ends at once.' },
  { sel: '.cw-log', title: 'Log the QSO', text: 'Call, and the reports both ways (599 unless you change them), then Log QSO: it goes in the station log as mode CW, with the frequency.' },
  { sel: '#log-panel', title: 'Station log', text: 'CW QSOs and what you sent, ready to export as ADIF.' },
];

const WSPR = [
  { sel: '#wspr-band', title: 'Band', text: 'Pick the band: with CAT the radio is tuned to the WSPR dial (USB). Without CAT, tune the radio there yourself; the pick gives the decodes their frequency and goes into the log.' },
  { sel: '#wspr-plan', title: 'Slots', text: 'WSPR runs in 2-minute slots from each even UTC minute. This line says what this slot and the next are for: receiving or transmitting. Your clock must be right to within about a second.' },
  { sel: '.wspr-list-wrap', title: 'Decodes', text: 'Each slot is decoded as it ends: the stations heard, their signal-to-noise ratio, frequency, drift, grid and power, and how far away they are from your grid square.' },
  { sel: '.wspr-beacon', title: 'Your beacon', text: 'Your callsign, grid and power, sent in about the TX % of slots once you Enable TX (20% is usual; 0 only listens). Transmit next slot sends one now. Set the power to what your transmitter really puts out.' },
  { sel: '.wspr-net', title: 'WSPRnet and band hopping', text: 'Upload spots sends what you decode, with your callsign and grid, to wsprnet.org after each slot, as WSJT-X does. Band hopping changes band every slot by WSJT-X\'s worldwide schedule; tick your bands under More.' },
  { sel: '#log-panel', title: 'Station log', text: 'Your WSPR transmissions are logged. Decodes are not: WSPR has no QSOs.' },
];

const END = { title: 'That\'s the tour', text: 'The User guide (Help menu) explains each mode in more detail, with troubleshooting. Hover over any control to see what it does. The tour is in the Help menu whenever you want it again.' };

let steps = [], at = 0, box = null, target = null;

const visible = (el) => el && el.offsetParent !== null && el.getClientRects().length > 0;

function stepsForMode() {
  const mode = { easypal: EASYPAL, cw: CW, wspr: WSPR }[activeMode()] || FT8;
  return [...START, ...mode, END].filter((s) => !s.sel || visible(document.querySelector(s.sel)));
}

function build() {
  box = document.createElement('div');
  box.id = 'tour';
  box.className = 'tour';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-live', 'polite');
  box.innerHTML = `<h3 class="tour-title"></h3><p class="tour-text"></p>
    <div class="row"><span class="hint tour-count grow"></span>
    <button type="button" class="secondary tour-back">Back</button>
    <button type="button" class="tour-next">Next</button>
    <button type="button" class="secondary tour-close" title="End the tour (Esc)">✕</button></div>`;
  box.querySelector('.tour-back').onclick = () => show(at - 1);
  box.querySelector('.tour-next').onclick = () => (at === steps.length - 1 ? endTour() : show(at + 1));
  box.querySelector('.tour-close').onclick = endTour;
  document.body.append(box);
}

function place() {
  if (!box) return;
  const m = 12, w = box.offsetWidth, h = box.offsetHeight;
  if (!target) {
    box.style.left = `${Math.max(m, (window.innerWidth - w) / 2)}px`;
    box.style.top = `${Math.max(m, (window.innerHeight - h) / 3)}px`;
    return;
  }
  const r = target.getBoundingClientRect(), W = window.innerWidth, H = window.innerHeight;
  const clampTop = (t) => Math.min(H - h - m, Math.max(m, t));
  let top = r.bottom + m, left = Math.min(W - w - m, Math.max(m, r.left));
  if (top + h > H - m) top = r.top - h - m;                       // above, if no room below
  if (top < m) {                                                   // a tall part: beside it, else inside it
    top = clampTop(r.top + m);
    if (r.right + m + w <= W - m) left = r.right + m;
    else if (r.left - m - w >= m) left = r.left - m - w;
  }
  box.style.left = `${left}px`;
  box.style.top = `${top}px`;
}

function show(i) {
  if (i < 0 || i >= steps.length) return;
  at = i;
  const s = steps[i];
  target?.classList.remove('tour-target');
  target = s.sel ? document.querySelector(s.sel) : null;
  document.body.classList.toggle('touring-center', !target);
  if (target) {
    target.classList.add('tour-target');
    target.scrollIntoView({ block: 'center', behavior: 'instant' });
  }
  box.querySelector('.tour-title').textContent = s.title;
  box.querySelector('.tour-text').textContent = typeof s.text === 'function' ? s.text() : s.text;
  box.querySelector('.tour-count').textContent = `${i + 1} of ${steps.length}`;
  box.querySelector('.tour-back').disabled = i === 0;
  box.querySelector('.tour-next').textContent = i === steps.length - 1 ? 'Done' : 'Next';
  place();
  box.querySelector('.tour-next').focus({ preventScroll: true });
}

function onKey(e) {
  if (e.key === 'Escape') endTour();
  else if (e.key === 'ArrowRight') show(at + 1);
  else if (e.key === 'ArrowLeft') show(at - 1);
}

export function startTour() {
  if ($('setup').open) $('setup').close();
  endTour();
  steps = stepsForMode();
  build();
  document.body.classList.add('touring');
  window.addEventListener('keydown', onKey);
  window.addEventListener('resize', place);
  window.addEventListener('scroll', place, { passive: true });
  show(0);
}

export function endTour() {
  if (!box) return;
  target?.classList.remove('tour-target');
  target = null;
  box.remove();
  box = null;
  document.body.classList.remove('touring', 'touring-center');
  window.removeEventListener('keydown', onKey);
  window.removeEventListener('resize', place);
  window.removeEventListener('scroll', place);
}

// The Help menu, a ?tour link, and the offer to a new visitor (no callsign yet, never offered).
export function initTour() {
  $('tour-start').onclick = () => { $('help-menu').open = false; startTour(); };
  document.addEventListener('click', (e) => { if (!$('help-menu').contains(e.target)) $('help-menu').open = false; });
  const q = new window.URLSearchParams(window.location.search);
  if (q.has('tour')) {   // ?tour, or ?tour=ft8: that mode's tour (the guide links these)
    document.querySelector(`#mode-tabs [data-id="${window.CSS.escape(q.get('tour'))}"]`)?.click();
    save({ tourOffered: true });
    startTour();
    return;
  }
  if (!settings.tourOffered && !settings.callsign) {
    save({ tourOffered: true });
    startTour();
  }
}
