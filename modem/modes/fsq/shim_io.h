// What the shim collects from fldigi's FSQ and IFKP modems and feeds them: the core (fsq_core.cpp)
// reads and fills these around each call into fsq.cxx or ifkp.cxx.
#pragma once

#include <ctime>
#include <deque>
#include <string>
#include <vector>

namespace shim {

// Something the modem said besides its received text (the core passes them on in order):
//   kind "dir"     FSQ: a directed message for us (or allcall / cqcqcq), as fldigi's FSQ receive
//                  pane prints it: "caller:" + the trigger and text (a = the line)
//   kind "heard"   a station heard (fldigi's heard list): a = its call, b = fldigi's s/n ("-5 db")
//   kind "reply"   FSQ: what fldigi would transmit in answer (its "SEND: " queue line): a = the text
//   kind "delayed" FSQ: the same for the '~' trigger, which fldigi sends 15 s later
struct Event { std::string kind, a, b; };

// Receive
extern std::string rxText;          // the monitor's text (FSQ) or put_rx_char() (IFKP), UTF-8
extern std::vector<Event> events;
extern double metric;               // display_metric(): 0..100, from the receiver's S/N

// Transmit
extern std::deque<int> txQueue;     // get_tx_char() takes from here, then says end of text
extern bool txIdle;                 // with txQueue empty, get_tx_char() gives the idle (a null), not the end
extern std::vector<double> txOut;   // ModulateXmtr() appends here (at the modem's sample rate)
extern size_t txBase;               // samples the transmission had put out before txOut
extern std::vector<size_t> txTaken; // for each byte get_tx_char() took, txBase + txOut.size() then

// The clock (secs(), zdate(), ztime(), the heard lists' times): the real one, or fakeClock (seconds
// since 1970) if fakeClock is set, for tests. utcTime(): now in UTC, strftime's format.
extern double fakeClock;
time_t now();
std::string utcTime(const char *fmt);
// fldigi's heard lists, FSQ's and IFKP's (fldigi_shim.cpp's add_to_heard_list)
extern std::vector<std::string> fsqHeard, ifkpHeard;

// The text of an ISO 8859-1 byte as UTF-8 ("" for a control character other than LF)
std::string latin1(int ch);

}
