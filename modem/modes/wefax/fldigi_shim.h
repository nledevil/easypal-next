// Stand-ins for the parts of fldigi that its weather fax and NAVTEX modems
// (third_party/fldigi/src/wefax/wefax.cxx and src/navtex/navtex.cxx, vendored unchanged) reach for
// outside their DSP: the GUI (put_rx_char, the status bar, the scope, the request queue to the GUI
// thread), the configuration and status globals (progdefaults, progStatus), the waterfall (its
// power at 1 Hz steps, which both modems measure their signal with, and the dial frequency), the
// logbook and KML server they can write to, NAVTEX's station list, fldigi's string helpers, its
// logger and its thread primitives. The fax picture window (wefax-pic.cxx and wefax_map.cxx, FLTK)
// is replaced by wefax_pic.cpp here (declared in fldigi/wefax-pic.h).
//
// Every header wefax.cxx, navtex.cxx and their .h files include that is not vendored (config.h,
// configuration.h, fl_digi.h, modem.h, logbook.h, coordinate.h, kmlserver.h, FL/fl_ask.H...) is a
// small file in fldigi/ that includes this one. The base class modem is in fldigi/modem.h; the
// code behind all of it is fldigi_shim.cpp.
//
// Licence: GPL-3.0-or-later, as fldigi. Declarations follow fldigi 4.2.13's headers.
#pragma once

#include <cassert>
#include <climits>
#include <cmath>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <algorithm>
#include <ctime>
#include <istream>
#include <iterator>
#include <ostream>
#include <sstream>
#include <string>
#include <utility>
#include <pthread.h>
#include <unistd.h>

#include "complex.h"
#include "globals.h"

// ---------------------------------------------------------------- config.h
#define PACKAGE_VERSION "4.2.13"
#define BENCHMARK_MODE 0
#define HAVE_CLOCK_GETTIME 1   // wefax.cxx's clock for its lost-samples check (which only logs)
#ifndef CLAMP
#define CLAMP(x, low, high) (((x) > (high)) ? (high) : (((x) < (low)) ? (low) : (x)))
#endif

// ---------------------------------------------------------------- gettext.h
#define _(s) (s)

// ---------------------------------------------------------------- debug.h: the logger, silent
#define LOG_FILE_SOURCE(...)
#ifdef SHIM_LOG   // a native debugging build (EXTRA_FLAGS=-DSHIM_LOG): fldigi's log on stderr
#define LOG_VERBOSE(...) (fprintf(stderr, __VA_ARGS__), fputc('\n', stderr))
#define LOG_INFO(...) (fprintf(stderr, __VA_ARGS__), fputc('\n', stderr))
#define LOG_DEBUG(...) (fprintf(stderr, __VA_ARGS__), fputc('\n', stderr))
#else
#define LOG_VERBOSE(...) ((void)0)
#define LOG_INFO(...) ((void)0)
#define LOG_DEBUG(...) ((void)0)
#endif
#define LOG_WARN(...) ((void)0)
#define LOG_ERROR(...) ((void)0)
#define LOG_PERROR(...) ((void)0)

// ---------------------------------------------------------------- qrunner.h
// fldigi queues GUI calls for its main thread; here there is one thread, and the picture "window"
// (wefax_pic.cpp) is plain code, so a request is a call.
#define REQ(f, ...) (f)(__VA_ARGS__)
#define REQ_FLUSH(...) ((void)0)
#define GET_THREAD_ID() 0
#define ENSURE_THREAD(...) ((void)0)

// ---------------------------------------------------------------- threads.h
// One thread here: locks do nothing, and nothing ever waits.
struct guard_lock {
	explicit guard_lock(pthread_mutex_t *) {}
};
class syncobj {
	pthread_mutex_t m_;
public:
	syncobj() { pthread_mutex_init(&m_, nullptr); }
	~syncobj() { pthread_mutex_destroy(&m_); }
	pthread_mutex_t *mtxp() { return &m_; }
	bool wait(double) { return false; }   // XML-RPC's waits: nobody calls them here
	void signal() {}
};

// ---------------------------------------------------------------- strutil.h
std::string strformat(const char *fmt, ...);
std::string strreplace(const std::string &s, const std::string &from, const std::string &to);
std::string ucasestr(const std::string &s);
size_t levenshtein(const std::string &a, const std::string &b);
// Reads up to the delimiter into the value (or skips that field), as fldigi's strutil.h.
bool read_until_delim(char delim, std::istream &is);
bool read_until_delim(char delim, std::istream &is, std::string &out);
bool read_until_delim(char delim, std::istream &is, double &out);
bool read_until_delim(char delim, std::istream &is, char &out);

