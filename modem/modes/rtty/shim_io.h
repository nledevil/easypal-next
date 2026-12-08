// What the shim collects from fldigi's modem and feeds it: the wrapper (rtty_wasm.cpp) reads and
// fills these around each call into rtty.cxx.
#pragma once

#include <deque>
#include <string>
#include <vector>

namespace shim {

// Receive
extern std::string rxText;          // put_rx_char()
extern double metric;               // display_metric(): 0..100, the squelch compares against it
extern double snrDb;                // from Metric()'s status-bar text "s/n NN dB"

// Transmit
extern std::deque<int> txQueue;     // get_tx_char() takes from here, then says end of text
extern std::vector<double> txOut;   // ModulateXmtr() appends here (8 kHz)
struct Echo { size_t sample; char ch; };
extern std::vector<Echo> txEcho;    // put_echo_char(): each character, with where its audio ends
extern double txFrequency;          // get_txfreq_woffset()

}
