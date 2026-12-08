// What the stand-ins in fldigi_shim.cpp record, for cw_wasm.cpp.
#pragma once
#include <deque>
#include <string>
namespace cwshim {
extern std::string rxText;      // put_rx_char(): decoded text not yet handed out
extern std::deque<int> txQueue; // get_tx_char(): text still to send
extern double rxWpm;            // put_cwRcvWPM(): the speed the decoder tracks
}
