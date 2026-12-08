// Stand-ins for the parts of fldigi that its MT63 modem (third_party/fldigi/src/mt63/mt63.cxx,
// vendored unchanged) reaches for outside its DSP, which is Pawel Jalocha's MT63 transmitter and
// receiver (src/mt63/mt63base.cxx and dsp.cxx, also unchanged): the GUI (put_rx_char, the status
// bar, the scope, FLTK's awake), the configuration and status globals (progdefaults, progStatus),
// the waterfall's cursor (wf->Carrier) and the lock around the DSP.
//
// Every header mt63.cxx, mt63base.cxx and dsp.cxx include that is not vendored (config.h,
// configuration.h, fl_digi.h, modem.h, status.h, threads.h) is a one-line file in fldigi/ that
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
#include <pthread.h>

#include "globals.h"

// ---------------------------------------------------------------- config.h
#define BENCHMARK_MODE 0
#ifndef CLAMP
#define CLAMP(x, low, high) (((x) > (high)) ? (high) : (((x) < (low)) ? (low) : (x)))
#endif

// ---------------------------------------------------------------- threads.h
// One thread here: the lock does nothing.
struct guard_lock {
	explicit guard_lock(pthread_mutex_t *) {}
};

// ---------------------------------------------------------------- fl_digi.h: the GUI
// FLTK: mt63.cxx wakes the GUI thread while it makes the start tones. There is none.
struct Fl { static void awake() {} };

struct FTextBase { enum TEXT_ATTR { RECV, XMIT, CTRL, SKIP, ALTR, FSQ_TX, FSQ_DIR, FSQ_UND, NATTR }; };
enum status_timeout { STATUS_CLEAR, STATUS_DIM, STATUS_NUM };
struct Digiscope {
	enum scope_mode { SCOPE, PHASE, PHASE1, PHASE2, PHASE3, RTTY, XHAIRS, WWV, DOMDATA, DOMWF, BLANK };
};

void put_rx_char(unsigned int data, int style = FTextBase::RECV);
void put_echo_char(unsigned int data, int style = FTextBase::XMIT);
void put_Status1(const char *msg, double timeout = 0.0, status_timeout action = STATUS_CLEAR);
void put_Status2(const char *msg, double timeout = 0.0, status_timeout action = STATUS_CLEAR);
void put_MODEstatus(trx_mode mode);
void set_scope_mode(Digiscope::scope_mode md);

#define GET_TX_CHAR_NODATA -1
#define GET_TX_CHAR_ETX -3
int get_tx_char();

// ---------------------------------------------------------------- waterfall.h
// mt63::init() puts the modem on the waterfall's cursor (wf->Carrier()); nothing else is read.
class waterfall {
public:
	bool Reverse() const { return false; }
	bool USB() const { return true; }
	int Carrier() const { return carrier_; }
	void setCarrier(int hz) { carrier_ = hz; }   // the shim's own
private:
	int carrier_ = 1500;
};
extern waterfall *wf;

// ---------------------------------------------------------------- configuration.h, status.h
// Only the settings mt63.cxx reads, with fldigi's defaults.
struct configuration {
	bool mt63_8bit = true;              // characters 128-255 sent as 127 then the character - 128
	bool mt63_rx_integration = false;   // long receive integration: 32 symbols for the sync, not 16
	bool mt63_twotones = true;          // the start tone at the top of the band too
	bool mt63_usetones = true;          // the start tone at the bottom of the band
	int mt63_tone_duration = 4;         // seconds
	bool mt63_at500 = false;            // always put the lowest carrier at 500 Hz
	bool mt63_centered = false;         // always centre on 1500 Hz (SHARES)
	// modem.cxx
	int LowFreqCutoff = 0;
	int HighFreqCutoff = 4000;
	double TxOffset = 0;
};
extern configuration progdefaults;

struct status {
	double sldrSquelchValue = 5.0;   // mt63.cxx compares the decoder's S/N (as a ratio) with it
	bool sqlonoff = true;
	int carrier = 0;
};
extern status progStatus;
