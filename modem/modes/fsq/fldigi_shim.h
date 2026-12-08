// Stand-ins for the parts of fldigi that its FSQ and IFKP modems (third_party/fldigi/src/fsq/fsq.cxx
// and src/ifkp/ifkp.cxx, vendored unchanged) reach for outside their DSP and their FSQCALL parser:
// fldigi's GUI (the FSQ receive and monitor panes, the heard list, the SELCAL button, the transmit
// queue box, the notifier, the status bar), the configuration and status globals (progdefaults,
// progStatus), the waterfall's carrier, the transmit state, the GUI thread's request queue (REQ,
// which here runs the request at once), FLTK's timers and awake calls, the sounder's thread, the
// regular expression class and the logger. FSQ's and IFKP's picture windows: fldigi/fsq-pic.cxx and
// fldigi/ifkp-pic.cxx stand in for the files fsq.cxx and ifkp.cxx include, their windows picture
// buffers the core reads (and fldigi/bitmaps.cxx for the S/N meter's bitmaps).
//
// Every header fsq.cxx, ifkp.cxx and their .h files include that is not vendored (config.h,
// fl_digi.h, modem.h, re.h, trx.h, picture.h, FL/...) is a one-line file in fldigi/ that includes
// this one. The base class modem is in fldigi/modem.h; the code behind all of it is
// fldigi_shim.cpp, which hands what the modems say to the core through shim_io.h.
//
// Licence: GPL-3.0-or-later, as fldigi. Declarations follow fldigi 4.2.13's headers.
#pragma once

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <algorithm>
#include <functional>
#include <string>
#include <utility>
#include <vector>
#include <pthread.h>
#include <regex.h>
#include <sys/time.h>

#include "complex.h"
#include "globals.h"

// ---------------------------------------------------------------- config.h, debug.h, gettext.h
#define PACKAGE_VERSION "4.2.13"
#define LOG_INFO(...) ((void)0)
#define LOG_DEBUG(...) ((void)0)
#define LOG_ERROR(...) ((void)0)
#define LOG_WARN(...) ((void)0)
#define LOG_VERBOSE(...) ((void)0)
#define _(s) (s)
#ifndef CLAMP
#define CLAMP(x, low, high) (((x) > (high)) ? (high) : (((x) < (low)) ? (low) : (x)))
#endif

// ---------------------------------------------------------------- qrunner.h
// fldigi queues GUI requests for its main thread; here they run at once (the modems run on the
// core's thread, which is the only one).
template <class F, class... A> inline void shim_req(F &&f, A &&...a) { std::invoke(std::forward<F>(f), std::forward<A>(a)...); }
#define REQ(...) shim_req(__VA_ARGS__)

// ---------------------------------------------------------------- threads.h, timeops.h
// The sounder's thread (fsq.cxx's SOUNDER_loop) is never started: the sounder is off (as in
// fldigi by default), and the web page has no threads to give it.
struct guard_lock {
	explicit guard_lock(pthread_mutex_t *) {}
};
#define SET_THREAD_ID(x) ((void)0)
#define SET_THREAD_CANCEL() ((void)0)
#define FSQ_SOUNDER_TID 0
#define pthread_create(t, a, f, arg) ((void)(f), 0)
#define pthread_join(t, r) (0)
void MilliSleep(long ms);
unsigned long secs();
const char *zdate();
const char *ztime();
const char *zshowtime();

// ---------------------------------------------------------------- re.h
// fldigi's fre_t: a POSIX extended regular expression, matched against a whole string.
class fre_t {
public:
	fre_t(const char *pattern, int cflags = 0);
	~fre_t();
	bool match(const char *str, int eflags = 0);
private:
	regex_t preg_;
	bool ok_;
};

// ---------------------------------------------------------------- FL/filename.H, FL/fl_utf8.h, Fl
const char *fl_filename_name(const char *name);
int fl_utf8froma(char *dst, unsigned dstlen, const char *src, unsigned srclen);

typedef void (Fl_Timeout_Handler)(void *);
typedef void (Fl_Awake_Handler)(void *);
class Fl_Widget;
struct Fl {
	static void awake() {}
	static int awake(Fl_Awake_Handler *cb, void *arg = nullptr);
	static void add_timeout(double, Fl_Timeout_Handler *, void * = nullptr) {}
	static void repeat_timeout(double, Fl_Timeout_Handler *, void * = nullptr) {}
	static void remove_timeout(Fl_Timeout_Handler *, void * = nullptr) {}
};

