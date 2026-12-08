// The code behind fldigi_shim.h and fldigi/modem.h: fldigi's modem base class, globals and GUI
// calls, as much as its THOR and DominoEX modems need, with the GUI calls collected for the core
// (shim_io.h).
//
// Licence: GPL-3.0-or-later, as fldigi. modem::set_freq, set_reverse, ModulateXmtr's soft start
// and stop, and the quality average follow fldigi 4.2.13 (src/trx/modem.cxx).
#include "fldigi/modem.h"
#include "shim_io.h"

namespace shim {
std::string rxText;
std::string secText;
double metric = 0;
double snrDb = -99;
int errPct = -1;
std::deque<int> txQueue;
bool txIdle = false;
std::vector<double> txOut;
size_t txBase = 0;
std::vector<size_t> txTaken;
}

configuration progdefaults;
status progStatus;
bool mailclient = false;
bool mailserver = false;
state_t trx_state = STATE_RX;
std::string AvatarDir;

// ---------------------------------------------------------------- the GUI
void put_rx_char(unsigned int data, int) { shim::rxText.push_back((char)data); }
void put_sec_char(char chr)
{
	if (!chr) return;   // the receivers clear the display with a null
	shim::secText.push_back(chr);
	if (shim::secText.size() > 64) shim::secText.erase(0, shim::secText.size() - 64);
}
void put_echo_char(unsigned int, int) {}
void put_Status1(const char *msg, double, status_timeout)
{
	double snr;
	if (msg && sscanf(msg, "s/n %lf", &snr) == 1) shim::snrDb = snr;
}
void put_Status2(const char *msg, double, status_timeout)
{
	int err;
	if (msg && sscanf(msg, "err: %d", &err) == 1) shim::errPct = err;
}
void put_MODEstatus(trx_mode) {}
void set_scope_mode(Digiscope::scope_mode) {}
void set_scope(double *, int, bool) {}
void set_video(double *, int, bool) {}
void start_deadman() {}
void stop_deadman() {}
void start_tx() {}

int get_tx_char()
{
	if (shim::txQueue.empty()) return shim::txIdle ? GET_TX_CHAR_NODATA : GET_TX_CHAR_ETX;
	int c = shim::txQueue.front();
	shim::txQueue.pop_front();
	shim::txTaken.push_back(shim::txBase + shim::txOut.size());
	return c;
}

// ---------------------------------------------------------------- modem
double modem::frequency = 1500;
double modem::tx_frequency = 1500;
bool modem::freqlock = false;

static waterfall theWaterfall;
waterfall *wf = &theWaterfall;

modem::modem()
	: mode(MODE_THOR16), stopflag(false), fragmentsize(512), samplerate(8000), reverse(false),
	  sig_smpl(0), sig_start(false), sig_stop(false), symlen(512), bandwidth(0), metric(0),
	  cap(CAP_RX | CAP_TX), s2n_ncount(0), s2n_sum(0), s2n_sum2(0), s2n_metric(0), s2n_valid(false)
{
	for (int i = 0; i < QUALITYDEPTH; i++) quality[i] = 0;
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

// The transmitter's frequency is the core's, apart from the receiver's (modem::frequency, which
// fldigi's modems share).
static double txFrequencyHz = 1500;
void shimSetTxFrequency(double hz) { txFrequencyHz = hz; }
double modem::get_txfreq() const { return txFrequencyHz; }
double modem::get_txfreq_woffset() const { return txFrequencyHz - progdefaults.TxOffset; }

void modem::set_reverse(bool on) { reverse = on ^ (!wf->USB()); }

void modem::display_metric(double m)
{
	set_metric(m);
	shim::metric = m;
}

int modem::update_quality(int value, int md)
{
	static int index = 0;
	if (value > 100) value = 100;
	else if (value < 0) value = 0;
	quality[index++] = value;
	if (QUALITYDEPTH == index) index = 0;
	return get_quality(md);
}

int modem::get_quality(int md)
{
	int average = 0;
	for (int i = 0; i < QUALITYDEPTH; i++) average += quality[i];
	average /= QUALITYDEPTH;
	if (md != 0) return average;
	if (average > 90) average = 100;
	else if (average > 80) average = 90;
	else if (average > 60) average = 75;
	else if (average > 40) average = 50;
	else if (average > 20) average = 25;
	else if (average > 9) average = 10;
	else average = 0;
	return average;
}

// fldigi's soft start and stop: (1 - cos) shaping over SoftStart ms, rounded up to whole symbols,
// while the modem has sig_start or sig_stop set. Then the samples go to the core.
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

// ---------------------------------------------------------------- picture.h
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

void picture::finish()
{
	if (active) done = true;
	active = false;
}
