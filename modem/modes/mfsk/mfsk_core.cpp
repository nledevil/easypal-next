// See mfsk_core.h. Licence: GPL-3.0-or-later.
#include "mfsk_core.h"

#include <cmath>
#include <numeric>

#include "mfsk.h"
#include "shim_io.h"

// ---------------------------------------------------------------- the submodes
// fldigi's numbers for each (mfsk::mfsk in mfsk.cxx).
namespace {
struct Submode { const char *name; trx_mode mode; MfskInfo info; };
const Submode SUBMODES[] = {
	{ "MFSK4",    MODE_MFSK4,    { 8000, 32, 8000.0 / 2048, 2048, 5, 5 } },
	{ "MFSK8",    MODE_MFSK8,    { 8000, 32, 8000.0 / 1024, 1024, 5, 5 } },
	{ "MFSK11",   MODE_MFSK11,   { 11025, 16, 11025.0 / 1024, 1024, 4, 10 } },
	{ "MFSK16",   MODE_MFSK16,   { 8000, 16, 8000.0 / 512, 512, 4, 10 } },
	{ "MFSK22",   MODE_MFSK22,   { 11025, 16, 11025.0 / 512, 512, 4, 10 } },
	{ "MFSK31",   MODE_MFSK31,   { 8000, 8, 8000.0 / 256, 256, 3, 10 } },
	{ "MFSK32",   MODE_MFSK32,   { 8000, 16, 8000.0 / 256, 256, 4, 10 } },
	{ "MFSK64",   MODE_MFSK64,   { 8000, 16, 8000.0 / 128, 128, 4, 10 } },
	{ "MFSK128",  MODE_MFSK128,  { 8000, 16, 8000.0 / 64, 64, 4, 20 } },
	{ "MFSK64L",  MODE_MFSK64L,  { 8000, 16, 8000.0 / 128, 128, 4, 400 } },
	{ "MFSK128L", MODE_MFSK128L, { 8000, 16, 8000.0 / 64, 64, 4, 800 } },
};

const Submode &submodeOf(const std::string &name)
{
	for (const Submode &s : SUBMODES)
		if (name == s.name) return s;
	return SUBMODES[3];   // MFSK16
}

// The parts of fldigi's mfsk the core reads that it keeps to itself.
class ShimMfsk : public mfsk {
public:
	explicit ShimMfsk(trx_mode m) : mfsk(m) {}
	int symbolSamples() const { return symlen; }
};

// fldigi's transmitter writes cosines of amplitude 1; the filter's ringing adds a little.
const double TX_SCALE = 1 / 1.02;
}

bool mfskInfo(const std::string &submode, MfskInfo *info)
{
	for (const Submode &s : SUBMODES)
		if (submode == s.name) {
			if (info) *info = s.info;
			return true;
		}
	return false;
}

// ---------------------------------------------------------------- resampling
Resampler::Resampler(int inRate, int outRate) : inRate_(inRate), outRate_(outRate)
{
	long long g = std::gcd(inRate, outRate);
	L_ = outRate / g;
	M_ = inRate / g;
	const double D = DELAY_S;
	taps_ = (int)ceil(2 * D * inRate) + 1;
	const double fc = std::min(inRate, outRate) / 2.0;
	table_.assign((size_t)(L_ * taps_), 0.0);
	for (long long phi = 0; phi < L_; phi++) {
		double *h = &table_[(size_t)(phi * taps_)];
		double sum = 0;
		for (int j = 0; j < taps_; j++) {
			// tap j weighs input n - j, (phi / L + j) input samples before the output's time
			double tau = ((double)phi / L_ + j) / inRate - D;
			if (fabs(tau) > D) continue;
			double x = 2 * fc * tau;
			double sinc = x == 0 ? 1 : sin(M_PI * x) / (M_PI * x);
			double w = 0.42 + 0.5 * cos(M_PI * tau / D) + 0.08 * cos(2 * M_PI * tau / D);
			h[j] = sinc * w;
			sum += h[j];
		}
		for (int j = 0; j < taps_; j++) h[j] /= sum;   // unity gain at DC, every phase
	}
	reset();
}

void Resampler::reset()
{
	hist_.assign(taps_, 0.0);   // silence before the first sample
	histStart_ = -taps_;
	inCount_ = 0;
	outCount_ = 0;
}

