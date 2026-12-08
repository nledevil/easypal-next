// Tune, CW ID, channel monitor and log export:  node web/test/ops.test.mjs
import {
  SAMPLE_RATE, DRM_RMS, tonePcm, morseElements, morsePcm, joinPcm, MORSE,
  ChannelMonitor, bandPowerDb, toAdif, toCsv, loggable, bandOf,
  chatFileName, isMessageFile, encodeMessage, decodeMessage, waterfallPcm,
  hybridSender, announcedServer, fixMode,
  wfHz, wfBox, wfLevels, wfIndex, spectrumFloorDb,
} from '../ops.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const rms = (pcm) => Math.sqrt(pcm.reduce((s, v) => s + (v / 32768) ** 2, 0) / pcm.length);
const near = (a, b, tol) => Math.abs(a - b) <= tol;

console.log('Tune');
{
  const pcm = tonePcm({ seconds: 2 });
  check(pcm.length === 2 * SAMPLE_RATE, '2 s at 48 kHz');
  check(near(rms(pcm.subarray(4800, 91200)), DRM_RMS, 0.002), `RMS ${rms(pcm.subarray(4800, 91200)).toFixed(4)} matches HamDRM's average level ${DRM_RMS}`);
  check(Math.abs(pcm[0]) < 50 && Math.abs(pcm[pcm.length - 1]) < 50, 'starts and ends at silence (no click)');
  // frequency: count zero crossings over the steady part
  let z = 0;
  for (let i = 4801; i < 52800; i++) if ((pcm[i - 1] < 0) !== (pcm[i] < 0)) z++;
  check(near(z / 2, 1500, 2), `1500 Hz (${z / 2} cycles in 1 s)`);
}

console.log('Morse');
{
  // PARIS is the standard word: 50 units including the 7-unit word gap that follows it.
  const units = morseElements('PARIS').reduce((s, e) => s + e.units, 0);
  check(units === 43, `PARIS is 43 units before the word gap (${units})`);
  const two = morseElements('PARIS PARIS').reduce((s, e) => s + e.units, 0);
  check(two === 43 + 50, 'word gap is 7 units');

  // Decode the keying back to text.
  const decode = (els) => {
    const rev = Object.fromEntries(Object.entries(MORSE).map(([k, v]) => [v, k]));
    let out = '', cur = '';
    for (const e of els) {
      if (e.on) cur += e.units === 1 ? '.' : '-';
      else if (e.units >= 3) { out += rev[cur] ?? '#'; cur = ''; if (e.units >= 7) out += ' '; }
    }
    return out + (rev[cur] ?? '');
  };
  check(decode(morseElements('de n0call/p')) === 'DE N0CALL/P', `"de n0call/p" keys as ${decode(morseElements('de n0call/p'))}`);
  check(decode(morseElements('DE K1ÄBC')) === 'DE K1BC', 'characters without a code are skipped');
  check(morseElements('').length === 0 && morsePcm('').length === 0, 'empty text, no audio');

  // Audio: length from PARIS timing; keyed segments at the right times; clean edges.
  const wpm = 20, unit = Math.round((1.2 / wpm) * SAMPLE_RATE);
  const pcm = morsePcm('PARIS', { wpm });
  check(pcm.length === 43 * unit, `PARIS at 20 WPM is ${(pcm.length / SAMPLE_RATE).toFixed(2)} s (43 × 60 ms)`);
  const pcm2 = morsePcm('E', { wpm });
  check(pcm2.length === unit && Math.abs(pcm2[0]) < 50 && Math.abs(pcm2[unit - 1]) < 300, 'a dot is one unit with ramped edges');
  const p = morsePcm('T', { wpm: 25 });
  check(p.length === Math.round((3 * 1.2 / 25) * SAMPLE_RATE), 'dash is 3 units at 25 WPM');
  const amp = Math.max(...morsePcm('T', { wpm }).map(Math.abs)) / 32768;
  check(near(amp, DRM_RMS * Math.SQRT2, 0.003), 'key-down level has the same average power as HamDRM');
}

