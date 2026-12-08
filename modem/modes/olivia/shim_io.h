// What the shim collects from fldigi's modems and feeds them: the core (olivia_core.cpp) reads and
// fills these around each call into olivia.cxx or contestia.cxx.
#pragma once

#include <deque>
#include <string>
#include <vector>

namespace shim {

// Receive
extern std::string rxText;          // put_rx_char()
extern double metric;               // display_metric(): 0..100, from the decoder's own S/N
extern double snrDb;                // from the status bar's "s/n: NN dB" (put when a character prints)
extern double offsetHz;             // from the status bar's "f/o +NN Hz": the signal's offset from the receiver

// Transmit
extern std::deque<int> txQueue;     // get_tx_char() takes from here, then says end of text
extern std::vector<double> txOut;   // ModulateXmtr() appends here (8 kHz)
struct Echo { size_t sample; char ch; };
extern std::vector<Echo> txEcho;    // put_echo_char(): each character, with how much audio was out then
extern double txFrequency;          // get_txfreq_woffset()
extern bool txIdle;                 // with txQueue empty, get_tx_char() says no data (fldigi's idle), not the end
extern long txCall;                 // the core counts the transmitter's tx_process() calls here
extern std::deque<long> txTaken;    // the call in which each byte of txQueue was taken, in order

}