void Resampler::produce(std::vector<double> &out)
{
	for (;;) {
		long long pos = outCount_ * M_;
		long long n = pos / L_;
		if (n >= inCount_) break;
		long long phi = pos % L_;
		const double *h = &table_[(size_t)(phi * taps_)];
		const double *x = hist_.data() + (n - histStart_);   // x[-j] is input n - j
		double acc = 0;
		for (int j = 0; j < taps_; j++) acc += h[j] * x[-j];
		out.push_back(acc);
		outCount_++;
	}
	// Keep what the next output needs.
	long long need = (outCount_ * M_) / L_ - taps_;
	if (need - histStart_ > 8192) {
		hist_.erase(hist_.begin(), hist_.begin() + (need - histStart_));
		histStart_ = need;
	}
}

void Resampler::push(const double *in, size_t n, std::vector<double> &out)
{
	hist_.insert(hist_.end(), in, in + n);
	inCount_ += n;
	produce(out);
}

void Resampler::push(const float *in, size_t n, std::vector<double> &out)
{
	hist_.insert(hist_.end(), in, in + n);
	inCount_ += n;
	produce(out);
}

// ---------------------------------------------------------------- the receiver
struct MfskCore::Tx {
	std::unique_ptr<modem> m;
	std::unique_ptr<Resampler> up;   // the modem's rate to 48 kHz
	double hz = 1500;
	int rate = 8000;
	long long samples = 0;           // at the modem's rate, put out so far
	long long out48 = 0;             // at 48 kHz, put out so far
};

MfskCore::MfskCore()
{
	applySettings();
	makeReceiver(1500);
}

MfskCore::~MfskCore() = default;

MfskInfo MfskCore::info() const { return submodeOf(cfg_.submode).info; }

void MfskCore::applySettings()
{
	progStatus.afconoff = cfg_.afc;
	progStatus.sqlonoff = cfg_.squelch;
	progStatus.sldrSquelchValue = cfg_.squelchLevel;
	wf->setReverse(cfg_.reverse);
}

void MfskCore::makeReceiver(double hz)
{
	rx_.reset();
	const Submode &s = submodeOf(cfg_.submode);
	rx_.reset(new ShimMfsk(s.mode));
	if (!dec_ || dec_->outRate() != s.info.samplerate) dec_.reset(new Resampler(48000, s.info.samplerate));
	dec_->reset();
	bufIn_.clear();
	wf->setCarrier((int)lround(hz));
	rx_->init();          // rx_init(), the reverse from the waterfall, and set_freq(wf->Carrier())
	rx_->set_freq(hz);
	shim::metric = 0;
	shim::snrDb = -99;
}

void MfskCore::configure(const MfskConfig &c)
{
	bool remake = submodeOf(c.submode).mode != submodeOf(cfg_.submode).mode;
	cfg_ = c;
	cfg_.submode = submodeOf(c.submode).name;
	applySettings();
	if (remake) makeReceiver(modem::frequency);
	else rx_->set_reverse(cfg_.reverse);
}

void MfskCore::setFrequency(double hz)
{
	wf->setCarrier((int)lround(hz));
	rx_->set_freq(hz);
	rx_->set_sigsearch(SIGSEARCH);   // as a click on fldigi's waterfall: the AFC starts again
}

double MfskCore::frequency() const { return modem::frequency; }
double MfskCore::metric() const { return shim::metric; }
double MfskCore::snr() const { return shim::snrDb; }

void MfskCore::reset() { makeReceiver(modem::frequency); }

std::string MfskCore::push(const float *samples, size_t n)
{
	const size_t BLOCK = 512;   // fldigi's sound-card block
	dec_->push(samples, n, bufIn_);
	size_t used = 0;
	while (bufIn_.size() - used >= BLOCK) {
		rx_->rx_process(bufIn_.data() + used, (int)BLOCK);
		used += BLOCK;
	}
	bufIn_.erase(bufIn_.begin(), bufIn_.begin() + used);
	std::string out;
	out.swap(shim::rxText);
	return out;
}

// ---------------------------------------------------------------- the transmitter