console.log('Joining');
{
  const a = new Int16Array(100).fill(1), b = new Int16Array(50).fill(2);
  const j = joinPcm([a, null, b], 0.001);
  check(j.length === 198 && j[99] === 1 && j[100] === 0 && j[147] === 0 && j[148] === 2, 'pieces with 48 samples of silence between');
  check(joinPcm([a]).length === 100, 'one piece, no gap');
}

console.log('Channel monitor (wait TX while QRM)');
{
  const mon = new ChannelMonitor();
  let t = 0;
  const run = (ms, db, sync = false) => { for (const end = t + ms; t < end; t += 100) mon.update(t, db + (Math.random() - 0.5), sync); };
  run(500, -80);
  check(!mon.busy(t), 'too little history to judge: clear');
  run(5000, -80);
  check(!mon.busy(t), 'band noise only: clear');
  run(1000, -62);
  check(mon.busy(t) && /dB over the noise/.test(mon.reason), `a signal 18 dB up: busy (${mon.reason})`);
  run(1500, -80);
  check(mon.busy(t), 'short pause: still busy (3 s hold)');
  run(2000, -80);
  check(!mon.busy(t), 'quiet for over 3 s: clear');
  run(500, -80, true);
  check(mon.busy(t) && mon.reason === 'a HamDRM signal', 'modem sync: busy whatever the level');
  run(4000, -80);
  check(!mon.busy(t), 'sync lost 4 s ago: clear');
  run(1000, -75);
  check(!mon.busy(t), '5 dB rise (under the 10 dB margin): clear');
  // The noise floor follows a band that gets noisier.
  const m2 = new ChannelMonitor();
  t = 0;
  for (; t < 60000; t += 100) m2.update(t, -90, false);
  for (const end = t + 60000; t < end; t += 100) m2.update(t, -70, false);
  check(m2.busy(t), 'a steady signal for a minute is still a signal, not the noise floor');
  for (const end = t + 120000; t < end; t += 100) m2.update(t, -70, false);
  check(!m2.busy(t) && near(m2.floor(), -70, 0.5), 'the floor follows a band that stays noisier for 2 minutes');
  m2.reset();
  check(m2.floor() == null && !m2.busy(t), 'reset forgets the history');
}

console.log('Band power');
{
  const hzPerBin = SAMPLE_RATE / 8192;
  const spec = new Float32Array(4096).fill(-100);
  check(near(bandPowerDb(spec, hzPerBin), -100, 0.01), 'flat -100 dB');
  for (let i = Math.round(1000 / hzPerBin); i < Math.round(1100 / hzPerBin); i++) spec[i] = -40;
  const p = bandPowerDb(spec, hzPerBin);
  check(p > -60 && p < -50, `a 100 Hz wide signal at -40 dB inside 300-2700 Hz raises it to ${p.toFixed(1)} dB`);
  const spec2 = new Float32Array(4096).fill(-100);
  for (let i = Math.round(3500 / hzPerBin); i < Math.round(4000 / hzPerBin); i++) spec2[i] = -20;
  check(near(bandPowerDb(spec2, hzPerBin), -100, 0.01), 'a signal outside the passband is ignored');
  check(bandPowerDb(new Float32Array(4096).fill(-Infinity), hzPerBin) === -Infinity, 'digital silence');
}

