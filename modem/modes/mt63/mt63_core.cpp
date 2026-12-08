// See mt63_core.h. Licence: GPL-3.0-or-later.
#include "mt63_core.h"

#include <algorithm>
#include <cmath>

#include "mt63.h"
#include "shim_io.h"

// ---------------------------------------------------------------- resampling, 48 kHz <-> 8 kHz
// A windowed sinc (Blackman), cut off at 4 kHz: what aliases lands above 3.4 kHz at 8 kHz, out of
// the way of a signal under 3 kHz, and its images are 70 dB down. (As the RTTY and Olivia modems'.)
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
// fldigi's six MT63 modes: 500, 1000 and 2000 Hz, short (32) or long (64 symbols) interleave.
static trx_mode modeOf(const MT63Config &c)
{
	if (c.bandwidth <= 500) return c.longInterleave ? MODE_MT63_500L : MODE_MT63_500S;
	if (c.bandwidth >= 2000) return c.longInterleave ? MODE_MT63_2000L : MODE_MT63_2000S;
	return c.longInterleave ? MODE_MT63_1000L : MODE_MT63_1000S;
}

// fldigi's transmitter scales its output to a peak of 1; between the 8 kHz samples the interpolated
// signal peaks up to about 13% higher (64 carriers), so the stream is scaled to stay under 1.
static const double TX_SCALE = 1 / 1.15;

MT63Core::MT63Core()
{
	applySettings();
	makeReceiver(1500);
}

MT63Core::~MT63Core() = default;

long MT63Core::symbolSamples() const
{
	int bw = cfg_.bandwidth <= 500 ? 500 : cfg_.bandwidth >= 2000 ? 2000 : 1000;
	return 6L * 800000 / bw;   // bw / 100 symbols a second
}

void MT63Core::applySettings()
{
	progdefaults.mt63_8bit = cfg_.eightBit;
	progdefaults.mt63_rx_integration = cfg_.longIntegration;   // the receiver restarts itself on a change
	progdefaults.mt63_usetones = cfg_.startTones;
	progdefaults.mt63_twotones = cfg_.upperTone;
	progdefaults.mt63_tone_duration = std::max(1, std::min(10, cfg_.toneSeconds));
	progStatus.sqlonoff = cfg_.squelch;
	progStatus.sldrSquelchValue = cfg_.squelchLevel;
}

void MT63Core::makeReceiver(double hz)
{
	rx_.reset();
	rx_.reset(new mt63(modeOf(cfg_)));
	wf->setCarrier((int)lround(hz));
	rx_->init();   // restart(), then set_freq(wf->Carrier()), which presets the receiver there
	shim::metric = 0;
	shim::snrDb = -99;
	shim::offsetHz = 0;
}

void MT63Core::configure(const MT63Config &c)
{
	bool remake = modeOf(c) != modeOf(cfg_);
	cfg_ = c;
	applySettings();
	if (remake) {
		dec_.reset();
		buf8k_.clear();
		makeReceiver(modem::frequency);
	}
}

void MT63Core::setFrequency(double hz)
{
	wf->setCarrier((int)lround(hz));
	rx_->set_freq(hz);   // mt63::set_freq presets the receiver on it
}

double MT63Core::frequency() const { return modem::frequency; }
double MT63Core::metric() const { return shim::metric; }
double MT63Core::snr() const { return shim::snrDb; }
double MT63Core::offset() const { return shim::offsetHz; }

void MT63Core::reset()
{
	dec_.reset();
	buf8k_.clear();
	makeReceiver(modem::frequency);
}

std::string MT63Core::push(const float *samples, size_t n)
{
	const int BLOCK = 512;   // fldigi's sound-card block at 8 kHz
	dec_.decimate(samples, n, buf8k_);
	size_t used = 0;
	while (buf8k_.size() - used >= (size_t)BLOCK) {
		rx_->rx_process(buf8k_.data() + used, BLOCK);
		used += BLOCK;
	}
	buf8k_.erase(buf8k_.begin(), buf8k_.begin() + used);
	std::string out;
	out.swap(shim::rxText);
	return out;
}

std::string MT63Core::flush()
{
	rx_->rx_flush();
	std::string out;
	out.swap(shim::rxText);
	return out;
}

