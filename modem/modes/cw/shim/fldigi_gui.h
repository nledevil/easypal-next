// Stand-ins for the parts of fldigi's application that its CW modem (cw.cxx, morse.cxx) reaches
// into: the settings (progdefaults, progStatus), the waterfall, the receive/transmit text panes,
// the scope, the GUI widgets of the calibration dialogs, and the hardware keying back ends
// (serial DTR/RTS lines, WinKeyer, nanoIO, CAT keying, GPIO). EasyPal Next only uses the sound-card
// modem, so the keying back ends are off and do nothing, and the GUI calls are recorded (received
// text, the speed heard, the signal metric) for cw_wasm.cpp to hand to JavaScript.
//
// Each fldigi header that cw.cxx includes and that is not vendored (configuration.h, fl_digi.h,
// waterfall.h, ...) is a one-line file in this folder that includes this one. The modem base class
// is in modem.h here (fldigi's src/include/modem.h is not used).
#pragma once

#include <cstdarg>
#include <cstdio>
#include <string>
#include <pthread.h>
#include <time.h>

// ---------------------------------------------------------------- settings (configuration.h)
// fldigi's defaults (src/include/configuration.h), apart from the ones marked.
struct configuration {
	// receive
	int    CWbandwidth = 150;
	int    CW_fillen = 2;           // FIR length 512
	double CWlower = 0.4, CWupper = 0.6;
	bool   CWtrack = true;
	bool   CWmfilt = false;
	bool   CWuseSOMdecoding = false;
	int    CWrange = 10;
	int    CWlowerlimit = 5, CWupperlimit = 50;
	int    cwrx_attack = 1, cwrx_decay = 1;
	double CWsweetspot = 1500;
	bool   StartAtSweetSpot = false; // fldigi: true; here the page sets the frequency
	int    CW_noise = '*';
	bool   rx_lowercase = false;
	// transmit
	double CWspeed = 18, defCWspeed = 24;
	double CWfarnsworth = 15;
	bool   CWusefarnsworth = false;
	double CWwordsworth = 15;
	bool   CWusewordsworth = false;
	double CWdash2dot = 3.0, CWweight = 0.0;
	double CWrisetime = 4.0;
	int    QSKshape = 0;            // raised cosine (Hanning)
	bool   QSK = false;
	double QSKfrequency = 2000, QSKamp = 0.8, QSKrisetime = 4.0;
	double CWpre = 4.0, CWpost = 4.0;
	double CWkeycomp = 0;
	double pretone = 0;
	int    CW_cal_speed = 20;
	// the Morse table (morse.cxx)
	bool   CW_use_paren = false;
	std::string CW_prosigns = "=~<>%+&{}";   // BT AA AS AR SK KN INT HM VE
	bool   CW_prosign_display = false;
	bool   CW_backslash = true, CW_apostrophe = true, CW_quote = true, CW_dollar_sign = true,
	       CW_open_paren = true, CW_close_paren = true, CW_colon = true, CW_semi_colon = true,
	       CW_underscore = true, CW_at_symbol = true, CW_exclamation = true;
	bool   A_umlaut = false, A_aelig = false, A_ring = false, C_cedilla = false, E_grave = false,
	       E_acute = false, O_acute = false, O_umlaut = false, O_slash = false, N_tilde = false,
	       U_umlaut = false, U_circ = false;
	// hardware keying: all off
	std::string CW_KEYLINE_serial_port_name;
	int    CW_KEYLINE = 0, PTT_KEYLINE = 0;
	bool   CW_KEYLINE_on_cat_port = false, CW_KEYLINE_on_ptt_port = false;
	int    use_FLRIGkeying = 0;
	bool   use_ELCTkeying = false, use_KNWDkeying = false, use_ICOMkeying = false, use_YAESUkeying = false;
	int    CATkeying_compensation = 0;
	bool   enable_gpio_cw = false;
	int    gpio_cw_line = -1;
	std::string gpio_cw_device;
	int    BaudRate(int) { return 9600; }
};
extern configuration progdefaults;

// status.h
struct status {
	bool   WK_online = false;
	double carrier = 0;
	bool   show_channels = false;
	bool   sqlonoff = false;
	double sldrSquelchValue = 0;
};
extern status progStatus;