console.log('Log export');
{
  const t0 = Date.UTC(2026, 11, 3, 21, 34, 39);
  const entries = [
    { time: t0, dir: 'rx', kind: 'picture', callsign: 'K1ABC', name: '261203213439-photo.jp2', snr: 12.6, freqHz: 14233000, mode: 'B/16-QAM' },
    { time: t0 + 60000, dir: 'tx', kind: 'picture', callsign: '', name: 'mine.jp2', seconds: 64.2 },
    { time: t0 + 120000, dir: 'rx', kind: 'receipt', callsign: 'w2xyz', name: 'de_N0CALL-3-mine.jp2', snr: 7 },
    { time: t0 + 180000, dir: 'tx', kind: 'id', callsign: '' },
    { time: t0 + 240000, dir: 'rx', kind: 'picture', callsign: 'N0CALL', name: 'selftest.jp2' },
    { time: t0 + 300000, dir: 'rx', kind: 'bsr', callsign: 'VK4XY', name: 'mine.jp2', freqHz: 7173000 },
  ];
  check(loggable(entries[0], 'N0CALL') && !loggable(entries[1], 'N0CALL') && !loggable(entries[4], 'N0CALL'),
    'our own transmissions and our own callsign are not log records');
  check(!loggable({ ...entries[0], source: 'recording' }, 'N0CALL'), 'a file decoded from a recording is not a log record');
  const adif = toAdif(entries, { myCall: 'N0CALL' });
  const recs = adif.split('<EOH>')[1].trim().split('<EOR>').filter((s) => s.trim());
  check(recs.length === 3, `3 records (${recs.length})`);
  check(recs[0].includes('<CALL:5>K1ABC') && recs[0].includes('<QSO_DATE:8>20261203') && recs[0].includes('<TIME_ON:6>213439') &&
    recs[0].includes('<FREQ:9>14.233000') && recs[0].includes('<BAND:3>20m') && recs[0].includes('<RST_RCVD:2>13') &&
    recs[0].includes('<MODE:4>SSTV') && recs[0].includes('<STATION_CALLSIGN:6>N0CALL'), 'fields of a received picture');
  check(recs[1].includes('<CALL:5>W2XYZ') && recs[1].includes('received our picture'), 'a hybrid receipt, callsign uppercased');
  check(recs[2].includes('<BAND:3>40m') && !recs[2].includes('RST_RCVD'), 'a BSR, no SNR');
  // Every length prefix matches its value in bytes.
  const bad = [...adif.matchAll(/<(\w+):(\d+)>/g)].filter((m) => {
    const v = adif.slice(m.index + m[0].length, m.index + m[0].length + Number(m[2]));
    return adif[m.index + m[0].length + Number(m[2])] !== ' ';
  });
  check(bad.length === 0, 'every field length is right');
  const csv = toCsv([{ time: t0, dir: 'rx', kind: 'picture', callsign: 'K1ABC', name: 'a, "b".jp2', snr: 5 }]);
  check(csv.split('\n')[1] === '2026-12-03T21:34:39.000Z,rx,picture,K1ABC,"a, ""b"".jp2",5,,,,,', 'CSV quoting');
  check(bandOf(3.6e6) === '80m' && bandOf(28.68e6) === '10m' && bandOf(9e6) === '', 'band lookup');
}

