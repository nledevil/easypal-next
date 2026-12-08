// The Transmit panel's settings line and saved setups (setups.js has the logic). The eight
// drop-downs fold under the line, so Transmit and the picture stay on screen; the line says
// what they are set to, and clicking it opens them.
import { settings, save, onSettingsChange, refreshBound } from '../../settings.js';
import { $, setText } from '../../ui.js';
import { t, asShown, onLanguageChange } from '../../i18n.js';
import { SETUP_KEYS, SLOTS, txSummaryParts, txDescription, takeSetup, setupChanges, slotLabel, isCurrent, withSlot } from './setups.js';

const SHOWN = [...SETUP_KEYS, 'txHybrid', 'txSetups'];   // the settings the line and buttons show

function show() {
  const line = $('tx-mode-line');
  // The line: its parts with " · " between, one text node each (the words in it are translated on
  // the page). The tooltips are one string each, made in the language shown (t), and made again
  // when the language changes.
  setText(line, txSummaryParts(settings).flatMap((p, i) => (i ? [' · ', p] : [p])));
  const click = t('Click to change these, or to save or load a setup.'), loadThese = t('Load these settings:');
  line.parentElement.title = asShown(`${txDescription(settings, t)}\n\n${click}`);
  const slots = settings.txSetups || [];
  for (let i = 0; i < SLOTS; i++) {
    const slot = slots[i];
    const btn = document.querySelector(`#tx-setups [data-load="${i}"]`);
    btn.textContent = slotLabel(slot, i);
    btn.disabled = !slot;
    btn.setAttribute('aria-pressed', String(isCurrent(slot, settings)));
    btn.title = slot ? asShown(`${loadThese}\n${txDescription({ ...settings, ...setupChanges(slot) }, t)}`) : '';
    $('setup-save').options[i + 1].textContent = slot ? `${slotLabel(slot, i)} (replace)` : `Setup ${i + 1} (empty)`;
  }
}

function load(i) {
  const changes = setupChanges(settings.txSetups?.[i]);
  save(changes);   // listeners re-prepare the transmission (SIGNAL_SETTINGS in index.js)
  for (const k of Object.keys(changes)) refreshBound(k);
}

// The name is asked for here, so naming costs nothing when it isn't wanted: Enter keeps
// "Setup n". Cancel saves nothing.
function saveTo(i) {
  const old = settings.txSetups?.[i];
  const unnamed = t('Setup {1}', [i + 1]);   // the default name, in the language shown
  const ask = old ? t('Save the current settings as setup {1}, replacing {2}.', [i + 1, old.name || unnamed])
    : t('Save the current settings as setup {1}.', [i + 1]);
  const label = t('A short name for it (optional):');
  const name = window.prompt(`${ask}\n${label}`, old?.name || unnamed);
  if (name === null) return;
  const slot = takeSetup(settings, name === unnamed || name === `Setup ${i + 1}` ? '' : name);
  save({ txSetups: withSlot(settings.txSetups, i, slot) });
}

export function initSetups() {
  const box = $('tx-settings');
  box.open = !!settings.txSettingsOpen;
  box.addEventListener('toggle', () => { if (box.open !== settings.txSettingsOpen) save({ txSettingsOpen: box.open }); });
  for (const btn of document.querySelectorAll('#tx-setups [data-load]')) btn.onclick = () => load(Number(btn.dataset.load));
  $('setup-save').onchange = (e) => {
    const i = e.target.value;
    e.target.value = '';
    if (i !== '') saveTo(Number(i));
  };
  onSettingsChange((changes) => { if (SHOWN.some((k) => k in changes)) show(); });
  onLanguageChange(show);
  show();
}
