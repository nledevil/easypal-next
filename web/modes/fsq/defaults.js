// The FSQ mode's settings (see ../../settings.js).
import { addDefaults } from '../../settings.js';

addDefaults({
  fsqSubmode: 'fsq-4.5',    // fsq-2, fsq-3, fsq-4.5, fsq-6, ifkp-0.5, ifkp-1.0, ifkp-2.0: fldigi's speeds (4.5 is its FSQ default)
  fsqFreq: 1500,            // audio frequency, Hz: fldigi's, the middle of the tones
  ifkpFreqLock: true,       // IFKP: always on 1500 Hz (fldigi's "lock WF at 1500 Hz", on by default)
  fsqSquelch: true,         // print only while the signal metric is over the level
  fsqSquelchLevel: 20,      // FSQ's, 0-100: fldigi's squelch slider against the metric (noise alone reads up to about 18)
  ifkpSquelchLevel: 25,     // IFKP's: its noise reads up to about 25
  fsqLowercase: false,      // FSQ: send and answer to our call in lower case (fldigi's option, off by default)
  fsqAutoReply: false,      // FSQ: answer '?' (S/N) and '@' (QTH: the grid) and ack '#' by ourselves
  fsqAnswerHeard: false,    // FSQ: answer '$' (who have you heard?) with fldigi's heard list by ourselves
});
