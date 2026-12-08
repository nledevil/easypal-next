// The definitions behind fldigi_gui.h and modem.h: fldigi's globals, with the GUI calls recorded
// in cwshim:: for cw_wasm.cpp.
#include "fldigi_gui.h"
#include "modem.h"
#include "cw_shim_state.h"

configuration progdefaults;
status progStatus;
static waterfall the_waterfall;
waterfall *wf = &the_waterfall;
modem *active_modem = nullptr;

static Fl_Widget_stub widgets[8];
Fl_Widget_stub *btn_cw_dtr_calibrate = &widgets[0], *cwio_test_result = &widgets[1],
	*out_CATkeying_compensation = &widgets[2], *out_CATkeying_test_result = &widgets[3],
	*cntCW_WPM = &widgets[4], *sldrCWxmtWPM = &widgets[5], *cntr_nanoCW_WPM = &widgets[6],
	*dlgViewer = &widgets[7];
bool bHighSpeed = false, bHistory = false;
Cserial rigio;
static PTT_stub ptt_stub;
PTT_stub *push2talk = &ptt_stub;
bool use_nanoIO = false;

namespace cwshim {
std::string rxText;
std::deque<int> txQueue;
double rxWpm = 0;
}

void put_rx_char(unsigned int data, int) { cwshim::rxText += (char)data; }
void put_echo_char(unsigned int, int) {}
void put_cwRcvWPM(double wpm) { cwshim::rxWpm = wpm; }
void put_MODEstatus(const char *, ...) {}
void set_CWwpm() {}
void set_scope_mode(Digiscope::scope_mode) {}
void set_scope(double *, int, bool) {}
void set_scope_xaxis_1(double) {}

int get_tx_char()
{
	if (cwshim::txQueue.empty()) return GET_TX_CHAR_NODATA;
	int c = cwshim::txQueue.front();
	cwshim::txQueue.pop_front();
	return c;
}

int nano_sleep(const struct timespec *, struct timespec *) { return 0; }
unsigned long zmsec() { return 0; }
void MilliSleep(long) {}

// ---------------------------------------------------------------- modem
double modem::frequency = 1500;
double modem::tx_frequency = 1500;
bool modem::freqlock = false;

modem::modem()
	: morse(new cMorse), mode(0), stopflag(false), fragmentsize(0), samplerate(8000),
	  reverse(false), bandwidth(0), cwTrack(true), metric(0), cap(0)
{
}

void modem::ModulateXmtr(double *buf, int len)
{
	if (txout) txout->insert(txout->end(), buf, buf + len);
}
