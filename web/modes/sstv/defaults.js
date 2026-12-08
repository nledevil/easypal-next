// The SSTV mode's settings (see ../../settings.js).
import { addDefaults } from '../../settings.js';

addDefaults({
  sstvRxMode: 'auto',          // auto (VIS code and line syncs) or one mode's short name (sstv-core.js)
  sstvSensitivity: 1,          // QSSTV's: 0 Low, 1 Normal, 2 High, 3 DX
  sstvAutoSlant: true,         // correct a picture slanted by a sound card clock off frequency
  sstvAutoSave: true,          // put each picture received in Received
  sstvTxMode: 'M1',            // the mode we send in
  sstvFit: 'crop',             // crop: fill the mode's frame, cutting the edges | fit: the whole picture, with bars
  sstvFskId: true,             // send our callsign as an FSK ID after the picture, as QSSTV and MMSSTV do
  // Text on the picture (as EasyPal's, with keys of its own: picture.js draws it)
  sstvOverlayOn: false,
  sstvOverlayText: 'de {call}',
  sstvOverlayPosition: 'bottom',
  sstvOverlayColor: '#ffffff',
  sstvOverlayStyle: 'band',
  sstvOverlaySize: 8,
});
