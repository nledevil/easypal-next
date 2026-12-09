// What the shim collects from fldigi's modems and feeds them: the core (thor_core.cpp) reads and
// fills these around each call into thor.cxx or dominoex.cxx.
#pragma once

#include <deque>
#include <string>
#include <vector>

namespace shim {

// Receive
extern std::string rxText;          // put_rx_char()
extern std::string secText;         // put_sec_char(): the other station's idle text (secondary characters)
extern double metric;               // display_metric(): 0..100, from the receiver's S/N
extern double snrDb;                // from the status bar's "s/n NN dB" (put while the squelch is open)
extern int errPct;                  // THOR: from the status bar's "err: NN %" (the FEC's confidence); -1 none
// THOR's picture submodes: fldigi's squelch is kept off (its receiver decodes everything) and the
// shim applies the panel's squelch to the text instead, letting a picture header ("pic%" and its
// letter) through at any signal metric; see fldigi_shim.cpp.
extern bool ownSquelch;
extern bool sqOn;
extern double sqLevel;
extern std::string held;            // squelched characters that may be the start of a header

// Transmit
extern std::deque<int> txQueue;     // get_tx_char() takes from here, then says end of text
extern bool txIdle;                 // with txQueue empty, get_tx_char() says no data (fldigi's idle), not the end
extern std::vector<double> txOut;   // ModulateXmtr() appends here (at the modem's sample rate)
extern size_t txBase;               // samples the transmission had put out before txOut
extern std::vector<size_t> txTaken; // for each byte get_tx_char() took, txBase + txOut.size() then

}
