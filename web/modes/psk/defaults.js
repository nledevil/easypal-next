// The PSK mode's settings (see ../../settings.js).
import { addDefaults } from '../../settings.js';

addDefaults({
  pskSubmode: 'psk31',    // psk31 | psk63 | psk125
  pskRxHz: 1500,          // audio frequency the receiver is tuned to, Hz (AFC moves it from there)
  pskTxHz: 1500,          // audio frequency we transmit on with Split on; without, TX follows RX
  pskSplit: false,        // transmit on pskTxHz, not where the receiver is (fldigi's TX lock)
  pskAfc: true,           // fldigi's AFC: follow the signal's drift
  pskSquelch: true,       // fldigi's squelch: print nothing below the level
  pskSqlLevel: 5,         // the squelch level, against fldigi's signal quality (0-100); fldigi's default
});
