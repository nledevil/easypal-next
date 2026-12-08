// The MT63 mode's settings (see ../../settings.js).
import { addDefaults } from '../../settings.js';

addDefaults({
  mt63Submode: '1000L',       // fldigi's MT63-500S/L, 1000S/L, 2000S/L: bandwidth and short or long interleave
  mt63Freq: 1500,             // audio frequency, Hz: fldigi's for MT63, the middle of the band (1000-2000 Hz for MT63-1000)
  mt63EightBit: true,         // fldigi's "8-bit extended characters": accented letters and symbols (as UTF-8)
  mt63LongIntegration: false, // fldigi's "long receive integration": steadier sync on a weak signal, slower to lock
  mt63Squelch: true,          // print only what the decoder is sure of
  mt63SquelchLevel: 7,        // fldigi's squelch slider: the decoder prints when its S/N (as a ratio) is over it. fldigi
                              // starts at 5, but on noise alone MT63-1000's decoder reads 5.4 to 5.8, so 5 prints junk
});
