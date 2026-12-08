// The Hell mode's settings (see ../../settings.js). The rest are fldigi's Hell settings, with its
// defaults (fldigi's configuration.h).
import { addDefaults } from '../../settings.js';

addDefaults({
  hellSubmode: 'feld',      // feld, slow, x5, x9, fsk245, fsk105, hell80: fldigi's seven Hell modes
  hellFreq: 1500,           // audio frequency, Hz: fldigi's for Hell, the carrier (the middle of the two FSK tones)
  hellReverse: false,       // FSK modes: black on the upper tone (a station on LSB)
  hellFilter: {},           // the receive filter by mode, Hz (fldigi's slider, 10-2400); none: the mode's default
  hellAgc: 2,               // 1 slow, 2 medium, 3 fast
  hellSquelch: false,       // paint only while the signal level is over the squelch (off, as in fldigi)
  hellSquelchLevel: 20,     // fldigi's squelch slider, 0-100, against the metric (1000 x the level in the filter)
  hellRxHeight: 20,         // pixels a received column (fldigi: 14-42)
  hellRxWidth: 2,           // each received column painted 1-4 times
  hellBlackboard: false,    // white on black (fldigi's "reverse video")
  hellMarquee: false,       // a strip that scrolls from right to left, instead of a page of lines
  hellFont: 4,              // the transmit font: fldigi's list, 4 is "hell" (Feld Hell's own)
  hellTxWidth: 1,           // each column sent 1-3 times (wider letters, slower)
  hellPulse: 1,             // pulse edges: 0 slow (4 ms), 1 medium (2 ms), 2 fast (1 ms), 3 hard keying
  hellIdleDots: false,      // send dots while waiting for the typist (else blank columns)
});