class Fl_Shared_Image {
public:
	static Fl_Shared_Image *get(const char *, int = 0, int = 0) { return nullptr; }
	void reload() {}
	int count() const { return 0; }
	void release() {}
	const char *const *data() const { return nullptr; }
	int d() const { return 0; }
};

// FLTK widgets the modems touch: buttons, counters and windows that are never there or never
// shown. value() 0 and visible() false unless set.
struct ShimWidget {
	int value_ = 0;
	int value() const { return value_; }
	bool visible() const { return false; }
	void hide() {}
	void show() {}
	int x() const { return 0; }
	int y() const { return 0; }
	int w() const { return 59; }
	int h() const { return 74; }
	void add(void *) {}
};
typedef ShimWidget Fl_Group;
// ---------------------------------------------------------------- picture.h
// fldigi's picture widget, as a buffer: W x H pixels, three bytes each (RGB), set a byte at a time
// by its position (pixel()), as THOR's shim has it. FSQ's and IFKP's receive windows
// (fldigi/fsq-pic.cxx, fldigi/ifkp-pic.cxx) fill the one shimRxPicture() (one modem receives at a
// time); the core reads it. IFKP's own avatar box is one too (made with a place, never drawn).
class picture {
public:
	picture() {}
	picture(int, int, int, int) {}
	void size(int W, int H);           // a new picture: cleared, and active (being received)
	void clear();
	void pixel(unsigned char data, int pos);
	void finish();                     // received to its end
	int w() const { return width; }
	int h() const { return height; }
	void video(unsigned char *, int) {}
	void noslant() {}
	void callback(void (*)(Fl_Widget *, void *)) {}
	void tooltip(const char *) {}
	void show() {}
	// The shim's own, for the core
	int width = 0, height = 0;
	std::vector<unsigned char> rgb;    // width * height * 3
	int extent = 0;                    // bytes set: the highest position + 1
	int serial = 0;                    // pictures started (size() calls)
	bool active = false;               // being received
	bool done = false;                 // received to its end
	bool cut = false;                  // the receiver was reset before its end
	bool color = true;                 // sent in colour (from its header)
	bool avatar = false;               // IFKP's avatar ("pic%A"), not a picture
};
picture *shimRxPicture();

// The picture stand-ins' own (fldigi/fsq-pic.cxx, fldigi/ifkp-pic.cxx), for the core:
// the receiver whose pictures they are (its counters, to line a picture up), and the picture to
// send (RGB, three bytes a pixel, w x h): it returns the header letter fldigi's size choice gives
// for that size and colour, or 0 if fldigi doesn't offer it in that mode. With it, fsq's
// fsq_send_image() and ifkp's ifkp_send_image() send it, as fldigi's Xmt buttons do.
class modem;
void fsqPicSetReceiver(modem *m);
char fsqPicSetImage(const unsigned char *rgb, int w, int h, bool color);
void ifkpPicSetReceiver(modem *m);
char ifkpPicSetImage(const unsigned char *rgb, int w, int h, bool color);
// Our avatar (59 x 74, RGB) to send, as fldigi's avatar box does (m_ifkp_send_avatar loads it from
// a file: here the core gives it).
void ifkpPicSetAvatar(const unsigned char *rgb);
struct FSEL {
	static const char *select(const char *, const char *, const char * = nullptr) { return nullptr; }
};

// ---------------------------------------------------------------- ascii.h
#define SOH 0x01
#define EOT 0x04

// ---------------------------------------------------------------- trx.h, main.h
extern state_t trx_state;   // state_t is in globals.h
void start_tx();
class modem;
extern modem *active_modem;
extern modem *fsq_modem;
extern modem *ifkp_modem;
extern std::string TempDir;      // where FSQ's '#' messages are saved
extern std::string AvatarDir;

// ---------------------------------------------------------------- fl_digi.h: the GUI
struct FTextBase { enum TEXT_ATTR { RECV, XMIT, CTRL, SKIP, ALTR, FSQ_TX, FSQ_DIR, FSQ_UND, NATTR }; };
enum status_timeout { STATUS_CLEAR, STATUS_DIM, STATUS_NUM };

