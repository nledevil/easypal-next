// What the shim collects from fldigi's MT63 modem and feeds it: the core (mt63_core.cpp) reads and
// fills these around each call into mt63.cxx.
#pragma once

#include <deque>
#include <string>
#include <vector>

namespace shim {

// Receive
extern std::string rxText;          // put_rx_char()
extern double metric;               // display_metric(): the decoder's S/N as a ratio, 0..99.9
extern double snrDb;                // from the status bar's "s/n NN dB"
extern double offsetHz;             // from the status bar's "f/o +NN.N Hz": the signal's offset from the receiver

// Transmit
extern std::deque<int> txQueue;     // get_tx_char() takes from here, then says end of text
extern std::vector<double> txOut;   // ModulateXmtr() appends here (8 kHz)
extern double txFrequency;          // get_txfreq_woffset()
extern bool txIdle;                 // with txQueue empty, get_tx_char() says no data (fldigi's idle), not the end
extern std::vector<size_t> txTaken; // for each byte get_tx_char() hands out, how much audio was out then (8 kHz)

}
