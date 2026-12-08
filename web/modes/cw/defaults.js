// The CW mode's settings (see ../../settings.js). The shell's cwWpm is the CW ID's speed, not these.
import { addDefaults } from '../../settings.js';

addDefaults({
  cwTxWpm: 20,          // sending speed, WPM (fldigi's CWspeed; the decoder's speed tracking starts here)
  cwFarnsworth: 0,      // Farnsworth: space the characters as at this slower speed; 0: off
  cwFreq: 700,          // audio frequency we receive and transmit at, Hz (fldigi's cursor)
  cwBandwidth: 150,     // receive filter width, Hz (fldigi's default)
  cwMatched: false,     // fldigi's matched filter: the bandwidth is twice the WPM
  cwSquelch: 20,        // squelch level, 0-100, against fldigi's signal metric
  cwSquelchOn: false,
});