// ---------------------------------------------------------------- globals.h's mode table
// fldigi's table holds every mode's modem and names; wefax.cxx and navtex.cxx read a mode's name
// (the picture window's title) and ADIF name (for the logbook). Only those two are kept here,
// for the four modes of this build, and the name points here.
struct ShimModeInfo { const char *name = ""; const char *adif_name = ""; };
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
void put_status(const char *msg, double timeout = 0.0, status_timeout action = STATUS_CLEAR);
void put_Status1(const char *msg, double timeout = 0.0, status_timeout action = STATUS_CLEAR);
void put_Status2(const char *msg, double timeout = 0.0, status_timeout action = STATUS_CLEAR);
void put_MODEstatus(trx_mode mode);
void set_scope_mode(Digiscope::scope_mode md);
void activate_wefax_image_item(bool);   // the menu item of the fax windows

#define GET_TX_CHAR_NODATA -1
#define GET_TX_CHAR_ETX -3
int get_tx_char();   // receive only: there is never anything to send
void start_tx();

// ---------------------------------------------------------------- waterfall.h
// Both modems measure their signal on the waterfall: the power at 1 Hz steps (powerDensity), and
// where it is strongest for their AFC (powerDensityMaximum). This keeps fldigi's numbers: an
// 8192-point FFT (Blackman window) of the audio at 8 kHz, redone every 512 samples
// (src/waterfall/waterfall.cxx). rfcarrier() is the dial frequency (the saved fax's name, the log).
class waterfall {
public:
	waterfall();
	~waterfall();
	bool Reverse() const { return reverse_; }
	bool USB() const { return true; }
	int Carrier() const { return carrier_; }
	unsigned long long rfcarrier() const { return rfcarrier_; }
	double Pwr(int i) const { return i > 0 && i < IMAGE_WIDTH ? pwr_[i] : 0.0; }
	double powerDensity(double f0, double bw);
	double powerDensityMaximum(int bw_nb, const int (*bw)[2]) const;

	// The shim's own
	void setReverse(bool r) { reverse_ = r; }
	void setCarrier(int hz) { carrier_ = hz; }
	void setRfCarrier(unsigned long long hz) { rfcarrier_ = hz; }
	void feed(const double *buf, int len);   // 8 kHz audio, as fldigi's sig_data()
	void clear();
	long long frames() const { return frames_; }   // spectra computed so far (navtex_afc.cpp's average)
private:
	enum { FFTLEN = 8192, BLOCK = 512 };
	bool reverse_ = false;
	int carrier_ = 1000;
	unsigned long long rfcarrier_ = 0;
	double *circ_;      // the last FFTLEN samples, oldest first
	int fill_ = 0;      // samples since the last FFT
	long long frames_ = 0;
	double *window_;
	double *pwr_;       // IMAGE_WIDTH + 1 values
	void compute();
};
extern waterfall *wf;

// ---------------------------------------------------------------- configuration.h, status.h
// Only the settings wefax.cxx and navtex.cxx read, with fldigi's defaults.
struct configuration {
	// weather fax
	int WEFAX_Shift = 800;              // Hz, black to white (DWD sends 850)
	int WEFAX_Center = 1900;            // Hz, the carrier (black 1500, white 2300)
	int WEFAX_MaxRows = 4000;           // a picture is saved and the next begins after this many rows
	double wefax_correlation = 0.05;    // the line-to-line correlation under which a picture ends
	int wefax_correlation_rows = 15;    // the rows the correlation is averaged over
	int wefax_filter = 0;               // 0 narrow, 1 medium, 2 wide
	int wefax_lpm_576 = 1;              // index into all_lpm_values: 240, 120, 90, 60 lines a minute
	int wefax_lpm_288 = 3;
	bool WEFAX_AdifLog = false;
	// wefax-pic.cxx's (wefax_pic.cpp here)
	double wefax_slant = 0.0;           // percent: the picture's lines are this much longer than nominal
	bool wefax_autocenter = true;       // find the picture's margin and move it to the left edge
	int wefax_auto_after = 30;          // from this row
	int wefax_align_stop = 500;         // up to this row
	int wefax_align_rows = 10;          // every this many rows
	// NAVTEX
	bool NVTX_AdifLog = true;           // on here: the logbook entry is how a message reaches the page (QsoHelper)
	bool NVTX_KmlLog = false;
	int NVTX_MinSizLoggedMsg = 0;
	bool ITA2 = false;                  // figures case: ITA2's rather than US TTY's
	std::string myLocator;              // empty: NAVTEX's station list is not searched
	// modem.cxx
	int LowFreqCutoff = 0;
	int HighFreqCutoff = 4000;
	double TxOffset = 0;
	bool changed = false;
};
extern configuration progdefaults;

