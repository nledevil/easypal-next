// easypal-next: the parts of fldigi that its PSK modem (third_party/fldigi/src/psk/psk.cxx) calls,
// without fldigi's GUI: the modem base class (after src/trx/modem.cxx), the settings, the GUI
// calls (which now fill in a PskIo the engine reads), and the waterfall's power spectrum (after
// src/waterfall/waterfall.cxx's processFFT), which the modem searches for a signal after a click.
#include <cmath>
#include <cstring>
#include <vector>
#include "shim/fldigi_shim.h"
#include "shim/modem.h"
#include "shim/waterfall.h"
#include "misc.h"
#include "psk_engine.h"

fldigi_defaults progdefaults;
fldigi_status progStatus;
bool mailserver = false, mailclient = false, bHistory = false;
static shim_widget no_widget;
shim_widget *dlgViewer = &no_widget, *test_signal_window = &no_widget, *btn_imd_on = &no_widget, *xmtimd = &no_widget;

// ---------------------------------------------------------------- the GUI calls
// The modem being run says where its output goes (psk_engine.cpp sets it around each call).
PskIo *psk_io = nullptr;

void put_rx_char(unsigned int data, int) { if (psk_io) psk_io->rx_text.push_back((char)data); }
void put_echo_char(unsigned int, int) {}
int get_tx_char() {
	if (!psk_io) return GET_TX_CHAR_ETX;
	if (psk_io->tx_pos >= psk_io->tx_text.size()) return psk_io->tx_idle ? GET_TX_CHAR_NODATA : GET_TX_CHAR_ETX;
	psk_io->char_starts.push_back((int)psk_io->tx_audio.size());
	return (unsigned char)psk_io->tx_text[psk_io->tx_pos++];
}
void put_status(const char *, double, status_timeout) {}
void put_Status1(const char *msg, double, status_timeout) { if (psk_io) psk_io->status1 = msg; }
void put_Status2(const char *msg, double, status_timeout) { if (psk_io) psk_io->status2 = msg; }
void put_MODEstatus(trx_mode) {}
void set_scope_mode(Digiscope::scope_mode) {}
// Called for each symbol while the squelch is open (DCD): the phase, for a phase scope.
void set_phase(double phase, double quality, bool highlight) {
	if (!psk_io) return;
	psk_io->dcd_symbols++;
	psk_io->phase = phase;
	(void)quality; (void)highlight;
}

// ---------------------------------------------------------------- modem (src/trx/modem.cxx)
double modem::frequency = 1000;
double modem::tx_frequency = 1000;
bool modem::freqlock = false;

modem::modem() {
	frequency = tx_frequency = wf ? wf->Carrier() : 1000;
	sigsearch = 0;
	reverse = false;
	cap = CAP_RX | CAP_TX;
	s2n_ncount = s2n_sum = s2n_sum2 = s2n_metric = 0.0;
	s2n_valid = false;
	bandwidth = 0.0;
	for (int i = 0; i < QUALITYDEPTH; i++) quality[i] = 0;
	sig_start = sig_stop = false;
	sig_smpl = 0;
	symlen = 1;
	stopflag = false;
	metric = squelch = freqerr = 0;
	numcarriers = 1;
	symbols = acc_symbols = char_symbols = xmt_symbols = ovhd_symbols = 0;
	acc_samples = char_samples = xmt_samples = ovhd_samples = 0;
}

void modem::init() {
	stopflag = false;
	reverse = false;
}

void modem::set_freq(double freq) {
	frequency = CLAMP(freq, progdefaults.LowFreqCutoff + bandwidth / 2, progdefaults.HighFreqCutoff - bandwidth / 2);
	if (freqlock == false) tx_frequency = frequency;
}

void modem::set_freqlock(bool on) {
	freqlock = on;
	set_freq(frequency);
	progStatus.tx_lock = on;
}

double modem::get_txfreq() const { return tx_frequency; }
double modem::get_txfreq_woffset() const { return tx_frequency - progdefaults.TxOffset; }

int modem::tx_process() { return 0; }

int modem::get_quality(int mode) {
	int average = 0;
	for (int i = 0; i < QUALITYDEPTH; i++) average += quality[i];
	average /= QUALITYDEPTH;
	if (mode != 0) return average;
	if (average > 90) average = 100;
	else if (average > 80) average = 90;
	else if (average > 60) average = 75;
	else if (average > 40) average = 50;
	else if (average > 20) average = 25;
	else if (average > 9) average = 10;
	else average = 0;
	return average;
}

