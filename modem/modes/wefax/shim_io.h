// What the shim collects from fldigi's weather fax and NAVTEX modems: the core (fax_core.cpp)
// reads and clears these around each call into wefax.cxx or navtex.cxx.
#pragma once

#include <cstdint>
#include <string>
#include <vector>

namespace shim {

// Both
extern double metric;               // display_metric(): WEFAX the line-to-line correlation x 100, NAVTEX its 0..100 signal metric
extern double snrDb;                // the status bar's "s/n NN dB"
extern std::string state;           // WEFAX: put_Status2's "APT start", "Rx  Phasing"...; NAVTEX: put_status's SYNC_SETUP, SYNC, READ_DATA

// NAVTEX
extern std::string rxText;          // put_rx_char(): every character printed
struct NavtexMessage {
	std::string name;               // the logbook record's NAME: "Station_" and the origin letter (B1)
	std::string text;               // NOTES: the message (fldigi's cleaned text, with "[Lost header]:" or ":[Lost trailer]" when so)
	size_t at;                      // rxText.size() then: where in the printed text the message ended
};
extern std::vector<NavtexMessage> messages;   // QsoHelper's records, as each message ends

}

// The fax picture (wefax_pic.cpp, standing in for fldigi's reception window): grey, a byte a
// pixel, rows of width() pixels; white (255) where nothing was received.
namespace faxpic {

struct Saved {
	std::string extra;              // fldigi's reason, the end of its file name: ok, ok2, apt, phasing, max, stop, nocorr, gui...
	std::string comments;           // fldigi's PNG comments (control mode, LPM, carrier, correlation, slant...)
	int width = 0, height = 0;
	std::vector<uint8_t> pixels;
};

int width();
int height();                       // rows received so far (the last may be partly filled)
const uint8_t *data();
int dirtyFrom();                    // the first row changed since clearDirty() (height() if none)
void clearDirty();
int epoch();                        // counts the times the picture was emptied (a new one starts)
std::vector<Saved> &saved();        // pictures saved (fldigi's save_image), for the core to take
Saved snapshot(const std::string &extra, const std::string &comments);

double slant();                     // percent (fldigi's "Tilt")
void setSlant(double percent);      // restretches what is already received, as fldigi does
int center();                       // pixels the picture has been moved right (fldigi's "Align")
void setCenter(int value);
bool autoCenter();
void setAutoCenter(bool on);
void reset();                       // empty, as at start

}