console.log('Text messages');
{
  const d = new Date(Date.UTC(2026, 11, 3, 21, 4, 7));
  check(chatFileName(d) === 'Thu-03-Dec-2026-21-04-07-chat.chat', `name ${chatFileName(d)}`);
  check(isMessageFile(chatFileName(d)) && isMessageFile('notes.TXT') && !isMessageFile('photo.jp2') && !isMessageFile(''), 'message files: .chat and .txt');
  const bytes = encodeMessage('N0CALL', 'Hello\nUR pic 5/9\n\n');
  check(new TextDecoder().decode(bytes) === 'de N0CALL\r\nHello\r\nUR pic 5/9\r\n', 'body: de line, CRLF, trailing blank lines dropped');
  check(decodeMessage(bytes, 'N0CALL') === 'Hello\nUR pic 5/9', 'decodes back, de line dropped');
  check(decodeMessage(bytes, 'K1ABC') === 'de N0CALL\nHello\nUR pic 5/9', 'a de line for another call is kept');
  check(decodeMessage(bytes) === 'Hello\nUR pic 5/9', 'no callsign known: de line dropped');
  check(decodeMessage(encodeMessage('N0CALL', 'Grüße 73')) === 'Grüße 73', 'UTF-8 round trip');
  const cp1252 = new Uint8Array([0x47, 0x72, 0xfc, 0xdf, 0x65, 0x20, 0x80, 0x0d, 0x0a, 0, 0]);   // "Grüße €" in Windows-1252, NUL padded
  check(decodeMessage(cp1252) === 'Grüße €', `Windows-1252 from EasyPal (${decodeMessage(cp1252)})`);
  check(decodeMessage(new TextEncoder().encode('de N0CALL')) === '', 'only a de line: empty');
  const adif = toAdif([{ time: d.getTime(), dir: 'rx', kind: 'message', callsign: 'K1ABC', name: 'x-chat.chat', text: 'hi' }], { myCall: 'N0CALL' });
  check(adif.includes('<COMMENT:19>HamDRM text message ') && adif.includes('<CALL:5>K1ABC'), 'a received message is a log record');
}

console.log('FT8 QSO in ADIF');
{
  const on = Date.UTC(2026, 11, 6, 18, 0, 15), off = Date.UTC(2026, 11, 6, 18, 1, 45);
  const e = { time: off, timeOn: on, dir: 'qso', kind: 'ft8', adifMode: 'FT8', callsign: 'k1abc', grid: 'FN42', rstSent: '-12', rstRcvd: '+03', freqHz: 14074000 };
  check(loggable(e), 'an FT8 QSO is loggable');
  const adif = toAdif([e], { myCall: 'N0XYZ', myGrid: 'EN61' });
  for (const f of ['<CALL:5>K1ABC', '<GRIDSQUARE:4>FN42', '<MODE:3>FT8', '<RST_SENT:3>-12', '<RST_RCVD:3>+03', '<QSO_DATE:8>20261206',
    '<TIME_ON:6>180015', '<QSO_DATE_OFF:8>20261206', '<TIME_OFF:6>180145', '<BAND:3>20m', '<STATION_CALLSIGN:5>N0XYZ', '<MY_GRIDSQUARE:4>EN61']) {
    check(adif.includes(f), f);
  }
  const ft4 = toAdif([{ ...e, kind: 'ft4', adifMode: 'MFSK', adifSubmode: 'FT4', freqHz: 14080000 }], { myCall: 'N0XYZ' });
  check(ft4.includes('<MODE:4>MFSK <SUBMODE:3>FT4') && ft4.includes('<BAND:3>20m'), 'an FT4 QSO: MODE MFSK, SUBMODE FT4');
}

console.log('Waterfall scale');
{
  check(wfHz(512, 1024) === 1500 && wfHz(-5, 1024) === 0 && wfHz(2000, 1024) === 3000, 'x to Hz, 0 to 3 kHz');
  const b = wfBox(1500, 50);
  check(b.left === 50 && Math.abs(b.width - 50 / 30) < 1e-9, 'a 50 Hz mark at 1500 Hz');
  check(wfBox(2990, 50).width < 0.34 && wfBox(-10).left === 0, 'marks clipped to the waterfall');
}

