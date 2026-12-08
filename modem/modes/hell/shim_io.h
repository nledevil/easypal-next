// What the shim collects from fldigi's Hell modem and feeds it: the core (hell_core.cpp) reads and
// fills these around each call into feld.cxx.
#pragma once

#include <cstdint>
#include <deque>
#include <vector>

namespace shim {

// Receive
extern std::vector<uint8_t> columns;  // put_rx_data(): the columns painted, one after another, each
                                      // as fldigi gives it (grey levels, the bottom pixel first)
extern int columnLength;              // the last column's length (2 x the receive height)
extern double metric;                 // display_metric(): 0..100, the receiver's AGC level

// Transmit
extern std::deque<int> txQueue;       // get_tx_char() takes from here, then says end of text
extern bool txIdle;                   // with txQueue empty, get_tx_char() says no data (fldigi's idle), not the end
extern std::vector<double> txOut;     // ModulateXmtr() appends here (8000 Hz)
extern size_t txBase;                 // samples the transmission had put out before txOut
extern std::vector<size_t> txTaken;   // for each byte get_tx_char() took, txBase + txOut.size() then

}
