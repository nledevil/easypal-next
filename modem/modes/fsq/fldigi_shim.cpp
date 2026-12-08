// The code behind fldigi_shim.h and fldigi/modem.h: fldigi's modem base class, globals and GUI
// calls, as much as its FSQ and IFKP modems need, with what they say collected for the core
// (shim_io.h).
//
// Licence: GPL-3.0-or-later, as fldigi. modem::set_freq follows fldigi 4.2.13 (src/trx/modem.cxx).
#include "fldigi/modem.h"
#include "shim_io.h"

namespace shim {
std::string rxText;
std::vector<Event> events;
double metric = 0;
std::deque<int> txQueue;
bool txIdle = false;
std::vector<double> txOut;
size_t txBase = 0;
std::vector<size_t> txTaken;

std::string latin1(int ch)
{
	ch &= 0xFF;
	if (ch == '\n') return "\n";
	if (ch < 32 || ch == 127 || (ch >= 128 && ch < 160)) return "";
	if (ch < 128) return std::string(1, (char)ch);
	std::string s;
	s += (char)(0xC0 | (ch >> 6));
	s += (char)(0x80 | (ch & 0x3F));
	return s;
}
}

configuration progdefaults;
status progStatus;
state_t trx_state = STATE_RX;
modem *active_modem = nullptr;
modem *fsq_modem = nullptr;
modem *ifkp_modem = nullptr;
std::string TempDir = "/tmp/";
std::string AvatarDir;

static ShimWidget selcal{1}, offWidget;
ShimWidget *btn_SELCAL = &selcal;
ShimWidget *test_signal_window = &offWidget;
ShimWidget *btnOffsetOn = &offWidget;
ShimWidget *ctrl_freq_offset = &offWidget;
static FTextTX txBox;
FTextTX *TransmitText = &txBox;
FTextTX *fsq_tx_text = &txBox;

// ---------------------------------------------------------------- time
void MilliSleep(long) {}
unsigned long secs() { return (unsigned long)time(nullptr); }
static const char *utc(const char *fmt)
{
	static char buf[4][32];
	static int n = 0;
	char *b = buf[n++ & 3];
	time_t t = time(nullptr);
	struct tm tm;
	gmtime_r(&t, &tm);
	strftime(b, 32, fmt, &tm);
	return b;
}
const char *zdate() { return utc("%Y%m%d"); }
const char *ztime() { return utc("%H%M%S"); }
const char *zshowtime() { return utc("%H:%M:%S"); }

// ---------------------------------------------------------------- re.h
fre_t::fre_t(const char *pattern, int cflags) { ok_ = regcomp(&preg_, pattern, cflags | REG_NOSUB) == 0; }
fre_t::~fre_t() { if (ok_) regfree(&preg_); }
bool fre_t::match(const char *str, int eflags) { return ok_ && regexec(&preg_, str, 0, nullptr, eflags) == 0; }

// ---------------------------------------------------------------- FLTK
const char *fl_filename_name(const char *name)
{
	const char *p = strrchr(name, '/');
	return p ? p + 1 : name;
}

int fl_utf8froma(char *dst, unsigned dstlen, const char *src, unsigned srclen)
{
	std::string s;
	for (unsigned i = 0; i < srclen; i++) s += shim::latin1((unsigned char)src[i]);
	unsigned n = std::min<unsigned>(s.size(), dstlen);
	memcpy(dst, s.data(), n);
	if (n < dstlen) dst[n] = 0;
	return (int)s.size();
}

// fsq::reply() hands its answer to the GUI thread with Fl::awake(fsq_xmt_mt, copy), to go into
// fldigi's transmit queue; here the answer was already taken from its "SEND: " queue line
// (write_fsq_que), and the copy is freed. Nothing else is queued.
void fsq_xmt_mt(void *cs);
int Fl::awake(Fl_Awake_Handler *cb, void *arg)
{
	if (cb == fsq_xmt_mt && arg) delete[] (char *)arg;
	return 0;
}

// ---------------------------------------------------------------- the GUI
// IFKP prints each character with put_rx_char; FSQ prints all it hears in its monitor pane and
// the directed messages for us in its receive pane.
void put_rx_char(unsigned int data, int) { shim::rxText += shim::latin1((int)data); }
void put_echo_char(unsigned int, int) {}
void put_MODEstatus(const char *, ...) {}
void put_freq(double) {}
void start_deadman() {}
void stop_deadman() {}
void start_tx() {}

void display_fsq_mon_text(std::string text, int style)
{
	// The monitor: what is heard (RECV), one character's text at a time from fsq_ascii, with a
	// control character's name ("<BS>") left out; not what is sent, fldigi's control marks or its
	// notes.
	if (style != FTextBase::RECV) return;
	if (text.size() > 1 && text[0] == '<') return;
	shim::rxText += text;
}
void display_fsq_rx_text(std::string text, int style)
{
	if (style == FTextBase::FSQ_DIR) shim::events.push_back({ "dir", text, "" });
}
void write_fsq_que(std::string s)
{
	static const std::string send = "SEND: ", delayed = "DELAYED SEND: ";
	if (s.compare(0, send.size(), send) == 0) shim::events.push_back({ "reply", s.substr(send.size()), "" });
	else if (s.compare(0, delayed.size(), delayed) == 0) shim::events.push_back({ "delayed", s.substr(delayed.size()), "" });
}
void fsq_que_clear() {}
void add_to_heard_list(std::string call, std::string db) { shim::events.push_back({ "heard", call, db }); }
std::string heard_list() { return ""; }
void age_heard_list() {}
void enableSELCAL() {}
void close_fsqMonitor() {}
void show_notifier(notify_dialog *) {}

int get_tx_char()
{
	if (shim::txQueue.empty()) return shim::txIdle ? 0 : GET_TX_CHAR_ETX;   // 0: the modem's idle
	int c = shim::txQueue.front();
	shim::txQueue.pop_front();
	shim::txTaken.push_back(shim::txBase + shim::txOut.size());
	return c;
}

// ---------------------------------------------------------------- modem
static waterfall theWaterfall;
waterfall *wf = &theWaterfall;

modem::modem()
	: frequency(1500), tx_frequency(1500), mode(MODE_FSQ), stopflag(false), fragmentsize(512),
	  samplerate(8000), reverse(false), bandwidth(0), metric(0), cap(CAP_RX | CAP_TX), fsq_tx_image(false)
{
}

void modem::init() { stopflag = false; }

int modem::tx_process() { return 0; }

void modem::set_freq(double freq)
{
	frequency = CLAMP(freq, progdefaults.LowFreqCutoff + bandwidth / 2,
		progdefaults.HighFreqCutoff - bandwidth / 2);
	tx_frequency = frequency;
}

void modem::display_metric(double m)
{
	set_metric(m);
	shim::metric = m;
}

void modem::ModulateXmtr(double *buffer, int len)
{
	shim::txOut.insert(shim::txOut.end(), buffer, buffer + len);
}
