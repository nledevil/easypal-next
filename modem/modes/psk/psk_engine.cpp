// easypal-next: see psk_engine.h.
#include <cmath>
#include <map>
#include "psk.h"
#include "misc.h"
#include "psk_engine.h"

extern PskIo *psk_io;

// ---------------------------------------------------------------- resampling
static const int RS_FACTOR = 6;     // 48000 / 8000
static const int RS_TAPS = 241;     // 5 ms at 48 kHz
static const int RS_DELAY = (RS_TAPS - 1) / 2;

Resampler::Resampler() {
	const double fc = 3500.0 / 48000.0;   // cut-off, as a fraction of 48 kHz
	taps.resize(RS_TAPS);
	double sum = 0;
	for (int k = 0; k < RS_TAPS; k++) {
		double x = k - RS_DELAY;
		taps[k] = 2 * fc * sinc(2 * fc * x) * blackman((double)k / (RS_TAPS - 1));
		sum += taps[k];
	}
	for (double &t : taps) t /= sum;   // unity gain at DC
	reset();
}

void Resampler::reset() {
	hist.assign(RS_TAPS, 0.0);
	phase = 0;
}

std::vector<double> Resampler::down(const float *in, int n) {
	std::vector<double> out;
	out.reserve(n / RS_FACTOR + 1);
	for (int i = 0; i < n; i++) {
		hist.push_back(in[i]);
		if (++phase == RS_FACTOR) {
			phase = 0;
			const double *h = &hist[hist.size() - RS_TAPS];
			double acc = 0;
			for (int k = 0; k < RS_TAPS; k++) acc += taps[k] * h[k];
			out.push_back(acc);
		}
	}
	if (hist.size() > 8192) hist.erase(hist.begin(), hist.end() - RS_TAPS);
	return out;
}

// Zero-stuffed by 6 and filtered, with the filter's delay taken out: a whole transmission at once.
std::vector<float> Resampler::up(const std::vector<double> &in) {
	const long n_out = (long)in.size() * RS_FACTOR;
	std::vector<float> out(n_out);
	for (long n = 0; n < n_out; n++) {
		// y[n] = 6 * sum_k taps[k] * u[n + delay - k], u nonzero only at multiples of 6
		long m = n + RS_DELAY;
		int k0 = (int)(m % RS_FACTOR);
		double acc = 0;
		for (int k = k0; k < RS_TAPS; k += RS_FACTOR) {
			long j = (m - k) / RS_FACTOR;
			if (j >= 0 && j < (long)in.size()) acc += taps[k] * in[j];
		}
		out[n] = (float)(acc * RS_FACTOR);
	}
	return out;
}

// ---------------------------------------------------------------- modes
int psk_mode_for(int baud) {
	switch (baud) {
	case 63: return MODE_PSK63;
	case 125: return MODE_PSK125;
	default: return MODE_PSK31;
	}
}

// Making or starting a modem retunes fldigi's shared frequency (modem::frequency, read by the
// receiver): keep the receiver's around it.
struct KeepFrequency {
	double f = modem::frequency, tx = modem::tx_frequency;
	bool lock = modem::freqlock;
	~KeepFrequency() { modem::frequency = f; modem::tx_frequency = tx; modem::freqlock = lock; }
};

// ---------------------------------------------------------------- receiver
PskReceiver::PskReceiver(int submode) : sub(submode) {
	KeepFrequency keep;
	psk_io = &io;
	wf->reset();
	m = new psk(psk_mode_for(submode));
	m->init();
	psk_io = nullptr;
}

PskReceiver::~PskReceiver() { delete m; }

void PskReceiver::setFrequency(double hz, bool search) {
	psk_io = &io;
	m->set_freq(hz);
	if (search) m->set_sigsearch(SIGSEARCH);
	psk_io = nullptr;
}

void PskReceiver::setAfc(bool on) { progStatus.afconoff = on; }

void PskReceiver::setSquelch(bool on, double level) {
	progStatus.sqlonoff = on;
	progStatus.sldrSquelchValue = level;
}

void PskReceiver::reset() {
	double f = modem::frequency;
	psk_io = &io;
	m->rx_init();
	m->set_freq(f);
	psk_io = nullptr;
	rs.reset();
	pending.clear();
	io.rx_text.clear();
	io.status1.clear();
	io.status2.clear();
}

double PskReceiver::frequency() const { return modem::frequency; }
double PskReceiver::metric() const { return m->get_metric(); }

std::string PskReceiver::push(const float *samples, int n) {
	std::vector<double> x = rs.down(samples, n);
	pending.insert(pending.end(), x.begin(), x.end());
	psk_io = &io;
	io.rx_text.clear();
	io.dcd_symbols = 0;
	// fldigi hands its modems 512-sample blocks, after the waterfall has seen them.
	const int block = 512;
	size_t pos = 0;
	while (pending.size() - pos >= (size_t)block) {
		wf->feed(&pending[pos], block);
		m->rx_process(&pending[pos], block);
		pos += block;
	}
	pending.erase(pending.begin(), pending.begin() + pos);
	psk_io = nullptr;
	if (pos) last_dcd = io.dcd_symbols > 0;
	return io.rx_text;
}

// ---------------------------------------------------------------- transmitter
PskTx psk_encode(const std::string &text, int submode, double hz) {
	static std::map<int, psk *> modems;   // one transmitter per submode, made once
	KeepFrequency keep;
	PskIo io;
	PskIo *was = psk_io;
	psk_io = &io;
	int mode = psk_mode_for(submode);
	psk *m = modems[mode];
	if (!m) {
		m = modems[mode] = new psk(mode);
		m->init();
	}
	modem::tx_frequency = hz;
	io.tx_text = text;
	m->tx_init();
	while (m->tx_process() >= 0) {}
	psk_io = was;

	PskTx out;
	Resampler rs;
	out.audio = rs.up(io.tx_audio);
	for (int s : io.char_starts) out.char_starts.push_back(s * RS_FACTOR);
	return out;
}
