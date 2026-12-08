// Stand-ins for the parts of fldigi that its Hellschreiber modem (third_party/fldigi/src/feld/
// feld.cxx and feldfonts.cxx, vendored unchanged) reaches for outside its DSP: the GUI (the Hell
// raster it paints columns into, put_rx_data; the receive-filter slider; the status bar and scope),
// the configuration and status globals (progdefaults, progStatus), the waterfall it reads the
// carrier from, the GUI thread's request queue (REQ) and the lock around the raster.
//
// Every header feld.cxx, feldfonts.cxx and feld.h include that is not vendored (config.h,
// fl_digi.h, confdialog.h, qrunner.h, status.h, debug.h, threads.h, modem.h, FL/...) is a one-line
// file in fldigi/ that includes this one. The base class modem is in fldigi/modem.h; the code
// behind all of it is fldigi_shim.cpp.
//
// Licence: GPL-3.0-or-later, as fldigi. Declarations follow fldigi 4.2.13's headers.
#pragma once

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <algorithm>
#include <string>
#include <utility>
#include <pthread.h>

#include "complex.h"
#include "globals.h"

// ---------------------------------------------------------------- config.h, debug.h
#define BENCHMARK_MODE 0
#define LOG_FILE_SOURCE(...)
#define LOG_INFO(...) ((void)0)
#define LOG_DEBUG(...) ((void)0)
#define LOG_ERROR(...) ((void)0)
#ifndef CLAMP
#define CLAMP(x, low, high) (((x) > (high)) ? (high) : (((x) < (low)) ? (low) : (x)))
#endif

// ---------------------------------------------------------------- threads.h
// One thread here: the lock does nothing.
struct guard_lock {
	explicit guard_lock(pthread_mutex_t *) {}
};

// ---------------------------------------------------------------- the Hell raster (raster.h)
// fldigi paints each received column into its Raster widget (FHdisp) through put_rx_data; here
// the columns are collected for the core (shim_io.h). set_marquee is the display's own business.
class Raster {
public:
	void set_marquee(bool) {}
};
extern Raster *FHdisp;
void put_rx_data(int *data, int len);

// ---------------------------------------------------------------- qrunner.h
// fldigi queues GUI updates for its main thread; here a function is called there and then
// (put_rx_data, and the filter slider's value, which nothing reads), and a widget's method is
// dropped (the raster's marquee setting).
template <typename... P, typename... A>
inline void shim_req(void (*f)(P...), A &&...args) { f(std::forward<A>(args)...); }
template <typename M, typename C, typename... A>
inline void shim_req(M C::*, A &&...) {}
#define REQ(...) shim_req(__VA_ARGS__)

// ---------------------------------------------------------------- confdialog.h
// The receive-filter slider of fldigi's Hell settings: feld.cxx shows the mode's default filter
// on it. The bandwidth itself is progdefaults.HELL_BW, which the page sets.
struct Fl_Value_Slider2 {
	void value(double v) { v_ = v; }
	double value() const { return v_; }
private:
	double v_ = 0;
};
extern Fl_Value_Slider2 *sldrHellBW;

// ---------------------------------------------------------------- fl_digi.h: the GUI
enum status_timeout { STATUS_CLEAR, STATUS_DIM, STATUS_NUM };
struct Digiscope {
	enum scope_mode { SCOPE, PHASE, PHASE1, PHASE2, PHASE3, RTTY, XHAIRS, WWV, DOMDATA, DOMWF, BLANK };
};
void put_MODEstatus(trx_mode mode);
void set_scope_mode(Digiscope::scope_mode md);

#define GET_TX_CHAR_NODATA -1
#define GET_TX_CHAR_ETX -3
int get_tx_char();

// ---------------------------------------------------------------- waterfall.h
// The modem reads only the carrier (where a new modem starts) and the sideband from it.
class waterfall {
public:
	bool Reverse() const { return reverse_; }
	bool USB() const { return true; }
	int Carrier() const { return carrier_; }
	void redraw_marker() {}
	// The shim's own
	void setReverse(bool r) { reverse_ = r; }
	void setCarrier(int hz) { carrier_ = hz; }
private:
	bool reverse_ = false;
	int carrier_ = 1500;
};
extern waterfall *wf;

// ---------------------------------------------------------------- configuration.h, status.h
// Only the settings feld.cxx reads, with fldigi's defaults (configuration.h).
struct configuration {
	double HELL_BW = 245.0;          // the receive filter, Hz (the Hell settings' slider, 10-2400)
	double HELL_BW_FH = 245.0;       // each mode's filter, which feld.cxx keeps but never reads back
	double HELL_BW_SH = 30.0;
	double HELL_BW_X5 = 1225.0;
	double HELL_BW_X9 = 2205.0;
	double HELL_BW_FSKH245 = 250.0;
	double HELL_BW_FSKH105 = 120.0;
	double HELL_BW_HELL80 = 450.0;
	int HellRcvWidth = 2;            // each received column painted 1-4 times
	int HellRcvHeight = 20;          // pixels a received column (14-42)
	bool HellBlackboard = false;     // white on black
	bool HellMarquee = false;        // a scrolling strip instead of a page
	int HellXmtWidth = 1;            // each transmitted column sent 1-3 times
	bool HellXmtIdle = false;        // send dots while the typist is behind (else blank columns)
	int HellPulseFast = 1;           // pulse edges: 0 4 ms, 1 2 ms, 2 1 ms, 3 hard keying
	int hellagc = 2;                 // 1 slow, 2 medium, 3 fast
	int feldfontnbr = 4;             // the transmit font: 0 7x7 ... 4 hell ... 14 wide (szFeldFonts)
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
	bool sqlonoff = false;
	int carrier = 0;
};
extern status progStatus;