int modem::update_quality(int value, int mode) {
	static int index = 0;
	if (value > 100) value = 100;
	else if (value < 0) value = 0;
	quality[index++] = value;
	if (QUALITYDEPTH == index) index = 0;
	return get_quality(mode);
}

// The transmitter's samples (8 kHz, peak 1), with fldigi's soft start and stop when on.
void modem::ModulateXmtr(double *buffer, int len) {
	int num = ((samplerate * 100 / 1000) / symlen + 1) * symlen;   // fldigi's SoftStart, 100 ms
	if (sig_start && sig_smpl < num) {
		for (int i = 0; i < len; i++) {
			buffer[i] *= 0.5 * (1.0 - cos(M_PI * sig_smpl / num));
			if (++sig_smpl >= num) { sig_smpl = 0; sig_start = false; break; }
		}
	}
	if (psk_io) psk_io->tx_audio.insert(psk_io->tx_audio.end(), buffer, buffer + len);
}

// ---------------------------------------------------------------- the waterfall's spectrum
// fldigi's waterfall: an 8192-point FFT of the last 8192 samples at 8 kHz (Blackman window), its
// power read as 1 Hz bins (pwr[i] = bin round(i * 8192 / 8000)), refreshed each 512 samples.
static std::vector<double> wf_circ(WF_FFTLEN, 0.0), wf_pwr(IMAGE_WIDTH, 0.0), wf_window;
static int wf_ptr = 0, wf_count = 0;

static void fft(std::vector<double> &re, std::vector<double> &im) {
	const int n = (int)re.size();
	for (int i = 1, j = 0; i < n; i++) {
		int bit = n >> 1;
		for (; j & bit; bit >>= 1) j ^= bit;
		j ^= bit;
		if (i < j) { std::swap(re[i], re[j]); std::swap(im[i], im[j]); }
	}
	for (int len = 2; len <= n; len <<= 1) {
		double a = -2 * M_PI / len;
		double wr = cos(a), wi = sin(a);
		for (int i = 0; i < n; i += len) {
			double cr = 1, ci = 0;
			for (int k = 0; k < len / 2; k++) {
				int p = i + k, q = p + len / 2;
				double tr = re[q] * cr - im[q] * ci, ti = re[q] * ci + im[q] * cr;
				re[q] = re[p] - tr; im[q] = im[p] - ti;
				re[p] += tr; im[p] += ti;
				double nr = cr * wr - ci * wi;
				ci = cr * wi + ci * wr;
				cr = nr;
			}
		}
	}
}

static void wf_process() {
	if (wf_window.empty()) {
		wf_window.resize(WF_FFTLEN);
		for (int i = 0; i < WF_FFTLEN; i++) wf_window[i] = blackman((double)i / WF_FFTLEN);
	}
	std::vector<double> re(WF_FFTLEN), im(WF_FFTLEN, 0.0);
	double vscale = 2.0 / WF_FFTLEN;
	for (int i = 0; i < WF_FFTLEN; i++) re[i] = wf_window[i] * wf_circ[(wf_ptr + i) % WF_FFTLEN] * vscale;
	fft(re, im);
	double scale = WF_FFTLEN / 8000.0;
	for (int i = 1; i < IMAGE_WIDTH; i++) {
		int n = (int)lround(scale * i);
		wf_pwr[i] = re[n] * re[n] + im[n] * im[n];
	}
}

void waterfall::feed(const double *buf, int len) {
	for (int i = 0; i < len; i++) {
		wf_circ[wf_ptr] = buf[i];
		wf_ptr = (wf_ptr + 1) % WF_FFTLEN;
		if (++wf_count >= 512) { wf_count = 0; wf_process(); }
	}
}
void waterfall::reset() {
	std::fill(wf_circ.begin(), wf_circ.end(), 0.0);
	std::fill(wf_pwr.begin(), wf_pwr.end(), 0.0);
	wf_ptr = wf_count = 0;
}
double waterfall::Pwr(int i) const { return (i > 0 && i < IMAGE_WIDTH) ? wf_pwr[i] : 0.0; }
double waterfall::powerDensity(double f0, double bw) {
	int lo = (int)(f0 - bw / 2), hi = (int)(f0 + bw / 2);
	if (lo < 0 || hi > IMAGE_WIDTH) return 0.0;
	double p = 0;
	for (int i = lo; i <= hi && i < IMAGE_WIDTH; i++) p += wf_pwr[i];
	return p / (bw + 1);
}
int waterfall::Carrier() const { return (int)modem::frequency; }

static waterfall the_waterfall;
waterfall *wf = &the_waterfall;
