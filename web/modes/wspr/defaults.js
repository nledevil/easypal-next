// The WSPR mode's settings (see ../../settings.js). The clock correction is FT8's (ft8ClockOffset):
// one computer, one clock.
import { addDefaults } from '../../settings.js';

addDefaults({
  wsprTxHz: 1500,      // audio frequency of our signal's centre, 1400-1600 Hz (WSJT-X's "Tx" in WSPR)
  wsprDbm: 37,         // power sent in the beacon, dBm (37: 5 W)
  wsprTxPct: 20,       // transmit in about this % of slots, chosen at random (WSJT-X's "Tx Pct"); 0: receive only
  wsprDepth: 3,        // decoder effort: 1 fast, 2 normal, 3 deep (WSJT-X's Fast / Normal / Deep)
  wsprUpload: false,   // send each slot's decodes to wsprnet.org (WSJT-X's "Upload spots")
  wsprHop: false,      // band hopping (WSJT-X's): a band for each slot by the coordinated schedule
  wsprHopBands: [],    // the dials (Hz, from DIALS) hopped on
  wsprHopTune: false,  // a 2.5 s tune-up tone after each hop to a new band, with TX on (for an automatic tuner)
});