struct status {
	bool afconoff = true;
	double sldrSquelchValue = 5.0;
	bool sqlonoff = true;
	int carrier = 0;
};
extern status progStatus;

// ---------------------------------------------------------------- logbook.h
// wefax.cxx keeps a QSO record of each fax (ADIF logging, off by default: WEFAX_AdifLog) and
// navtex.cxx logs each message through QsoHelper. The record is kept, the logbook is not written;
// NAVTEX's QsoHelper hands the message to the core instead (fldigi_shim.cpp).
enum ADIF_FIELD_POS { CALL, NAME, TX_PWR, ADIF_MODE, NOTES, QTH, COUNTRY, GRIDSQUARE, XCHG1, SRX, NUMFIELDS };
#define ADIF_EOL "\r\n"
class cQsoRec {
	std::string fields_[NUMFIELDS];
	unsigned long long freq_ = 0;
public:
	void putField(int n, const char *s) { if (n >= 0 && n < NUMFIELDS) fields_[n] = s ? s : ""; }
	void putField(int n, const std::string &s) { putField(n, s.c_str()); }
	const char *getField(int n) const { return n >= 0 && n < NUMFIELDS ? fields_[n].c_str() : ""; }
	void setDateTime(bool) {}
	void setFrequency(long long hz) { freq_ = (unsigned long long)hz; }
};
class cQsoDb {
public:
	void qsoNewRec(const cQsoRec *) {}
	void isdirty(int) {}
};
class cAdifIO {
public:
	void writeLog(const char *, cQsoDb *) {}
};
extern cQsoDb qsodb;
extern cAdifIO adifFile;
extern std::string logbook_filename;
void loadBrowser(bool);

class QsoHelper {
	cQsoRec rec_;
	trx_mode mode_;
public:
	explicit QsoHelper(trx_mode mode) : mode_(mode) {}
	~QsoHelper();   // fldigi saves the record; here it goes to the core (shim_io.h)
	void Push(ADIF_FIELD_POS pos, const std::string &value) { rec_.putField(pos, value); }
};

// ---------------------------------------------------------------- coordinate.h
// NAVTEX's station list (NAVTEX_Stations.csv) is read only to log a message's station with its
// position, which needs the operator's locator: progdefaults.myLocator is empty here, so these
// are never used beyond compiling.
class CoordinateT {
public:
	class Angle {
		double angle_ = 0;
		bool lon_ = false;
	public:
		double angle() const { return angle_; }
		bool is_lon() const { return lon_; }
		friend std::istream &operator>>(std::istream &is, Angle &a) { return is >> a.angle_; }
	};
	class Pair {
		Angle lat_, lon_;
	public:
		Pair() {}
		explicit Pair(const std::string &) {}
		Angle &latitude() { return lat_; }
		Angle &longitude() { return lon_; }
		const Angle &latitude() const { return lat_; }
		const Angle &longitude() const { return lon_; }
		double distance(const Pair &) const { return 0; }
		std::string locator() const { return ""; }
		friend std::ostream &operator<<(std::ostream &os, const Pair &) { return os; }
	};
};
bool read_until_delim(char delim, std::istream &is, CoordinateT::Angle &out);

// ---------------------------------------------------------------- record_loader.h
// The station list's loader: no file here.
template <class T>
class RecordLoader {
public:
	virtual ~RecordLoader() {}
	static T &InstCatalog() { static T inst; return inst; }
	int LoadAndRegister() { return 0; }
	std::pair<std::string, bool> storage_filename() const { return { "", false }; }
};

// ---------------------------------------------------------------- kmlserver.h
// Off here (NVTX_KmlLog).
class KmlServer {
public:
	struct CustomDataT {
		template <class V> void Push(const char *, const V &) {}
	};
	static KmlServer *GetInstance() { static KmlServer k; return &k; }
	template <class... A> void Broadcast(A &&...) {}
};

// ---------------------------------------------------------------- FL/fl_ask.H
void fl_alert(const char *fmt, ...);
