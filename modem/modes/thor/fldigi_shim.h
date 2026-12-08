// Stand-ins for the parts of fldigi that its THOR and DominoEX modems
// (third_party/fldigi/src/thor/thor.cxx, src/dominoex/dominoex.cxx, vendored unchanged) reach for
// outside their DSP: the GUI (put_rx_char, put_sec_char, the status bar, the scope and the
// "DOMDATA" waterfall), the configuration and status globals (progdefaults, progStatus), the
// waterfall they read the carrier and sideband from, the transmit state (trx_state), the GUI
// thread's request queue (REQ), PSKmail's flags and the logger; and THOR's picture windows
// (thor-pic.cxx, which thor.cxx includes: fldigi/thor-pic.cxx stands in for it, its windows
// picture buffers the core reads).
//
// Every header thor.cxx, dominoex.cxx and their .h files include that is not vendored (config.h,
// fl_digi.h, modem.h, sound.h, trx.h, picture.h, FL/...) is a one-line file in fldigi/ that
// includes this one. The base class modem is in fldigi/modem.h; the code behind all of it is
// fldigi_shim.cpp.
//
// Licence: GPL-3.0-or-later, as fldigi. Declarations follow fldigi 4.2.13's headers.
#pragma once

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <algorithm>
#include <string>
#include <vector>

#include "complex.h"
#include "globals.h"

// ---------------------------------------------------------------- config.h, debug.h, qrunner.h
#define PACKAGE_VERSION "4.2.13"
#define BENCHMARK_MODE 0
#define LOG_FILE_SOURCE(...)
#define LOG_INFO(...) ((void)0)
#define LOG_DEBUG(...) ((void)0)
#define LOG_ERROR(...) ((void)0)
#ifndef CLAMP
#define CLAMP(x, low, high) (((x) > (high)) ? (high) : (((x) < (low)) ? (low) : (x)))
#endif
// fldigi queues GUI updates for its main thread; the ones made here are THOR's picture windows.
// Here there is one thread: the call is made at once (its arguments evaluated once, as fldigi's
// REQ binds them).
#define REQ(f, ...) f(__VA_ARGS__)

// ---------------------------------------------------------------- ascii.h
#define SOH 0x01
#define EOT 0x04

// ---------------------------------------------------------------- main.h, data_io.h: PSKmail
extern bool mailclient;
extern bool mailserver;

// ---------------------------------------------------------------- trx.h
extern state_t trx_state;   // state_t is in globals.h
void start_tx();

// ---------------------------------------------------------------- fl_digi.h: the GUI
struct FTextBase { enum TEXT_ATTR { RECV, XMIT, CTRL, SKIP, ALTR, FSQ_TX, FSQ_DIR, FSQ_UND, NATTR }; };
enum status_timeout { STATUS_CLEAR, STATUS_DIM, STATUS_NUM };
struct Digiscope {
	enum scope_mode { SCOPE, PHASE, PHASE1, PHASE2, PHASE3, RTTY, XHAIRS, WWV, DOMDATA, DOMWF, BLANK };
};

void put_rx_char(unsigned int data, int style = FTextBase::RECV);
void put_sec_char(char chr);
void put_echo_char(unsigned int data, int style = FTextBase::XMIT);
void put_Status1(const char *msg, double timeout = 0.0, status_timeout action = STATUS_CLEAR);
void put_Status2(const char *msg, double timeout = 0.0, status_timeout action = STATUS_CLEAR);
void put_MODEstatus(trx_mode mode);
void set_scope_mode(Digiscope::scope_mode md);
void set_scope(double *data, int len, bool autoscale = true);
void set_video(double *data, int len, bool dir = true);
void start_deadman();
void stop_deadman();

#define GET_TX_CHAR_NODATA -1
#define GET_TX_CHAR_ETX -3
int get_tx_char();

