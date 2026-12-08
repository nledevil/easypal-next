// What the shim collects from fldigi's MFSK modem and feeds it: the core (mfsk_core.cpp) reads and
// fills these around each call into mfsk.cxx.
#pragma once

#include <deque>
#include <string>
#include <vector>

namespace shim {

// Receive
extern std::string rxText;          // put_rx_char()
extern double metric;               // display_metric(): 0..100, from the Viterbi decoder's metric
extern double snrDb;                // from the status bar's "s/n NN dB" (put after each symbol)

// Transmit
extern std::deque<int> txQueue;     // get_tx_char() takes from here, then says end of text
extern std::vector<double> txOut;   // ModulateXmtr() appends here (at the modem's rate: 8 kHz, or 11025 Hz)
extern std::vector<size_t> txTaken; // get_tx_char(): for each byte taken, how much audio was out then
extern double txFrequency;          // get_txfreq_woffset()
extern bool txIdle;                 // with txQueue empty, get_tx_char() says no data (fldigi's idle), not the end

}