console.log('Waterfall gain and zero');
{
  const fixed = wfLevels();
  check(wfIndex(-110, fixed) === 0 && wfIndex(-40, fixed) === 255 && wfIndex(-75, fixed) === 127, 'Gain 0, Zero 0: -110..-40 dBFS, as before');
  check(wfIndex(-Infinity, fixed) === 0 && wfIndex(NaN, fixed) === 0 && wfIndex(0, fixed) === 255, 'silence goes dark, overload white');
  check(wfIndex(-90, wfLevels({ zero: 10 })) === wfIndex(-80, fixed), 'Zero +10 shows a level as 10 dB stronger');
  const g10 = wfLevels({ gain: 10 });
  check(wfIndex(-110, g10) === 0 && wfIndex(-75, g10) === 255, 'Gain +10 halves the span: -110..-75');
  check(wfIndex(-40, wfLevels({ gain: -10 })) === 127, 'Gain -10 doubles it: -40 dBFS is mid-way');
  const auto = wfLevels({ floorDb: -80 });
  check(wfIndex(-95, auto) === 0 && wfIndex(-25, auto) === 255, 'auto: the noise floor is 15 dB above the bottom');
  check(wfIndex(-70, auto) === wfIndex(-100, wfLevels({ floorDb: -110 })), 'auto: the same picture at any receiver level');
  const ag = wfLevels({ floorDb: -80, gain: 10 });
  check(Math.abs(wfIndex(-80, ag) - wfIndex(-80, auto)) <= 1, `auto with Gain +10 keeps the floor at the same shade (${wfIndex(-80, ag)})`);
  check(wfIndex(-80, wfLevels({ floorDb: null })) === wfIndex(-80, fixed), 'no floor measured yet: the fixed range');
  // A noisy spectrum (-90 dBFS +-5) with 60 % of the band full of signals at -50.
  const hzPerBin = 48000 / 8192, spec = new Float32Array(4096).fill(-Infinity);
  let seed = 1;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 600; i++) spec[i] = -90 + (rnd() - 0.5) * 10;
  for (let i = 60; i < 460; i++) if (i % 5 < 3) spec[i] = -50;
  const floor = spectrumFloorDb(spec, hzPerBin);
  check(floor > -96 && floor < -88, `noise floor ${floor.toFixed(1)} dB between strong signals filling 60 % of the band`);
  check(spectrumFloorDb(new Float32Array(4096).fill(-Infinity), hzPerBin) === null, 'silence: no floor');
}

console.log('Waterfall text');
{
  // Goertzel power of one frequency over a stretch of samples.
  const power = (pcm, from, to, hz) => {
    const w = (2 * Math.PI * hz) / SAMPLE_RATE, c = 2 * Math.cos(w);
    let s1 = 0, s2 = 0;
    for (let i = from; i < to; i++) { const s0 = pcm[i] / 32768 + c * s1 - s2; s2 = s1; s1 = s0; }
    return (s1 * s1 + s2 * s2 - c * s1 * s2) / (to - from) ** 2;
  };
  // 3 columns (600, 1500, 2400 Hz) by 2 rows: top row lights the right column, bottom row the left.
  const bmp = { width: 3, height: 2, data: new Float32Array([0, 0, 1, 1, 0, 0]) };
  const rowSeconds = 0.1, n = rowSeconds * SAMPLE_RATE;
  const pcm = waterfallPcm(bmp, { rowSeconds });
  check(pcm.length === 2 * n, `2 rows of ${rowSeconds} s`);
  const first = [600, 1500, 2400].map((hz) => power(pcm, 1000, n - 1000, hz));
  const second = [600, 1500, 2400].map((hz) => power(pcm, n + 1000, 2 * n - 1000, hz));
  check(first[0] > 100 * first[2] && first[0] > 100 * first[1], 'bottom row goes out first (600 Hz)');
  check(second[2] > 100 * second[0] && second[2] > 100 * second[1], 'then the top row (2400 Hz)');
  check(near(rms(pcm), DRM_RMS, 0.005), `average level matches HamDRM (${rms(pcm).toFixed(3)})`);
  check(Math.abs(pcm[0]) < 200 && Math.abs(pcm[pcm.length - 1]) < 200, 'fades in and out');
  // A pixel that stays on across rows is one continuous tone: no dip at the row boundary.
  const steady = waterfallPcm({ width: 1, height: 3, data: new Float32Array([1, 1, 1]) }, { rowSeconds, loHz: 1000, hiHz: 1000 });
  let maxJump = 0;
  for (let i = n - 50; i < n + 50; i++) maxJump = Math.max(maxJump, Math.abs(steady[i + 1] - steady[i]));
  const env = (from) => { let m = 0; for (let i = from; i < from + 200; i++) m = Math.max(m, Math.abs(steady[i])); return m; };
  check(maxJump < 0.15 * 32767 * DRM_RMS * Math.SQRT2 + 200 && env(n - 100) > 0.9 * env(n / 2), 'a pixel on in two rows: no click or dip between them');
  // A full row of many columns: peaks stay inside 16 bits.
  const wide = waterfallPcm({ width: 100, height: 4, data: new Float32Array(400).fill(1) }, { rowSeconds: 0.05 });
  check(Math.max(...wide.map(Math.abs)) <= 32767 && near(rms(wide), DRM_RMS, 0.02), 'many columns at once: in range, same level');
  check(waterfallPcm({ width: 4, height: 2, data: new Float32Array(8) }).every((v) => v === 0), 'blank bitmap: silence');
}