std::unique_ptr<MfskCore::Tx> MfskCore::newTx(double hz) const
{
	std::unique_ptr<Tx> t(new Tx);
	const Submode &s = submodeOf(cfg_.submode);
	t->hz = hz;
	t->rate = s.info.samplerate;
	shim::txFrequency = hz;
	t->m.reset(new ShimMfsk(s.mode));
	t->m->set_reverse(cfg_.reverse);
	t->m->tx_init();
	t->up.reset(new Resampler(t->rate, 48000));
	return t;
}

std::vector<float> MfskCore::run(Tx &t, const std::string &bytes, size_t minSamples, bool finish, std::vector<long> *starts)
{
	if (starts) starts->assign(bytes.size(), -1);
	shim::txOut.clear();
	shim::txTaken.clear();
	shim::txQueue.clear();
	std::vector<size_t> index;   // the byte of each queued entry
	for (size_t i = 0; i < bytes.size(); i++) {
		unsigned char c = bytes[i];
		if (c == 0x05) continue;   // fldigi's picture start: the pictures are left out
		shim::txQueue.push_back(c);
		index.push_back(i);
	}
	shim::txFrequency = t.hz;
	shim::txIdle = true;
	active_modem = t.m.get();
	// One byte a call once the preamble is out; a byte takes at most 15 bits, 8 symbols.
	for (size_t guard = 0; !shim::txQueue.empty() && guard < bytes.size() + 10; guard++) t.m->tx_process();
	shim::txQueue.clear();
	while ((double)shim::txOut.size() * 48000 / t.rate < minSamples) t.m->tx_process();   // idle
	bool done = false;
	if (finish) {
		shim::txIdle = false;
		for (int guard = 0; guard < 100; guard++)
			if (t.m->tx_process() < 0) break;   // CR EOT CR, the flush, the end
		done = true;
		// fldigi's soft stop shapes the last symbols, but only when they come out whole: MFSK4 and
		// MFSK8 (5 bits a symbol) end at full strength, and MFSK31 (3) sends a symbol or two after
		// it. The last 10 ms are faded out, so the end doesn't click.
		size_t n = std::min(shim::txOut.size(), (size_t)(t.rate / 100));
		double *end = shim::txOut.data() + shim::txOut.size() - n;
		for (size_t i = 0; i < n; i++) end[i] *= 0.5 * (1 + cos(M_PI * (i + 1) / n));
	}
	shim::txIdle = false;
	std::vector<double> y;
	t.up->push(shim::txOut.data(), shim::txOut.size(), y);
	if (done) {
		// the filter's tail: half its length and a little
		std::vector<double> zeros((size_t)ceil(2 * Resampler::DELAY_S * t.rate) + 2, 0.0);
		t.up->push(zeros.data(), zeros.size(), y);
	}
	if (starts) {
		// A byte starts going out with the first symbol written after it was taken, which the
		// resampler delays by half its filter.
		for (size_t k = 0; k < shim::txTaken.size() && k < index.size(); k++) {
			double secs = (double)(t.samples + (long long)shim::txTaken[k]) / t.rate + Resampler::DELAY_S;
			(*starts)[index[k]] = (long)(llround(secs * 48000) - t.out48);
		}
	}
	t.samples += shim::txOut.size();
	t.out48 += y.size();
	std::vector<float> pcm(y.size());
	for (size_t i = 0; i < y.size(); i++) pcm[i] = (float)(y[i] * TX_SCALE);
	shim::txOut.clear();
	shim::txTaken.clear();
	return pcm;
}

std::vector<float> MfskCore::encode(const std::string &bytes, double hz, std::vector<long> *echo)
{
	// A transmitter of its own, which leaves the receiver and any stream alone.
	std::unique_ptr<Tx> t = newTx(hz);
	std::vector<float> pcm = run(*t, bytes, 0, true, echo);
	if (tx_) active_modem = tx_->m.get();
	return pcm;
}

void MfskCore::txStart(double hz) { tx_ = newTx(hz); }

void MfskCore::txEnd() { tx_.reset(); }

std::vector<float> MfskCore::txAdd(const std::string &bytes, size_t minSamples, bool finish, std::vector<long> *starts)
{
	if (!tx_) {
		if (starts) starts->assign(bytes.size(), -1);
		return {};
	}
	std::vector<float> pcm = run(*tx_, bytes, minSamples, finish, starts);
	if (finish) tx_.reset();
	return pcm;
}
