// Stand-ins for the parts of fldigi that its Olivia and Contestia modems
// (third_party/fldigi/src/olivia/olivia.cxx, src/contestia/contestia.cxx, vendored unchanged) reach
// for outside their DSP, which is Pawel Jalocha's MFSK engine (src/include/jalocha/pj_mfsk.h, also
// unchanged): the GUI (put_rx_char, the status bar, the scope), the configuration and status
// globals (progdefaults, progStatus), the waterfall they read the signal's power from (wf->Pwr),
// fldigi's mode table (only its short names), the GUI thread's request queue (REQ) and the logger.
//
// Every header olivia.cxx, contestia.cxx and their .h files include that is not vendored
// (config.h, fl_digi.h, modem.h, sound.h, threads.h, ...) is a one-line file in fldigi/ that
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

#include "complex.h"
#include "globals.h"

// ---------------------------------------------------------------- config.h, debug.h, qrunner.h
#define BENCHMARK_MODE 0
#define LOG_FILE_SOURCE(...)
#define LOG_INFO(...) ((void)0)
#define LOG_DEBUG(...) ((void)0)
#define LOG_ERROR(...) ((void)0)
#ifndef CLAMP
#define CLAMP(x, low, high) (((x) > (high)) ? (high) : (((x) < (low)) ? (low) : (x)))
#endif
// fldigi queues GUI updates for its main thread; the only ones made here update the settings
// dialog's Olivia and Contestia tabs, which there are none of.
#define REQ(...) ((void)0)

// ---------------------------------------------------------------- threads.h
// One thread here: the lock does nothing.
struct guard_lock {
	explicit guard_lock(pthread_mutex_t *) {}
};

// ---------------------------------------------------------------- sound.h
#define SCBLOCKSIZE 512   // fldigi's sound-card block, in samples at 8 kHz

// ---------------------------------------------------------------- globals.h's mode table
// olivia.cxx reads mode_info[mode].sname for the status bar's mode name. fldigi's table holds every
// mode's modem, names and ADIF names; only the field read is kept, empty, and the name points here.
struct ShimModeInfo { const char *sname = ""; };
extern ShimModeInfo shim_mode_info[NUM_MODES];
#define mode_info shim_mode_info

// The waterfall is 0..IMAGE_WIDTH Hz (fldigi's default is 3000; 4000 here, the whole 8 kHz band).
extern int IMAGE_WIDTH;

// ---------------------------------------------------------------- fl_digi.h: the GUI
struct FTextBase { enum TEXT_ATTR { RECV, XMIT, CTRL, SKIP, ALTR, FSQ_TX, FSQ_DIR, FSQ_UND, NATTR }; };
enum status_timeout { STATUS_CLEAR, STATUS_DIM, STATUS_NUM };
struct Digiscope {
	enum scope_mode { SCOPE, PHASE, PHASE1, PHASE2, PHASE3, RTTY, XHAIRS, WWV, DOMDATA, DOMWF, BLANK };
};

void put_rx_char(unsigned int data, int style = FTextBase::RECV);
void put_echo_char(unsigned int data, int style = FTextBase::XMIT);
void put_Status1(const char *msg, double timeout = 0.0, status_timeout action = STATUS_CLEAR);
void put_Status2(const char *msg, double timeout = 0.0, status_timeout action = STATUS_CLEAR);
void put_MODEstatus(const char *fmt, ...);
void set_scope_mode(Digiscope::scope_mode md);

#define GET_TX_CHAR_NODATA -1
#define GET_TX_CHAR_ETX -3
int get_tx_char();

// ---------------------------------------------------------------- waterfall.h
// The modems read the power at 1 Hz steps around the signal for their s/n figure (wf->Pwr). This
// keeps fldigi's numbers: an 8192-point FFT of the modem's 8 kHz audio, redone every 512 samples.
class waterfall {
public:
	waterfall();
	~waterfall();
	bool Reverse() const { return reverse_; }
	bool USB() const { return true; }
	int Carrier() const { return carrier_; }
	double Pwr(int i) const { return i > 0 && i < IMAGE_WIDTH ? pwr_[i] : 0.0; }

	// The shim's own
	void setReverse(bool r) { reverse_ = r; }
	void setCarrier(int hz) { carrier_ = hz; }
	void feed(const double *buf, int len);   // 8 kHz audio, as fldigi's sig_data()
	void clear();
private:
	enum { FFTLEN = 8192, BLOCK = 512 };
	bool reverse_ = false;
	int carrier_ = 1500;
	double *circ_;      // the last FFTLEN samples, oldest first
	int fill_ = 0;      // samples since the last FFT
	double *window_;
	double *pwr_;       // IMAGE_WIDTH + 1 values
	void compute();
};
extern waterfall *wf;

// ---------------------------------------------------------------- configuration.h, status.h
// Only the settings olivia.cxx and contestia.cxx read, with fldigi's defaults.
struct configuration {
	int oliviatones = 2;           // 2^(n+1) tones: 1: 4, 2: 8, 3: 16, 4: 32, 5: 64
	int oliviabw = 2;              // 125 * 2^n Hz: 0: 125, 1: 250, 2: 500, 3: 1000, 4: 2000
	int oliviasmargin = 8;         // the synchronizer's tuning margin, in FFT bins (half a tone)
	int oliviasinteg = 4;          // the synchronizer's integration, in FEC blocks
	bool olivia8bit = true;        // characters 128-255 sent as 127 then the character - 128
	bool olivia_start_tones = true;
	int contestiatones = 2;
	int contestiabw = 2;
	int contestiasmargin = 8;
	int contestiasinteg = 4;
	bool contestia8bit = true;
	bool contestia_start_tones = true;
	bool rx_lowercase = false;     // Contestia sends capitals; fldigi shows them as such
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
};
extern status progStatus;
