// The THOR mode's settings (see ../../settings.js).
import { addDefaults } from '../../settings.js';

addDefaults({
  thorSubmode: 'thor-16',   // thor-… or dominoex-…: fldigi's submodes; THOR 16 is a common one on HF
  thorFreq: 1500,           // audio frequency, Hz: fldigi's for the mode, the middle of the tones
  thorReverse: false,       // tones descending (a station on LSB)
  thorSquelch: true,        // print only while the signal metric is over the level
  thorSquelchLevel: 30,     // THOR's, 0-100: fldigi's squelch slider against the metric (noise alone reads up to about 27)
  dominoexSquelchLevel: 10, // DominoEX's: its metric reads low while it finds a new signal's timing, noise mostly 0
  thorAvatar: '',           // our avatar (fldigi's, 59 x 74): a PNG data URL, or '' (none: nothing to send)
  thorFec: false,           // DominoEX: MultiPSK's FEC (fldigi's "MultiPSK-compatible FEC"), off as in fldigi
});
