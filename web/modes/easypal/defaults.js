// EasyPal's settings (the shell's are in settings.js). Imported first by index.js, so they are
// in place before anything reads them.
import { addDefaults } from '../../settings.js';

addDefaults({
  mode: 1, qam: 1, bandwidth: 1, interleave: 1,
  reedSolomon: 0,         // 0 off, 1-4 = EasyPal's RS1-RS4
  bsrMode: 'auto',        // auto | user: the mode a FIX goes out in (EasyPal's BSR Mode Automatic / User Select)
  // Hybrid mode: the picture goes by FTP, the radio sends where to fetch it (EasyPal's format).
  txHybrid: false,
  hybridRx: true,         // fetch pictures that hybrid announcements point to
  hybridNotify: true,     // leave the sender a "received" note on the server, as EasyPal does
  hybridHost: '', hybridUser: '', hybridPassword: '', hybridDir: '',
  hybridCount: 1,         // the n in "de_CALL-n-name", one more for each hybrid send
  hybridVia: 'mine',      // mine | received: EasyPal's "TX with received server"
  hybridLast: null,       // the server of the last hybrid picture fetched: {host, …, callsign, time}
  hybridRelayPort: 8765,  // local-relay.mjs / easypal-relay.mjs, for pages on a static host such as easypal.org
  hybridRxOnlyHybrid: false,   // EasyPal's "Ignore Hybrid pics in normal mode"
  // Text on TX pictures (EasyPal's "Add TX Text"); fields {call} {date} {time} {freq}.
  overlayOn: false,
  overlayText: 'de {call}',
  overlayPosition: 'bottom',   // top | bottom
  overlayColor: '#ffffff',
  overlayStyle: 'band',        // band (dark strip behind the text) | outline
  overlaySize: 8,              // text height, % of the picture height
  // A picture in the waterfall (EasyPal's "Show Pic in Waterfall" and "Send in WFall as picture").
  wfPicWidth: 1000,       // Hz, centred on 1500 Hz
  wfPicLines: 32,
  wfPicSeconds: 3,        // 3 s fits EasyPal Next's own waterfall; fldigi and WSJT-X scroll slower
  wfPicBefore: false,     // draw the TX picture in the waterfall before sending it
  picFormat: 'jp2',       // jp2 | jpeg | raw
  picMaxSide: 640,
  picTargetKb: 15,
  txSettingsOpen: false,  // the drop-downs under the Transmit panel's settings line are shown
  txSetups: [null, null, null],   // saved setups 1-3 (EasyPal's Profile 1-3): {name, values}, see setups.js
});