// A transmitter of its own, which leaves the receiver alone. fldigi's modems share their frequency
// (modem::frequency is static) and init() moves it to the waterfall's cursor, so it is put back.
modem *MT63Core::newTransmitter(double hz)
{
	const double f = modem::frequency, tf = modem::tx_frequency;
	shim::txFrequency = hz;
	shim::txQueue.clear();
	shim::txTaken.clear();
	shim::txOut.clear();
	modem *tx = new mt63(modeOf(cfg_));
	tx->init();      // restart() and its receiver's settings (unused); clears the flush flag
	tx->tx_init();   // the transmitter on get_txfreq_woffset(), and the start tones next
	modem::frequency = f;
	modem::tx_frequency = tf;
	shim::rxText.clear();
	return tx;
}

std::vector<float> MT63Core::encode(const std::string &bytes, double hz, std::vector<MT63Echo> *echo)
{
	std::unique_ptr<modem> tx(newTransmitter(hz));
	for (char c : bytes) shim::txQueue.push_back((unsigned char)c);
	shim::txIdle = false;
	// One symbol (two for a byte over 127) a tx_process() call, then the ending in the last.
	for (size_t guard = 0; guard < bytes.size() * 2 + 100; guard++)
		if (tx->tx_process() < 0) break;
	std::vector<float> pcm = FirResampler6::interpolate(shim::txOut);
	float peak = 0;
	for (float v : pcm) peak = std::max(peak, std::fabs(v));
	if (peak > 0)
		for (float &v : pcm) v /= peak;
	if (echo) {
		echo->clear();
		for (size_t i = 0; i < shim::txTaken.size() && i < bytes.size(); i++)
			echo->push_back({shim::txTaken[i] * 6, (uint8_t)bytes[i]});
	}
	shim::txOut.clear();
	shim::txTaken.clear();
	return pcm;
}

// ---------------------------------------------------------------- streaming transmitter
// y[6j + p] = 6 * sum_i h[p + 6i] * x[j - i]: the interpolator above made causal (it lags by
// NTAPS/2 samples at 48 kHz), so each piece needs nothing from the next. (As RTTY's and Olivia's.)
std::vector<float> MT63Core::upStream(const std::vector<double> &in)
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
			out.push_back((float)(6 * acc * TX_SCALE));
		}
	}
	return out;
}

void MT63Core::txStart(double hz)
{
	txHz_ = hz;
	tx_.reset(newTransmitter(hz));
	upHist_.assign(NTAPS / 6 + 1, 0.0);
}

void MT63Core::txEnd() { tx_.reset(); }

std::vector<float> MT63Core::txAdd(const std::string &bytes, size_t minSamples, bool finish, std::vector<long> *starts)
{
	if (starts) starts->assign(bytes.size(), -1);
	if (!tx_) return {};
	shim::txOut.clear();
	shim::txTaken.clear();
	for (char c : bytes) shim::txQueue.push_back((unsigned char)c);
	shim::txFrequency = txHz_;
	shim::txIdle = true;
	// A byte a call (the first call also makes the start tones).
	for (size_t guard = 0; !shim::txQueue.empty() && guard < bytes.size() + 10; guard++) tx_->tx_process();
	while (shim::txOut.size() * 6 < minSamples) tx_->tx_process();   // idle: a null a call
	bool done = false;
	if (finish) {
		shim::txIdle = false;
		for (int guard = 0; guard < 10; guard++)
			if (tx_->tx_process() < 0) break;   // the interleave flushed with nulls, the jamming symbol
		done = true;
	}
	shim::txIdle = false;
	std::vector<float> pcm = upStream(shim::txOut);
	if (starts) {
		size_t n = std::min(shim::txTaken.size(), bytes.size());
		for (size_t i = 0; i < n; i++) (*starts)[i] = (long)shim::txTaken[i] * 6 + NTAPS / 2;
	}
	if (done) {
		std::vector<float> tail = upStream(std::vector<double>(upHist_.size(), 0.0));
		pcm.insert(pcm.end(), tail.begin(), tail.end());
		tx_.reset();
	}
	shim::txOut.clear();
	shim::txTaken.clear();
	return pcm;
}
