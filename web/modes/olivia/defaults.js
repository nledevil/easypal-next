// The Olivia mode's settings (see ../../settings.js).
import { addDefaults } from '../../settings.js';

addDefaults({
  oliviaSubmode: 'olivia-8-250',   // olivia|contestia-tones-bandwidth: 8/250 is the usual Olivia on HF
  oliviaFreq: 1500,                // audio frequency, Hz: fldigi's for the mode, about the middle of the tones
  oliviaReverse: false,            // tones descending (a station on LSB)
  oliviaSquelch: true,             // print only what the decoder is sure of
  oliviaSquelchLevel: 5,           // 0-100, fldigi's squelch slider: the decoder's S/N threshold is level / 5 + 3
});
