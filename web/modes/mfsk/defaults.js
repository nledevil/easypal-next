// The MFSK mode's settings (see ../../settings.js).
import { addDefaults } from '../../settings.js';

addDefaults({
  mfskSubmode: 'MFSK16',   // fldigi's submode: MFSK4, 8, 11, 16 (the usual one), 22, 31, 32, 64, 128, 64L, 128L
  mfskFreq: 1500,          // audio frequency, Hz: fldigi's for the mode, the middle of the tones
  mfskReverse: false,      // tones descending (a station on LSB)
  mfskAfc: true,           // follow a signal that drifts (fldigi's AFC)
  mfskSquelch: true,       // print nothing while the signal metric is under the level
  mfskSquelchLevel: 20,    // 0-100, against fldigi's signal metric (noise alone reads up to about 18; MFSK31 45)
});