console.log('Hybrid');
{
  check(hybridSender('de_VK4AES-12-pic.jp2') === 'VK4AES', 'sender from a hybrid file name');
  check(hybridSender('de_N0CALL-P-3-x-1.jp2') === 'N0CALL-P', 'portable call ("/" sent as "-")');
  check(hybridSender('.de_g4abc-1-a.jpg') === 'G4ABC', 'leading dot, lower case');
  check(hybridSender('picture.jp2') === '' && hybridSender('de_X-1-') === '' && hybridSender(undefined) === '', 'not a hybrid name: empty');
  const s = announcedServer({ host: 'ftp.qsl.net', port: '21', user: 'u', password: 'p', directory: '/club/HybridFiles1/' });
  check(s.host === 'ftp.qsl.net' && s.port === 21 && s.user === 'u' && s.password === 'p', 'server fields kept');
  check(s.directory === 'club', 'HybridFiles1 and slashes taken off the directory');
  check(announcedServer({ host: 'h', directory: 'HybridFiles1' }).directory === '', 'root directory');
}

console.log('FIX mode (EasyPal BSR Mode Automatic / User Select)');
{
  const sent = { mode: 1, qam: 1, bandwidth: 1, interleave: 1, protection: 0, reedSolomon: 2, callsign: 'N0CALL' };
  const asked = { mode: 0, qam: 0, bandwidth: 0, interleave: 0, protection: 1 };
  const mine = { mode: 2, qam: 2, bandwidth: 0, interleave: 0, protection: 0, reedSolomon: 0 };
  const same = (a, b) => ['mode', 'qam', 'bandwidth', 'interleave', 'protection'].every((k) => a[k] === b[k]);
  let r = fixMode('auto', asked, sent, mine);
  check(same(r.opts, asked) && !r.note, 'automatic: the mode the BSR names');
  check(r.opts.reedSolomon === 2 && r.opts.callsign === 'N0CALL', 'Reed-Solomon kept as sent (the segments are of the coded file)');
  r = fixMode('auto', null, sent, mine);
  check(same(r.opts, sent), 'automatic, BSR without a mode: as sent');
  r = fixMode('user', { ...asked, qam: 2 }, sent, mine);
  check(same(r.opts, mine) && !r.note && r.opts.reedSolomon === 2, 'user select: my TX mode when its QAM is no higher');
  r = fixMode('user', asked, sent, mine);
  check(same(r.opts, asked) && /64-QAM is higher than the BSR's 4-QAM/.test(r.note), 'user select, higher QAM: falls back to the BSR\'s mode, and says why');
  r = fixMode('user', null, sent, { ...mine, qam: 1 });
  check(r.opts.mode === 2 && r.opts.qam === 1 && !r.note, 'user select, equal QAM: my mode');
  check(fixMode('user', null, sent, mine, 116).opts.segmentSize === 116 && !('segmentSize' in fixMode('auto', null, sent, mine).opts), 'the BSR\'s segment size goes with the FIX');
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
