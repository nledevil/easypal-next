// See olivia_core.h. Licence: GPL-3.0-or-later.
#include "olivia_core.h"

#include <cmath>

#include "olivia.h"
#include "contestia.h"
#include "shim_io.h"

// ---------------------------------------------------------------- resampling, 48 kHz <-> 8 kHz
// A windowed sinc (Blackman), cut off at 4 kHz: what aliases lands above 3.4 kHz at 8 kHz, out of
// the way of tones under 3 kHz, and the images of those tones are 70 dB down. (As the RTTY modem's.)
static const int NTAPS = 241;

const std::vector<double> &FirResampler6::taps()
{
	static std::vector<double> h;
	if (h.empty()) {
		h.resize(NTAPS);
		const double fc = 4000.0 / 48000.0;
		double sum = 0;
		for (int i = 0; i < NTAPS; i++) {
			int k = i - NTAPS / 2;
			double sinc = k == 0 ? 2 * fc : sin(2 * M_PI * fc * k) / (M_PI * k);
			double w = 0.42 - 0.5 * cos(2 * M_PI * i / (NTAPS - 1)) + 0.08 * cos(4 * M_PI * i / (NTAPS - 1));
			h[i] = sinc * w;
			sum += h[i];
		}
		for (double &v : h) v /= sum;
	}
	return h;
}

FirResampler6::FirResampler6() { reset(); }

void FirResampler6::reset()
{
	hist_.assign(NTAPS - 1, 0.0);
	phase_ = 0;
}

void FirResampler6::decimate(const float *in, size_t n, std::vector<double> &out)
{
	const std::vector<double> &h = taps();
	for (size_t i = 0; i < n; i++) {
		hist_.push_back(in[i]);
		if (++phase_ == 6) {
			phase_ = 0;
			// hist_ holds the newest NTAPS samples at its end
			const double *x = hist_.data() + hist_.size() - NTAPS;
			double acc = 0;
			for (int k = 0; k < NTAPS; k++) acc += h[k] * x[k];
			out.push_back(acc);
		}
		if (hist_.size() > 4096) hist_.erase(hist_.begin(), hist_.end() - (NTAPS - 1));
	}
}

std::vector<float> FirResampler6::interpolate(const std::vector<double> &in)
{
	const std::vector<double> &h = taps();
	const size_t n = in.size() * 6;
	std::vector<float> out(n);
	// out[m] = 6 * sum_k h[k] * up[m - k + NTAPS/2], up[j] = in[j/6] where j % 6 == 0
	for (size_t m = 0; m < n; m++) {
		double acc = 0;
		long centre = (long)m + NTAPS / 2;
		long first = centre - (NTAPS - 1);
		long j0 = first <= 0 ? 0 : ((first + 5) / 6) * 6;
		for (long j = j0; j <= centre && j < (long)n; j += 6) acc += h[centre - j] * in[j / 6];
		out[m] = (float)(6 * acc);
	}
	return out;
}

// ---------------------------------------------------------------- the modem
// fldigi's settings are indices: tones 2^(n+1), bandwidth 125 * 2^n.
static int log2i(int v)
{
	int n = 0;
	while ((1 << (n + 1)) <= v) n++;
	return n;
}

static modem *newModem(bool isContestia)
{
	if (isContestia) return new contestia(MODE_CONTESTIA);
	return new olivia(MODE_OLIVIA);
}

OliviaCore::OliviaCore()
{
	applySettings();
	makeReceiver(1500);
}

OliviaCore::~OliviaCore() = default;

void OliviaCore::applySettings()
{
	int t = std::max(1, std::min(7, log2i(cfg_.tones) - 1));
	int b = std::max(0, std::min(4, log2i(cfg_.bandwidth / 125)));
	progdefaults.oliviatones = progdefaults.contestiatones = t;
	progdefaults.oliviabw = progdefaults.contestiabw = b;
	progStatus.sqlonoff = cfg_.squelch;
	progStatus.sldrSquelchValue = cfg_.squelchLevel;
	wf->setReverse(cfg_.reverse);
}

