// Stand-ins for the parts of fldigi that its RTTY modem (third_party/fldigi/src/rtty/rtty.cxx,
// vendored unchanged) reaches for outside its DSP: the GUI (put_rx_char, the status bar, the
// scopes), the configuration and status globals (progdefaults, progStatus), the waterfall it
// measures the signal on (wf->powerDensity), and the hardware keyers it can drive (FSK on a serial
// line, flrig, nanoIO, Navigator, WinKeyer), which are left out.
//
// Every header rtty.cxx and rtty.h include that is not vendored (config.h, fl_digi.h, modem.h,
// waterfall.h, ...) is a one-line file in fldigi/ that includes this one. The base class modem is
// in fldigi/modem.h; the code behind all of it is fldigi_shim.cpp.
//
// Licence: GPL-3.0-or-later, as fldigi. Declarations follow fldigi 4.2.13's headers.
#pragma once

#include <cerrno>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <algorithm>
#include <string>
#include <sys/time.h>

#include "complex.h"
#include "globals.h"

// ---------------------------------------------------------------- config.h, debug.h, util.h
#define PKGDATADIR ""
#define BENCHMARK_MODE 0
#define LOG_INFO(...) ((void)0)
#define LOG_ERROR(...) ((void)0)
#ifndef CLAMP
#define CLAMP(x, low, high) (((x) > (high)) ? (high) : (((x) < (low)) ? (low) : (x)))
#endif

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
void put_MODEstatus(trx_mode mode);
void set_scope_mode(Digiscope::scope_mode md);
void set_scope(double *data, int len, bool autoscale = true);
void set_zdata(cmplx *, int);

#define GET_TX_CHAR_NODATA -1
#define GET_TX_CHAR_ETX -3
int get_tx_char();
void start_deadman();
void stop_deadman();

// trx.h
extern bool bHistory;
extern bool bHighSpeed;

// Viewer.h: fldigi's multi-channel signal browser window, never shown here.
struct ViewerWindow { bool visible() const { return false; } };
extern ViewerWindow *dlgViewer;

// ---------------------------------------------------------------- waterfall.h
// The modem asks the waterfall for the power around a frequency (Metric(), the squelch, and the
// signal search). This one keeps fldigi's numbers: an 8192-point FFT of the modem's 8 kHz audio,
// redone every 512 samples, with pwr[] at 1 Hz steps.
class waterfall {
public:
	waterfall();
	~waterfall();
	bool Reverse() const { return reverse_; }
	bool USB() const { return true; }
	int Carrier() const { return carrier_; }
	void redraw_marker() {}
	double powerDensity(double f0, double bw);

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
// Only the settings rtty.cxx reads, with fldigi's defaults.
struct configuration {
	int rtty_shift = 3;            // index into rtty::SHIFT (3: 170 Hz); -1: rtty_custom_shift
	double rtty_custom_shift = 450;
	int rtty_baud = 1;             // index into rtty::BAUD (1: 45.45)
	int rtty_bits = 0;             // index into rtty::BITS (0: 5, Baudot)
	int rtty_parity = 0;           // none
	int rtty_stop = 1;             // 1.5 stop bits
	int rtty_cwi = 0;              // decode both tones
	int rtty_afcspeed = 1;         // normal
	bool rtty_autocrlf = true;
	int rtty_autocount = 72;
	bool rtty_crcrlf = false;
	int rtty_demodulator = 2;
	double RTTY_BW = 68.0;
	double RTTYsweetspot = 1500;
	bool StartAtSweetSpot = false;
	int TTY_LTRS = 2;
	bool UOSrx = true;
	bool UOStx = true;
	bool ITA2 = false;
	bool rx_lowercase = false;
	bool PreferXhairScope = false;
	bool true_scope = false;
	bool PseudoFSK = false;
	bool report_when_visible = false;
	bool SynopAdifDecoding = false;
	bool SynopKmlDecoding = false;
	bool SynopInterleaved = false;
	// keyers, all off
	bool useFSK = false;
	bool softRTTY = false;
	bool fsk_shares_port = false;
	std::string fsk_port;
	bool fsk_shift_on_space = false;
	bool fsk_reverse = false;
	bool fsk_on_dtr = false;
	bool use_FLRIG_FSK = false;
	double flrig_fsk_baud = 45.45;
	double flrig_fsk_stopbits = 1.5;
	int flrig_fsk_idles = 0;
	// modem.cxx
	int LowFreqCutoff = 0;
	int HighFreqCutoff = 4000;
	double TxOffset = 0;
};
extern configuration progdefaults;

struct status {
	double sldrSquelchValue = 5.0;
	bool sqlonoff = true;
	bool afconoff = true;
	bool shaped_rtty = true;
	bool rtty_filter_changed = false;
	bool show_channels = false;
	int carrier = 0;
	bool nanoFSK_online = false;
	bool WK_online = false;
	bool WKFSK_mode = false;
	int WKFSK_baud = 0;
	int WKFSK_stopbits = 0;
};
extern status progStatus;

// ---------------------------------------------------------------- serial.h, fsk.h, keyers
class Cserial {};
extern Cserial rigio;

class FSK {
public:
	FSK() {}
	~FSK() {}
	bool open_port(std::string) { return false; }
	void fsk_shares_port(Cserial *) {}
	bool sending() { return false; }
	void append(const char) {}
	void shift_on_space(bool) {}
	void dtr(bool) {}
	void rts(bool) {}
	void reverse(bool) {}
};

void flrig_fskio_send_text(std::string s);
void flrig_get_idles();
void flrig_get_stopbits();
void flrig_get_baud();
void nano_send_char(int c);
extern bool use_Nav;
void Nav_send_char(int c);
void WKFSK_send_char(int ch);
int nano_sleep(const struct timespec *req, struct timespec *rem);

// ---------------------------------------------------------------- synop.h: weather reports, off
class synop_callback {
public:
	virtual ~synop_callback() {}
	virtual bool interleaved(void) const { return true; }
	virtual void print(const char *str, size_t nb, bool) const = 0;
	virtual bool log_adif(void) const = 0;
	virtual bool log_kml(void) const = 0;
};

class synop {
public:
	static const synop_callback *ptr_callback;
	template <class Callback>
	static void setup()
	{
		static const Callback cstCall = Callback();
		ptr_callback = &cstCall;
	}
	static synop *instance();
	virtual ~synop() {}
	virtual void init() {}
	virtual void cleanup() {}
	virtual void add(char) {}
	virtual void flush(bool) {}
	virtual bool enabled(void) const { return false; }
};

struct SynopDB {
	static bool Init(const std::string &) { return true; }
};

// ---------------------------------------------------------------- view_rtty.h
// fldigi's multi-channel RTTY browser: not used, so a do-nothing one.
class view_rtty {
public:
	view_rtty(trx_mode) {}
	int rx_process(const double *, int) { return 0; }
	void restart() {}
	void clear() {}
	void clearch(int) {}
	int get_freq(int) { return 0; }
};