// ---------------------------------------------------------------- waterfall.h
// The modems read only the carrier (where a new modem starts) and the sideband from it.
class waterfall {
public:
	bool Reverse() const { return reverse_; }
	bool USB() const { return true; }
	int Carrier() const { return carrier_; }
	// The shim's own
	void setReverse(bool r) { reverse_ = r; }
	void setCarrier(int hz) { carrier_ = hz; }
private:
	bool reverse_ = false;
	int carrier_ = 1500;
};
extern waterfall *wf;

// ---------------------------------------------------------------- configuration.h, status.h
// Only the settings thor.cxx and dominoex.cxx read, with fldigi's defaults.
struct configuration {
	bool slowcpu = true;            // fewer extra tones searched and fewer sliding-FFT paths
	int SoftStart = 100;            // ms of (1 - cos) shaping at the start and end of a transmission
	bool softTHOR = true;
	bool softDOMINOEX = true;
	double THOR_BW = 2.0;           // the receive filter, as a multiple of the signal's width
	bool THOR_FILTER = true;
	std::string THORsecText;        // sent while idle; fldigi sends "fldigi <version> " when empty
	double THOR_RISETIME = 4.0;     // ms of raised cosine on each symbol's edges
	double ThorCWI = 0.0;           // CW interference suppression threshold
	bool THOR_PREAMBLE = true;      // detect the preamble and flush the decoder
	bool THOR_SOFTSYMBOLS = true;
	bool THOR_SOFTBITS = true;
	std::string thor_avatar_image_file;
	double DOMINOEX_BW = 2.0;
	std::string secText;            // DominoEX's idle text
	bool DOMINOEX_FILTER = true;
	bool DOMINOEX_FEC = false;      // MultiPSK's FEC instead of DominoEX's plain varicode
	bool Pskmails2nreport = false;
	bool StartAtSweetSpot = false;
	double PSKsweetspot = 1000;
	// modem.cxx
	int LowFreqCutoff = 0;
	int HighFreqCutoff = 4000;
	double TxOffset = 0;
};
extern configuration progdefaults;

struct status {
	double sldrSquelchValue = 5.0;
	bool sqlonoff = true;
	int carrier = 0;
	bool thordebug = false;
};
extern status progStatus;

extern std::string AvatarDir;

// ---------------------------------------------------------------- picture.h
// fldigi's picture widget, as a buffer: W x H pixels, three bytes each (RGB), set a byte at a time
// by its position (pixel()). THOR's receive window (fldigi/thor-pic.cxx) is one; the core reads it.
class picture {
public:
	void size(int W, int H);           // a new picture: cleared, and active (being received)
	void clear();
	void pixel(unsigned char data, int pos);
	void finish();                     // received to its end
	int w() const { return width; }
	int h() const { return height; }
	// The shim's own, for the core
	int width = 0, height = 0;
	std::vector<unsigned char> rgb;    // width * height * 3
	int extent = 0;                    // bytes set: the highest position + 1
	int serial = 0;                    // pictures started (size() calls)
	bool active = false;               // being received
	bool done = false;                 // received to its end
	bool cut = false;                  // the receiver was reset before its end
	bool color = true;                 // sent in colour (from its header)
	bool avatar = false;               // fldigi's avatar ("pic%A"), not a picture
};

// fldigi/thor-pic.cxx's own: the receive window's picture, and the picture to send (RGB, three
// bytes a pixel, the size fldigi's size choice gives: 0 59x74, 1 120x150, 2 240x300, 3 160x120,
// 4 320x240, 5 640x480). With it, thor::thor_send_image() sends it as fldigi's Xmt button does.
picture *thorRxPicture();
class modem;
void thorPicSetReceiver(modem *m);   // the receiver whose pictures these are (its counters)
void thorPicSetImage(const unsigned char *rgb, int sizeIndex);
// Our avatar (59 x 74, RGB) to send, as fldigi's avatar box does on a right click
// (cb_thor_send_avatar): it fills the avatar and sets thor::avatarheader ("\npic%A"), so the
// transmitter's next TX_STATE_DATA sends the header and the avatar.
void thorPicSetAvatar(const unsigned char *rgb);
