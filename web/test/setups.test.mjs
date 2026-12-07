// The TX settings line and saved setups:  node web/test/setups.test.mjs
import {
  SETUP_KEYS, SLOTS, NAME_MAX, txSummary, txDescription, takeSetup, setupChanges, cleanName, slotLabel, isCurrent, withSlot,
} from '../modes/easypal/setups.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

// The EasyPal mode's defaults (modes/easypal/defaults.js).
const base = {
  picFormat: 'jp2', picMaxSide: 640, picTargetKb: 15, mode: 1, qam: 1, bandwidth: 1, interleave: 1, reedSolomon: 0,
  overlayOn: false, txHybrid: false, callsign: 'N0CALL',
};

console.log('Settings line');
{
  const line = txSummary(base);
  check(line === 'JPEG 2000 · 640 px · 15 KB · B · 16-QAM · 2.5 kHz · Short · no RS', `defaults: "${line}"`);
  check(txSummary({ ...base, picFormat: 'jpeg', picMaxSide: 0, mode: 2, qam: 0, bandwidth: 0, interleave: 0, reedSolomon: 3 })
    === 'JPEG · full size · 15 KB · E · 4-QAM · 2.3 kHz · Long · RS3', 'JPEG, full size, mode E, RS3');
  check(txSummary({ ...base, mode: 0, qam: 2 }).includes('15 KB · A · 64-QAM'), 'mode A, 64-QAM');
  check(txSummary({ ...base, picFormat: 'raw', overlayOn: true }) === 'File unchanged · B · 16-QAM · 2.5 kHz · Short · no RS',
    'a file sent unchanged has no size or text');
  check(txSummary({ ...base, overlayOn: true }).includes('15 KB · with text ·'), 'text on the picture is shown');
  check(txSummary({ ...base, txHybrid: true }) === 'Hybrid (by FTP) · JPEG 2000 · 640 px · 15 KB', 'hybrid leaves out the radio settings');
  check(txSummary({ ...base, picMaxSide: '800' }).includes('800 px'), 'a size read as text still shows');
  const d = txDescription({ ...base, reedSolomon: 2 }).split('\n');
  check(d.length === 7 && d[0] === 'Format: JPEG 2000' && d.includes('Error correction: RS2') && d.includes('Mode B, 16-QAM, 2.5 kHz'),
    'the tooltip has a line per setting');
  check(txDescription({ ...base, picFormat: 'raw' }).split('\n').length === 4, 'no picture lines for a file sent unchanged');
}

console.log('Saved setups');
{
  check(SLOTS === 3, 'three slots, as EasyPal\'s Profile 1-3');
  check(SETUP_KEYS.length === 9 && !SETUP_KEYS.includes('txHybrid') && !SETUP_KEYS.includes('callsign'), 'eight settings and the text on/off, not hybrid or the callsign');
  const slot = takeSetup({ ...base, mode: 2, reedSolomon: 1 }, '  DX   path  ');
  check(slot.name === 'DX path', 'the name is tidied');
  check(Object.keys(slot.values).join() === SETUP_KEYS.join() && slot.values.mode === 2 && !('callsign' in slot.values), 'takes only the setup\'s settings');
  check(cleanName('x'.repeat(40)).length === NAME_MAX && cleanName(null) === '', 'names are short');
  check(slotLabel(slot, 0) === 'DX path' && slotLabel({ name: '', values: {} }, 1) === 'Setup 2' && slotLabel(null, 2) === 'Setup 3', 'labels');

  const changes = setupChanges({ name: '', values: { ...slot.values, callsign: 'EVIL', txHybrid: true } });
  check(!('callsign' in changes) && !('txHybrid' in changes) && changes.mode === 2, 'loading sets only the setup\'s settings');
  check(Object.keys(setupChanges({ values: { mode: 0 } })).join() === 'mode', 'an older slot with fewer settings loads what it has');
  check(Object.keys(setupChanges(null)).length === 0, 'an empty slot changes nothing');

  check(isCurrent(slot, { ...base, mode: 2, reedSolomon: 1 }) && !isCurrent(slot, base) && !isCurrent(null, base), 'in use when the settings match');

  const empty = [null, null, null];
  const next = withSlot(empty, 1, slot);
  check(next !== empty && empty[1] === null && next[1] === slot && next.length === 3, 'saving makes a new list');
  check(withSlot(undefined, 2, slot).length === 3 && withSlot([slot], 2, slot)[0] === slot, 'a missing or short list is filled out');
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
