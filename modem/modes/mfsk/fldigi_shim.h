// Stand-ins for the parts of fldigi that its MFSK modem (third_party/fldigi/src/mfsk/mfsk.cxx and
// src/include/mfsk.h, vendored unchanged) reaches for outside its DSP: the GUI (put_rx_char, the
// status bar, the scope), the configuration and status globals (progdefaults, progStatus), the
// waterfall (only its cursor and sideband), the GUI thread's request queue (REQ), the logger,
// PSKmail's s/n report, and MFSK pictures (mfsk-pic.cxx, which mfsk.cxx includes: its windows
// become picture buffers the core reads, fldigi/mfsk-pic.cxx).
//
// Every header mfsk.cxx and mfsk.h include that is not vendored (config.h, fl_digi.h, modem.h,
// picture.h, FL/Fl_Button.H, ...) is a one-line file in fldigi/ that includes this one. The base
// class modem is in fldigi/modem.h; the code behind all of it is fldigi_shim.cpp.
//
// Licence: GPL-3.0-or-later, as fldigi. Declarations follow fldigi 4.2.13's headers.
#pragma once

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cctype>
#include <algorithm>
#include <string>
#include <vector>

#include "complex.h"
#include "globals.h"

// ---------------------------------------------------------------- config.h, debug.h, qrunner.h
#define BENCHMARK_MODE 0
#define LOG_INFO(...) ((void)0)
#define LOG_DEBUG(...) ((void)0)
#define LOG_ERROR(...) ((void)0)
#ifndef CLAMP
#define CLAMP(x, low, high) (((x) > (high)) ? (high) : (((x) < (low)) ? (low) : (x)))
#endif
// fldigi queues GUI updates for its main thread; the only ones mfsk.cxx makes draw a picture. Here
// there is one thread: the call is made at once (its arguments evaluated once, as fldigi's REQ
// binds them).
#define REQ(f, ...) f(__VA_ARGS__)
#define REQ_FLUSH(...) ((void)0)
#define GET_THREAD_ID() 0

// ---------------------------------------------------------------- ascii.h
#define SOH 0x01
#define EOT 0x04

// ---------------------------------------------------------------- main.h: PSKmail, off
extern bool mailserver, mailclient;

// ---------------------------------------------------------------- fl_digi.h: the GUI
struct FTextBase { enum TEXT_ATTR { RECV, XMIT, CTRL, SKIP, ALTR, FSQ_TX, FSQ_DIR, FSQ_UND, NATTR }; };
enum status_timeout { STATUS_CLEAR, STATUS_DIM, STATUS_NUM };
struct Digiscope {
	enum scope_mode { SCOPE, PHASE, PHASE1, PHASE2, PHASE3, RTTY, XHAIRS, WWV, DOMDATA, DOMWF, BLANK };
};

void put_rx_char(unsigned int data, int style = FTextBase::RECV);
void put_echo_char(unsigned int data, int style = FTextBase::XMIT);
void put_status(const char *msg, double timeout = 0.0, status_timeout action = STATUS_CLEAR);
void put_Status1(const char *msg, double timeout = 0.0, status_timeout action = STATUS_CLEAR);
void put_Status2(const char *msg, double timeout = 0.0, status_timeout action = STATUS_CLEAR);
void put_MODEstatus(trx_mode mode);
void set_scope_mode(Digiscope::scope_mode md);
void set_scope(double *data, int len, bool autoscale = true);
void activate_mfsk_image_item(bool b);
void start_deadman();
void stop_deadman();

#define GET_TX_CHAR_NODATA -1
#define GET_TX_CHAR_ETX -3
int get_tx_char();

// ---------------------------------------------------------------- FLTK and picture.h
// The MFSK picture windows (mfsk-pic.cxx's): never shown. The members mfsk.cxx calls do nothing,
// except the picture widget's, which keeps the picture (fldigi_shim.cpp) for the core to read.
class Fl_Widget {
public:
	void show() {}
	void hide() {}
};
class Fl_Double_Window : public Fl_Widget {};
class Fl_Button : public Fl_Widget {};
// The picture to send: only its size (fldigi_shim/mfsk-pic.cxx holds the pixels, xmtimg).
class Fl_Shared_Image {
public:
	int w() const { return w_; }
	int h() const { return h_; }
	int w_ = 0, h_ = 0;
};
// fldigi's picture widget: W x H pixels, three bytes each (RGB), set a byte at a time by its
// position (pixel()). save_png() is where fldigi's receiver ends a picture: here it marks it done.
class picture : public Fl_Widget {
public:
	void size(int W, int H);           // a new picture: cleared, and active (being received)
	void clear();
	void pixel(unsigned char data, int pos);
	int save_png(const char *, bool = false, const char * = 0);
	int w() const { return width; }
	int h() const { return height; }
	// The shim's own, for the core
	int width = 0, height = 0;
	std::vector<unsigned char> rgb;    // width * height * 3
	int extent = 0;                    // bytes set: the highest position + 1
	int serial = 0;                    // pictures started (size() calls)
	bool active = false;               // being received
	bool done = false;                 // received to its end (save_png)
	bool cut = false;                  // the receiver was reset before its end
};
class picbox : public Fl_Widget {};
extern std::string PicsDir;
void start_tx();   // trx.h: the transmitter is started by the core instead

// ---------------------------------------------------------------- waterfall.h
// mfsk.cxx asks the waterfall only for its cursor (where to start receiving) and whether the
// radio is on USB.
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
// Only the settings mfsk.cxx reads, with fldigi's defaults.
struct configuration {
	int mfsk_avg = 32;              // the AFC's low-pass time constant, in symbols
	bool softMFSK = true;           // shape the start and end of a transmission (raised cosine)
	int SoftStart = 100;            // over this many milliseconds
	bool Pskmails2nreport = false;  // PSKmail's s/n report
	bool StartAtSweetSpot = false;
	double PSKsweetspot = 1000;
	// modem.cxx
	int LowFreqCutoff = 0;
	int HighFreqCutoff = 4000;
	double TxOffset = 0;
};
extern configuration progdefaults;

struct status {
	double sldrSquelchValue = 5.0;  // 0..100, against the decoder's metric
	bool sqlonoff = true;
	bool afconoff = true;
	int carrier = 0;
};
extern status progStatus;

// ---------------------------------------------------------------- mfsk-pic.cxx (fldigi/)
// The stand-in's own: the picture to send, instead of a file (RGB, three bytes a pixel). Then
// setpicture_link(the transmitter) and pic_TxSendColor() or pic_TxSendGrey(), as fldigi's buttons.
class mfsk;
void mfskPicSetImage(const unsigned char *rgb, int W, int H);
void setpicture_link(mfsk *me);