// ---------------------------------------------------------------- the waterfall (waterfall.h)
class waterfall {
public:
	double carrier = 1500;
	bool   Reverse() const { return false; }
	bool   USB() const { return true; }
	int    Carrier() const { return (int)carrier; }
	void   Bandwidth(int) {}
};
extern waterfall *wf;

// ---------------------------------------------------------------- text panes and status (fl_digi.h)
struct FTextBase { enum TEXT_TYPE { RECV, XMIT, CTRL, SKIP, ALTR }; };
void put_rx_char(unsigned int data, int style = FTextBase::RECV);
void put_echo_char(unsigned int data, int style = FTextBase::XMIT);
void put_cwRcvWPM(double wpm);
void put_MODEstatus(const char *fmt, ...);
void set_CWwpm();

// the scope (digiscope.h)
struct Digiscope { enum scope_mode { MODE_NONE, SCOPE, PHASE, RTTY, XHAIRS, WWV, DOMWF, DOMDP, BLANK }; };
void set_scope_mode(Digiscope::scope_mode);
void set_scope(double *data, int len, bool autoscale = true);
void set_scope_xaxis_1(double y);

// GUI widgets that cw.cxx's calibration dialogs touch; never shown here.
struct Fl_Widget_stub {
	double v = 0;
	void   value(double x) { v = x; }
	void   value(int x) { v = x; }
	void   value(const char *) {}
	double value() const { return v; }
	void   redraw() {}
	bool   visible() const { return false; }
};
extern Fl_Widget_stub *btn_cw_dtr_calibrate, *cwio_test_result, *out_CATkeying_compensation,
	*out_CATkeying_test_result, *cntCW_WPM, *sldrCWxmtWPM, *cntr_nanoCW_WPM, *dlgViewer;
extern bool bHighSpeed, bHistory;
struct Fl {
	static void awake() {}
	static void awake(void (*)(void *), void * = 0) {}
};

// qrunner.h: REQ runs a GUI update on the GUI thread; there is no GUI.
#define REQ(...) ((void)0)

// debug.h
#define LOG_DEBUG(...) ((void)0)
#define LOG_INFO(...)  ((void)0)
#define LOG_ERROR(...) ((void)0)
#define LOG_WARN(...)  ((void)0)

// threads.h
enum { CWIO_TID };
#define SET_THREAD_ID(x) ((void)0)
class guard_lock {
public:
	explicit guard_lock(pthread_mutex_t *) {}
};

// timeops.h, misc
int nano_sleep(const struct timespec *req, struct timespec *rem);
unsigned long zmsec();
void MilliSleep(long msecs);

// ---------------------------------------------------------------- hardware keying, all off
class Cserial {
public:
	std::string dev;
	void Device(const std::string &d) { dev = d; }
	std::string Device() const { return dev; }
	void Baud(int) {}
	int  Baud() const { return 0; }
	void RTS(bool) {}
	bool RTS() const { return false; }
	void DTR(bool) {}
	bool DTR() const { return false; }
	void RTSptt(bool) {}
	void DTRptt(bool) {}
	void RestoreTIO(bool) {}
	bool RestoreTIO() const { return false; }
	void RTSCTS(bool) {}
	bool RTSCTS() const { return false; }
	void Stopbits(int) {}
	int  Stopbits() const { return 1; }
	bool OpenPort() { return false; }
	void ClosePort() {}
	void SetRTS(bool) {}
	void SetDTR(bool) {}
};
extern Cserial rigio;
struct PTT_stub { Cserial serPort; };
extern PTT_stub *push2talk;

extern bool use_nanoIO;
inline void set_nanoCW() {}
inline void set_nanoWPM(int) {}
inline void set_nano_dash2dot(double) {}
inline void nano_send_char(int) {}
inline int  WK_send_char(int) { return 0; }
inline void WK_set_wpm() {}
inline void WK_reset_timing() {}
inline void WK_set_comp() {}
inline void KYkeyer_send_char(int) {}
inline void set_KYkeyer() {}
inline void ICOMkeyer_send_char(int) {}
inline void set_ICOMkeyer() {}
inline void FTkeyer_send_char(int) {}
inline void set_FTkeyer() {}
inline void flrig_cwio_send_text(std::string) {}

// ---------------------------------------------------------------- the transmit text (fl_digi.h)
// get_tx_char() hands the keyer the next character to send.
#define GET_TX_CHAR_NODATA -1
#define GET_TX_CHAR_ETX    -3
int get_tx_char();
