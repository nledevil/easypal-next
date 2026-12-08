// See rtty_core.h. Licence: GPL-3.0-or-later.
#include "rtty_core.h"

#include <cmath>

#include "rtty.h"
#include "shim_io.h"

// ---------------------------------------------------------------- resampling, 48 kHz <-> 8 kHz
// A windowed sinc (Blackman), cut off at 4 kHz: what aliases lands above 3.4 kHz at 8 kHz, out of
// the way of RTTY tones, and the images of tones under 3 kHz are 70 dB down.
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
static int indexOf(const double *list, int count, double v)
{
	for (int i = 0; i < count; i++)
		if (fabs(list[i] - v) < 0.01) return i;
	return -1;
}

RttyCore::RttyCore()
{
	applySettings();
	rx_.reset(new rtty(MODE_RTTY));
	rx_->init();
	setFrequency(1500);
}

RttyCore::~RttyCore() = default;

void RttyCore::applySettings()
{
	int s = indexOf(rtty::SHIFT, rtty::numshifts, cfg_.shift);
	if (s < 0) {   // rtty.cxx takes the custom shift for an index past its list
		s = rtty::numshifts;
		progdefaults.rtty_custom_shift = cfg_.shift;
	}
	progdefaults.rtty_shift = s;
	int b = indexOf(rtty::BAUD, rtty::numbauds, cfg_.baud);
	progdefaults.rtty_baud = b < 0 ? 1 : b;
	progdefaults.UOSrx = progdefaults.UOStx = cfg_.usos;
	progStatus.afconoff = cfg_.afc;
	progStatus.sqlonoff = cfg_.squelch;
	progStatus.sldrSquelchValue = cfg_.squelchLevel;
	wf->setReverse(cfg_.reverse);
}

void RttyCore::configure(const RttyConfig &c)
{
	bool restart = c.shift != cfg_.shift || c.baud != cfg_.baud;
	cfg_ = c;
	applySettings();
	if (restart) {
		double f = modem::frequency;
		rx_->restart();
		rx_->set_freq(f);   // the new shift may move the limits
	}
}

void RttyCore::setFrequency(double hz)
{
	wf->setCarrier((int)hz);
	rx_->set_freq(hz);
}

double RttyCore::frequency() const { return modem::frequency; }
double RttyCore::metric() const { return shim::metric; }
double RttyCore::snr() const { return shim::snrDb; }

void RttyCore::reset()
{
	double f = modem::frequency;
	dec_.reset();
	buf8k_.clear();
	wf->clear();
	rx_->restart();
	rx_->rx_init();
	rx_->set_freq(f);
	shim::metric = 0;
	shim::snrDb = -99;
}

std::string RttyCore::push(const float *samples, size_t n)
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

std::vector<float> RttyCore::encode(const std::string &text, double hz, std::vector<RttyEcho> *echo)
{
	shim::txOut.clear();
	shim::txEcho.clear();
	shim::txQueue.clear();
	shim::txIndex.clear();
	shim::txIdle = false;
	for (char c : text) {
		if (c == '\r') continue;
		if (c == '\n') shim::txQueue.push_back('\r');   // a new line goes as CR LF
		shim::txQueue.push_back((unsigned char)c);
	}
	shim::txFrequency = hz;
	// A transmitter of its own each time, so it starts in letters with fresh oscillators and
	// leaves the receiver alone (rtty::restart() reads the shift and speed from progdefaults).
	// (On the heap: an rtty holds over 1 MB of buffers, more than a wasm stack.)
	std::unique_ptr<rtty> tx(new rtty(MODE_RTTY));
	tx->set_reverse(cfg_.reverse);
	tx->tx_init();
	for (size_t guard = 0; guard < text.size() * 4 + 1000; guard++)
		if (tx->tx_process() < 0) break;
	std::vector<float> pcm = FirResampler6::interpolate(shim::txOut);
	if (echo) {
		echo->clear();
		for (const shim::Echo &e : shim::txEcho) echo->push_back({e.sample * 6, e.ch});
	}
	shim::txOut.clear();
	shim::txEcho.clear();
	return pcm;
}

// ---------------------------------------------------------------- streaming transmitter
// y[6j + p] = 6 * sum_i h[p + 6i] * x[j - i]: the interpolator above made causal (it lags by
// NTAPS/2 samples at 48 kHz), so each piece needs nothing from the next.
std::vector<float> RttyCore::upStream(const std::vector<double> &in)
{
	const std::vector<double> &h = FirResampler6::taps();
	const int L = (int)upHist_.size();
	std::vector<float> out;
	out.reserve(in.size() * 6);
	for (double x : in) {
		upHist_.erase(upHist_.begin());
		upHist_.push_back(x);
		for (int p = 0; p < 6; p++) {
			double acc = 0;
			for (int i = 0; p + 6 * i < NTAPS && i < L; i++) acc += h[p + 6 * i] * upHist_[L - 1 - i];
			out.push_back((float)(6 * acc));
		}
	}
	return out;
}

void RttyCore::txStart(double hz)
{
	txHz_ = hz;
	tx_.reset(new rtty(MODE_RTTY));
	tx_->set_reverse(cfg_.reverse);
	tx_->tx_init();
	upHist_.assign(NTAPS / 6 + 1, 0.0);
}

std::vector<float> RttyCore::txAdd(const std::string &text, size_t minSamples, bool finish, std::vector<int> *starts)
{
	if (starts) starts->assign(text.size(), -1);
	if (!tx_) return {};
	shim::txOut.clear();
	shim::txEcho.clear();
	shim::txQueue.clear();
	shim::txIndex.clear();
	shim::txTaken.clear();
	for (size_t i = 0; i < text.size(); i++) {
		char c = text[i];
		if (c == '\r') continue;
		if (c == '\n') { shim::txQueue.push_back('\r'); shim::txIndex.push_back((int)i); }   // a new line goes as CR LF
		shim::txQueue.push_back((unsigned char)c);
		shim::txIndex.push_back(c == '\n' ? -1 : (int)i);
	}
	shim::txFrequency = txHz_;
	shim::txIdle = true;
	while (!shim::txQueue.empty()) tx_->tx_process();
	while (shim::txOut.size() * 6 < minSamples) tx_->tx_process();   // idle: a LTRS a call
	bool done = false;
	if (finish) {
		shim::txIdle = false;
		for (int guard = 0; guard < 100; guard++)
			if (tx_->tx_process() < 0) break;   // CR LF, then the end
		done = true;
	}
	shim::txIdle = false;
	std::vector<float> pcm = upStream(shim::txOut);
	if (starts)
		for (const shim::Taken &t : shim::txTaken) (*starts)[t.index] = (int)(t.sample * 6 + NTAPS / 2);
	if (done) {
		std::vector<float> tail = upStream(std::vector<double>(upHist_.size(), 0.0));
		pcm.insert(pcm.end(), tail.begin(), tail.end());
		tx_.reset();
	}
	shim::txOut.clear();
	shim::txEcho.clear();
	shim::txTaken.clear();
	return pcm;
}