void put_rx_char(unsigned int data, int style = FTextBase::RECV);
void put_echo_char(unsigned int data, int style = FTextBase::XMIT);
void put_MODEstatus(const char *fmt, ...);
void put_freq(double f);
void start_deadman();
void stop_deadman();

#define GET_TX_CHAR_NODATA -1
#define GET_TX_CHAR_ETX -3
int get_tx_char();

// FSQ's panes and lists (fl_digi.cxx)
void display_fsq_rx_text(std::string text, int style = FTextBase::FSQ_DIR);
void display_fsq_mon_text(std::string text, int style = FTextBase::RECV);
void write_fsq_que(std::string s);
void fsq_xmt(std::string s);
void fsq_que_clear();
void add_to_heard_list(std::string call, std::string db);
std::string heard_list();
void age_heard_list();
void enableSELCAL();
void close_fsqMonitor();
extern ShimWidget *btn_SELCAL;   // awake (1): FSQ answers its directed triggers

// the FSQ transmit-text box
struct FTextTX {
	void clear() {}
	void addstr(std::string) {}
	int nextChar() { return -1; }
};
extern FTextTX *TransmitText;
extern FTextTX *fsq_tx_text;

// fldigi's notifier (FSQ's '|' alert)
struct notify_dialog {
	void notify(const char *, double) {}
};
void show_notifier(notify_dialog *);

// test_signal.h: the test-signal window's frequency offset, never shown
extern ShimWidget *test_signal_window;
extern ShimWidget *btnOffsetOn;
extern ShimWidget *ctrl_freq_offset;

// ---------------------------------------------------------------- waterfall.h
class waterfall {
public:
	bool Reverse() const { return false; }
	bool USB() const { return true; }
	int Carrier() const { return carrier_; }
	void setCarrier(int hz) { carrier_ = hz; }
private:
	int carrier_ = 1500;
};
extern waterfall *wf;

// ---------------------------------------------------------------- configuration.h, status.h
// Only the settings fsq.cxx and ifkp.cxx read, with fldigi's defaults, except: the heard and
// audit log files are off (the page keeps its own heard list), and FSQ is in directed mode
// (FSQCALL), as fldigi's FSQ panel is used.
struct configuration {
	std::string myCall;
	std::string myQth;              // FSQ's '@' answer: the page puts the grid square here
	std::string operCall;
	// FSQ
	int fsq_movavg = 4;
	double fsq_img_filter = 2;
	double fsqbaud = 4.5;
	int fsqhits = 3;
	bool fsq_directed = true;       // fldigi's default is false; FSQCALL's directed mode is what FSQ is used for
	bool fsq_show_monitor = false;
	bool fsq_fastavg = true;
	std::string fsqQTCtext = "cq cq cq de nocall";
	int fsq_heard_aging = 0;
	int fsq_sounder = 0;
	bool fsq_lowercase = false;
	int fsq_time_out = 6;
	int fsq_notify_time_out = 10;
	bool fsq_enable_heard_log = false;
	std::string fsq_heard_log = "fsq_heard_log.txt";
	bool fsq_enable_audit_log = false;
	std::string fsq_audit_log = "fsq_audit_log.txt";
	bool add_fsq_msg_dt = true;
	bool always_append = true;
	// IFKP
	int ifkp_baud = 1;
	bool ifkp_enable_heard_log = false;
	std::string ifkp_heard_log = "ifkp_heard_log.txt";
	bool ifkp_enable_audit_log = false;
	std::string ifkp_audit_log = "ifkp_audit_log.txt";
	bool ifkp_lowercase = true;
	bool ifkp_lowercase_call = true;
	bool ifkp_freqlock = true;
	std::string ifkp_avatar_image_file;
	bool StartAtSweetSpot = false;
	double PSKsweetspot = 1000;
	// modem.cxx
	int LowFreqCutoff = 0;
	int HighFreqCutoff = 4000;
};
extern configuration progdefaults;

struct status {
	double sldrSquelchValue = 5.0;
	bool sqlonoff = true;
	bool fsq_rx_abort = false;
	bool ifkp_rx_abort = false;
};
extern status progStatus;