void OliviaCore::makeReceiver(double hz)
{
	rx_.reset();
	rx_.reset(newModem(cfg_.contestia));
	wf->setCarrier((int)lround(hz));
	rx_->init();   // restart(), the reverse from the waterfall, and set_freq(wf->Carrier())
	shim::metric = 0;
	shim::snrDb = -99;
	shim::offsetHz = 0;
}

void OliviaCore::configure(const OliviaConfig &c)
{
	bool remake = c.contestia != cfg_.contestia || c.tones != cfg_.tones || c.bandwidth != cfg_.bandwidth;
	cfg_ = c;
	applySettings();
	if (remake) {
		dec_.reset();
		buf8k_.clear();
		makeReceiver(modem::frequency);
	} else {
		rx_->set_reverse(cfg_.reverse);
	}
}

void OliviaCore::setFrequency(double hz)
{
	wf->setCarrier((int)lround(hz));
	rx_->set_freq(hz);
}

double OliviaCore::frequency() const { return modem::frequency; }
double OliviaCore::metric() const { return shim::metric; }
double OliviaCore::snr() const { return shim::snrDb; }
double OliviaCore::offset() const { return shim::offsetHz; }

void OliviaCore::reset()
{
	dec_.reset();
	buf8k_.clear();
	wf->clear();
	makeReceiver(modem::frequency);
}

std::string OliviaCore::push(const float *samples, size_t n)
{
	const int BLOCK = 512;   // fldigi's sound-card block at 8 kHz
	dec_.decimate(samples, n, buf8k_);
	size_t used = 0;
	while (buf8k_.size() - used >= (size_t)BLOCK) {
		wf->feed(buf8k_.data() + used, BLOCK);
		rx_->rx_process(buf8k_.data() + used, BLOCK);
		used += BLOCK;
	}
	buf8k_.erase(buf8k_.begin(), buf8k_.begin() + used);
	std::string out;
	out.swap(shim::rxText);
	return out;
}

std::string OliviaCore::flush()
{
	rx_->rx_flush();
	std::string out;
	out.swap(shim::rxText);
	return out;
}

std::vector<float> OliviaCore::encode(const std::string &bytes, double hz, std::vector<OliviaEcho> *echo)
{
	shim::txOut.clear();
	shim::txEcho.clear();
	shim::txQueue.clear();
	for (char c : bytes) shim::txQueue.push_back((unsigned char)c);
	shim::txFrequency = hz;
	// A transmitter of its own each time, which leaves the receiver alone. Its restart() reads the
	// tones and bandwidth from progdefaults; nothing on this path moves modem::frequency (the
	// receiver's), as fldigi's modems share it.
	std::unique_ptr<modem> tx(newModem(cfg_.contestia));
	tx->set_reverse(cfg_.reverse);
	tx->restart();
	tx->tx_init();
	shim::rxText.clear();   // tx_init() flushes the new modem's own (empty) receiver
	// Each tx_process() sends at most one symbol; 64 symbols carry 3 to 7 characters, so a few
	// hundred calls a character is plenty.
	for (size_t guard = 0; guard < bytes.size() * 200 + 4000; guard++)
		if (tx->tx_process() < 0) break;
	std::vector<float> pcm = FirResampler6::interpolate(shim::txOut);
	float peak = 0;
	for (float v : pcm) peak = std::max(peak, std::fabs(v));
	if (peak > 0)
		for (float &v : pcm) v /= peak;
	if (echo) {
		echo->clear();
		for (const shim::Echo &e : shim::txEcho) echo->push_back({e.sample * 6, (uint8_t)e.ch});
	}
	shim::txOut.clear();
	shim::txEcho.clear();
	return pcm;
}
