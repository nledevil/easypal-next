// The FT8 mode's settings (see ../../settings.js).
import { addDefaults } from '../../settings.js';

addDefaults({
  ft8TxHz: 1500,          // audio frequency of our signal, Hz (WSJT-X's "Tx" marker)
  ft8Depth: 3,            // decoder effort: 1 fast, 2, 3 deep (WSJT-X's Fast / Normal / Deep)
  ft8CqOnly: false,       // band activity shows only CQs and calls to us
  ft8AutoSeq: true,       // move through the QSO by itself, as WSJT-X's "Auto Seq"
  ft8LogPrompt: false,    // open the Log QSO dialog before logging, as WSJT-X's "Prompt me to log QSO"
  ft8ClockOffset: 0,
  jt65Submode: 'A',       // JT65: WSJT-X's submode, A (HF), B or C (wider, for VHF and up; jt.js)
  jt65Shorthand: false,   // JT65: WSJT-X's "Sh", the shorthand messages (qso.js)      // seconds added to this computer's clock (a correction, if it is off)
  jt65Vhf: false,         // JT65: WSJT-X's "Enable VHF and submode features": the VHF pass (jt65.mjs)
  jt65Avg: false,         // JT65 with VHF features: message averaging (WSJT-X's "Message averaging")
  jt65Deep: false,        // JT65 with VHF features: deep search (WSJT-X's "Enable deep search")
  jt65Ap: false,          // JT65 with VHF features: a priori decoding (WSJT-X's "Enable AP")
});
