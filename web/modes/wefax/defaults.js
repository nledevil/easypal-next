// The weather fax and NAVTEX mode's settings (see ../../settings.js).
import { addDefaults } from '../../settings.js';

addDefaults({
  wefaxSubmode: 'fax',        // 'fax' (weather fax), 'navtex' (NAVTEX messages) or 'sitorb' (plain SITOR-B text)
  wefaxIoc: 576,              // index of cooperation: 576 (1809 pixels a line, nearly every station) or 288
  wefaxLpm: 120,              // lines a minute: 120 (most), 60, 90 or 240
  wefaxFilter: 1,             // fldigi's input filter: 0 narrow, 1 medium, 2 wide. fldigi starts on narrow, but
                              // through noise narrow misses the APT stop tone (450 Hz), so the picture runs on
                              // (unless the APT check, wefaxGuard, hears it)
  wefaxGuard: true,           // our APT check beside fldigi's: a picture ends at the APT stop tone even where
                              // fldigi misses it, and after a fax noise does not start a new one. Off: fldigi's own
  wefaxAfc: true,             // follow a carrier a little off 1900 Hz (fldigi's AFC, on in fldigi too)
  wefaxAutoCenter: true,      // fldigi's auto-centre: the picture's margin moved to the left edge
  wefaxSlant: 0,              // fldigi's tilt, percent: corrects a sound card whose clock is off
  wefaxMaxRows: 4000,         // a picture ends (and is kept) after this many rows, as fldigi's
  wefaxStation: '',           // the station's name, for the saved pictures' names ('NMF', 'DDK3'...)
  navtexFreq: 1000,           // audio frequency: the centre between mark and space, fldigi's 1000 Hz
  navtexAfc: true,            // follow a signal that drifts
  navtexGuard: true,          // our AFC check beside fldigi's (modem/modes/wefax/navtex_afc.h): tune to the middle
                              // of the two tones, found within 150 Hz, and hold still on noise. Off: fldigi's AFC
  navtexReverse: false,       // mark and space swapped (an LSB receiver)
  navtexIta2: false,          // figures as ITA2 rather than US TTY (fldigi's option)
});
