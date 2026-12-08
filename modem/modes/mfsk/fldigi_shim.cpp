// The code behind fldigi_shim.h and fldigi/modem.h: fldigi's modem base class, globals and GUI
// calls, as much as its MFSK modem needs, with the GUI calls collected for the core (shim_io.h).
//
// Licence: GPL-3.0-or-later, as fldigi. modem::set_freq, set_reverse and ModulateXmtr's soft start
// and stop follow fldigi 4.2.13 (src/trx/modem.cxx).
#include "fldigi/modem.h"
#include "shim_io.h"

namespace shim {
std::string rxText;
double metric = 0;
double snrDb = -99;
std::deque<int> txQueue;
std::vector<double> txOut;
std::vector<size_t> txTaken;
double txFrequency = 1500;
bool txIdle = false;
}

configuration progdefaults;
status progStatus;
bool mailserver = false, mailclient = false;
std::string PicsDir;

// ---------------------------------------------------------------- the GUI
void put_rx_char(unsigned int data, int) { shim::rxText.push_back((char)data); }
void put_echo_char(unsigned int, int) {}
void put_status(const char *, double, status_timeout) {}
void put_Status1(const char *msg, double, status_timeout)
{
	double snr;
	if (msg && sscanf(msg, "s/n %lf", &snr) == 1) shim::snrDb = snr;
}
void put_Status2(const char *, double, status_timeout) {}
void put_MODEstatus(trx_mode) {}
void set_scope_mode(Digiscope::scope_mode) {}
void set_scope(double *, int, bool) {}
void activate_mfsk_image_item(bool) {}
void start_deadman() {}
void stop_deadman() {}
// misc.h's: fldigi's mfsk destructor waits up to 200 ms for its transmitter to finish; nothing runs
// alongside here, so there is nothing to wait for.
void MilliSleep(long) {}

int get_tx_char()
{
	if (shim::txQueue.empty()) return shim::txIdle ? GET_TX_CHAR_NODATA : GET_TX_CHAR_ETX;
	int c = shim::txQueue.front();
	shim::txQueue.pop_front();
	shim::txTaken.push_back(shim::txOut.size());
	return c;
}

// ---------------------------------------------------------------- modem
double modem::frequency = 1500;
double modem::tx_frequency = 1500;
bool modem::freqlock = false;
modem *active_modem = nullptr;

modem::modem()
	: mode(MODE_MFSK16), stopflag(false), fragmentsize(512), samplerate(8000), reverse(false),
	  sigsearch(0), sig_start(false), sig_stop(false), sig_smpl(0), symlen(512),
	  bandwidth(0), freqerr(0), metric(0), outbuf(),
	  s2n_ncount(0), s2n_sum(0), s2n_sum2(0), s2n_metric(0), s2n_valid(false),
	  cap(CAP_RX | CAP_TX)
{
	// mfsk.cxx reads active_modem->XMLRPC_CPS_TEST while it transmits: the newest modem will do.
	active_modem = this;
}

modem::~modem()
{
	if (active_modem == this) active_modem = nullptr;
}

void modem::init()
{
	stopflag = false;
	reverse = wf->Reverse() ^ !wf->USB();
}

int modem::tx_process() { return 0; }

void modem::set_freq(double freq)
{
	frequency = CLAMP(freq, progdefaults.LowFreqCutoff + bandwidth / 2,
		progdefaults.HighFreqCutoff - bandwidth / 2);
	if (!freqlock) tx_frequency = frequency;
}

double modem::get_txfreq() const { return shim::txFrequency; }
double modem::get_txfreq_woffset() const { return shim::txFrequency - progdefaults.TxOffset; }

void modem::set_reverse(bool on) { reverse = on ^ (!wf->USB()); }

void modem::display_metric(double m)
{
	set_metric(m);
	shim::metric = m;
}

// fldigi's soft start and stop (progdefaults.softMFSK): the first and last SoftStart ms, rounded up
// to whole symbols, shaped by a raised cosine.
void modem::ModulateXmtr(double *buffer, int len)
{
	int num = ((samplerate * progdefaults.SoftStart / 1000) / symlen + 1) * symlen;
	if (sig_start && sig_smpl < num) {
		for (int i = 0; i < len; i++) {
			double coeff = (0.5 * (1.0 - cos(M_PI * sig_smpl / num)));
			buffer[i] *= coeff;
			++sig_smpl;
			if (sig_smpl >= num) {
				sig_smpl = 0;
				sig_start = false;
				break;
			}
		}
	}
	if (sig_stop && sig_smpl < num) {
		for (int i = 0; i < len; i++) {
			double coeff = 1.0 - (0.5 * (1.0 - cos(M_PI * sig_smpl / num)));
			buffer[i] *= coeff;
			++sig_smpl;
			if (sig_smpl >= num) {
				sig_smpl = 0;
				sig_stop = false;
				break;
			}
		}
	}
	shim::txOut.insert(shim::txOut.end(), buffer, buffer + len);
}

// ---------------------------------------------------------------- waterfall
static waterfall theWaterfall;
waterfall *wf = &theWaterfall;

// ---------------------------------------------------------------- picture.h
// fldigi's picture widget, as a buffer: mfsk-pic.cxx's receive window draws into one (picRx), and
// the core reads it (MfskCore::picture()).
void picture::size(int W, int H)
{
	width = W;
	height = H;
	serial++;
	active = true;
	done = cut = false;
	clear();
}

void picture::clear()
{
	rgb.assign((size_t)width * height * 3, 0);
	extent = 0;
}

void picture::pixel(unsigned char data, int pos)
{
	if (pos < 0 || (size_t)pos >= rgb.size()) return;
	rgb[(size_t)pos] = data;
	if (pos + 1 > extent) extent = pos + 1;
}

int picture::save_png(const char *, bool, const char *)
{
	if (active) done = true;
	active = false;
	return 0;
}

void start_tx() {}
