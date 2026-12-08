// The code behind fldigi_shim.h and fldigi/modem.h: fldigi's modem base class, globals, waterfall
// measurements and GUI calls, as much as its Olivia and Contestia modems need, with the GUI calls
// collected for the core (shim_io.h).
//
// Licence: GPL-3.0-or-later, as fldigi. modem::set_freq, set_reverse and the waterfall's power
// follow fldigi 4.2.13 (src/trx/modem.cxx, src/waterfall/waterfall.cxx).
#include "fldigi/modem.h"
#include "gfft.h"
#include "shim_io.h"

#include <cstdarg>

namespace shim {
std::string rxText;
double metric = 0;
double snrDb = -99;
double offsetHz = 0;
std::deque<int> txQueue;
std::vector<double> txOut;
std::vector<Echo> txEcho;
double txFrequency = 1500;
bool txIdle = false;
long txCall = 0;
std::deque<long> txTaken;
}

int IMAGE_WIDTH = 4000;
ShimModeInfo shim_mode_info[NUM_MODES];
configuration progdefaults;
status progStatus;

// ---------------------------------------------------------------- the GUI
void put_rx_char(unsigned int data, int) { shim::rxText.push_back((char)data); }
void put_echo_char(unsigned int data, int) { shim::txEcho.push_back({shim::txOut.size(), (char)data}); }
void put_Status1(const char *msg, double, status_timeout)
{
	double snr;
	if (msg && sscanf(msg, "s/n: %lf", &snr) == 1) shim::snrDb = snr;
}
void put_Status2(const char *msg, double, status_timeout)
{
	double fo;
	if (msg && sscanf(msg, "f/o %lf", &fo) == 1) shim::offsetHz = fo;
}
void put_MODEstatus(const char *, ...) {}
void set_scope_mode(Digiscope::scope_mode) {}

int get_tx_char()
{
	if (shim::txQueue.empty()) return shim::txIdle ? GET_TX_CHAR_NODATA : GET_TX_CHAR_ETX;
	int c = shim::txQueue.front();
	shim::txQueue.pop_front();
	shim::txTaken.push_back(shim::txCall);
	return c;
}

// ---------------------------------------------------------------- modem
double modem::frequency = 1500;
double modem::tx_frequency = 1500;
bool modem::freqlock = false;

modem::modem()
	: mode(MODE_OLIVIA), stopflag(false), fragmentsize(512), samplerate(8000), reverse(false),
	  bandwidth(0), metric(0), cap(CAP_RX | CAP_TX)
{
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

void modem::ModulateXmtr(double *buffer, int len)
{
	shim::txOut.insert(shim::txOut.end(), buffer, buffer + len);
}

// ---------------------------------------------------------------- waterfall
static waterfall theWaterfall;
waterfall *wf = &theWaterfall;

waterfall::waterfall()
{
	circ_ = new double[FFTLEN]();
	window_ = new double[FFTLEN];
	pwr_ = new double[IMAGE_WIDTH + 1]();
	// Blackman, fldigi's default waterfall window.
	for (int i = 0; i < FFTLEN; i++)
		window_[i] = 0.42 - 0.5 * cos(2 * M_PI * i / (FFTLEN - 1)) + 0.08 * cos(4 * M_PI * i / (FFTLEN - 1));
}

waterfall::~waterfall()
{
	delete[] circ_;
	delete[] window_;
	delete[] pwr_;
}

void waterfall::clear()
{
	std::fill(circ_, circ_ + FFTLEN, 0.0);
	std::fill(pwr_, pwr_ + IMAGE_WIDTH + 1, 0.0);
	fill_ = 0;
}

void waterfall::feed(const double *buf, int len)
{
	while (len > 0) {
		int n = std::min(len, BLOCK - fill_);
		memmove(circ_, circ_ + n, (FFTLEN - n) * sizeof(double));
		memcpy(circ_ + FFTLEN - n, buf, n * sizeof(double));
		buf += n;
		len -= n;
		fill_ += n;
		if (fill_ == BLOCK) {
			fill_ = 0;
			compute();
		}
	}
}

void waterfall::compute()
{
	static g_fft<double> fft(FFTLEN);
	static std::complex<double> data[FFTLEN];
	const double vscale = 2.0 / FFTLEN;
	for (int i = 0; i < FFTLEN; i++) data[i] = std::complex<double>(window_[i] * circ_[i] * vscale, 0);
	fft.ComplexFFT(data);
	const double scale = FFTLEN / 8000.0;
	for (int i = 0; i <= IMAGE_WIDTH; i++) {
		int n = (int)round(scale * i);
		pwr_[i] = n < FFTLEN / 2 ? std::norm(data[n]) : 0;
	}
}
