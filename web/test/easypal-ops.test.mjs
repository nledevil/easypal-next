// EasyPal's text messages, hybrid names and FIX mode:  node web/test/easypal-ops.test.mjs
import { chatFileName, isMessageFile, encodeMessage, decodeMessage } from '../modes/easypal/messages-format.js';
import { hybridSender, announcedServer } from '../modes/easypal/hybrid-format.js';
import { fixMode } from '../modes/easypal/fix-mode.js';
import { toAdif } from '../log-format.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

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
