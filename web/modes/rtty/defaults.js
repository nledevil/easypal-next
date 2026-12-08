// The RTTY mode's settings (see ../../settings.js).
import { addDefaults } from '../../settings.js';

addDefaults({
  rttyFreq: 1500,          // audio centre between mark and space, Hz: where we listen and transmit
  rttyShift: 170,          // Hz between mark and space: 85, 170 (amateur), 425, 850
  rttyBaud: 45.45,         // 45.45 (amateur) or 50
  rttyReverse: false,      // mark below space (as an LSB or "reverse" signal)
  rttyUsos: true,          // unshift on space, receiving and sending (fldigi's default)
  rttyAfc: true,           // follow a signal that drifts (fldigi's AFC)
  rttySquelch: true,       // print nothing while the signal metric is under the level
  rttySquelchLevel: 10,    // 0-100, fldigi's signal metric (noise alone reads about 3)
});
