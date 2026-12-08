// See mfsk_core.h. Licence: GPL-3.0-or-later.
#include "mfsk_core.h"

#include <algorithm>
#include <cmath>
#include <complex>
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
	void setTxSpp(int spp) { TXspp = spp; }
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
	// A picture being received is cut short.
	if (picRx && picRx->active) {
		picRx->active = false;
		picRx->cut = true;
	}
	rx_.reset();
	const Submode &s = submodeOf(cfg_.submode);
	rx_.reset(new ShimMfsk(s.mode));
	if (!dec_ || dec_->outRate() != s.info.samplerate) dec_.reset(new Resampler(48000, s.info.samplerate));
	dec_->reset();
	bufIn_.clear();
	heard_.clear();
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

double MfskCore::setFrequency(double hz, bool search)
{
	if (search) {
		Search s = searchNear(hz);
		if (s.found) hz = s.hz;
	}
	wf->setCarrier((int)lround(hz));
	rx_->set_freq(hz);
	rx_->set_sigsearch(SIGSEARCH);   // as a click on fldigi's waterfall: the AFC starts again
	return modem::frequency;
}

// ---------------------------------------------------------------- the search
namespace {
// An in-place radix-2 FFT (n a power of 2).
void fft(std::vector<std::complex<double>> &a)
{
	const size_t n = a.size();
	for (size_t i = 1, j = 0; i < n; i++) {
		size_t bit = n >> 1;
		for (; j & bit; bit >>= 1) j ^= bit;
		j ^= bit;
		if (i < j) std::swap(a[i], a[j]);
	}
	for (size_t len = 2; len <= n; len <<= 1) {
		const std::complex<double> w = std::polar(1.0, -2 * M_PI / (double)len);
		for (size_t i = 0; i < n; i += len) {
			std::complex<double> wk = 1;
			for (size_t k = 0; k < len / 2; k++) {
				std::complex<double> u = a[i + k], v = a[i + k + len / 2] * wk;
				a[i + k] = u + v;
				a[i + k + len / 2] = u - v;
				wk *= w;
			}
		}
	}
}

// How much audio the search looks back over, at the modem's rate.
size_t heardSamples(const MfskInfo &in) { return (size_t)std::max(8 * in.samplerate, 48 * in.symlen); }
}

MfskCore::Search MfskCore::searchNear(double hz) const
{
	const MfskInfo in = info();
	const double sp = in.spacing, bw = (in.tones - 1) * sp, width = in.tones * sp;
	const size_t N = 4 * (size_t)in.symlen;   // a bin is a quarter of a spacing
	Search none = { false, hz, 0 };
	if (heard_.size() < N) return none;
	// The averaged power spectrum (Welch: Hann windows, half overlapped), newest audio first.
	const size_t bins = N / 2 + 1;
	std::vector<double> P(bins, 0.0), win(N);
	for (size_t i = 0; i < N; i++) win[i] = 0.5 - 0.5 * cos(2 * M_PI * (double)i / (double)N);
	std::vector<std::complex<double>> a(N);
	for (size_t end = heard_.size(); end >= N; end -= N / 2) {
		const double *x = heard_.data() + end - N;
		for (size_t i = 0; i < N; i++) a[i] = x[i] * win[i];
		fft(a);
		for (size_t k = 0; k < bins; k++) P[k] += std::norm(a[k]);
		if (end < N + N / 2) break;
	}
	const double df = (double)in.samplerate / (double)N;
	const double nyq = in.samplerate / 2.0;
	auto at = [&](double f) {   // the spectrum at f, between bins
		double b = f / df;
		if (b < 0 || b >= bins - 1) return 0.0;
		size_t i = (size_t)b;
		double t = b - (double)i;
		return P[i] * (1 - t) + P[i + 1] * t;
	};
	// The noise: the median bin around the search (the signal fills at most a third of it).
	const double reach = width / 2 + 2 * sp;
	{
		size_t a0 = (size_t)std::max(1.0, (hz - reach - width) / df), a1 = (size_t)std::min(bins - 2.0, (hz + reach + width) / df);
		if (a1 <= a0 + 8) return none;
		std::vector<double> v(P.begin() + a0, P.begin() + a1 + 1);
		std::nth_element(v.begin(), v.begin() + v.size() / 2, v.end());
		none.level = v[v.size() / 2];   // the noise, for now
	}
	const double noise = none.level;
	none.level = 0;
	if (!(noise > 0)) return none;
	// The comb of tones, stepped an eighth of a bin at a time; the signal kept within 0..nyquist.
	auto comb = [&](double c) {
		double sum = 0;
		for (int k = 0; k < in.tones; k++) sum += at(c - bw / 2 + k * sp);
		return sum;
	};
	double best = -1, bestHz = hz;
	const double lo = std::max(hz - reach, bw / 2 + sp), hi = std::min(hz + reach, nyq - bw / 2 - sp);
	for (double c = lo; c <= hi; c += df / 8) {
		double sum = comb(c);
		if (sum > best) { best = sum; bestHz = c; }
	}
	if (best < 0) return none;
	Search s = { false, bestHz, best / in.tones / noise };
	s.found = s.level > SEARCH_LEVEL;
	// A signal just out of reach overlaps the comb's end: going on past the reach, the comb would
	// cover more of it. Only a whole signal counts (the comb at its best over half its width).
	for (double c = bestHz - width / 2; s.found && c <= bestHz + width / 2; c += df / 2)
		if (c >= bw / 2 && c <= nyq - bw / 2 && comb(c) > best * 1.02) s.found = false;
	if (!s.found) {
		s.hz = hz;
		return s;
	}
	// Until every tone has been sent (a few seconds of MFSK16, longer in the slow modes), the comb
	// covers the tones heard at several places a spacing apart, all about as good: of those (within
	// a quarter of a tone's average power), the one nearest the click.
	const double excess = best - in.tones * noise, tol = 0.05 * excess / in.tones;
	for (int j = -(in.tones - 1); j < in.tones; j++) {
		double c = bestHz + j * sp;
		if (j == 0 || c < lo - df || c > hi + df) continue;
		if (comb(c) - in.tones * noise >= excess - tol && fabs(c - hz) < fabs(s.hz - hz)) s.hz = c;
	}
	return s;
}

double MfskCore::frequency() const { return modem::frequency; }
double MfskCore::metric() const { return shim::metric; }
double MfskCore::snr() const { return shim::snrDb; }

void MfskCore::reset() { makeReceiver(modem::frequency); }

std::string MfskCore::push(const float *samples, size_t n)
{
	const size_t BLOCK = 512;   // fldigi's sound-card block
	const size_t had = bufIn_.size();
	dec_->push(samples, n, bufIn_);
	// Kept for the search, the last few seconds.
	heard_.insert(heard_.end(), bufIn_.begin() + had, bufIn_.end());
	const size_t keep = heardSamples(info());
	if (heard_.size() > keep + keep / 4) heard_.erase(heard_.begin(), heard_.end() - keep);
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

// ---------------------------------------------------------------- pictures
MfskCore::Picture MfskCore::picture() const
{
	Picture p = { 0, false, false, false, false, 0, 0, 0 };
	if (!picRx) return p;
	p.serial = picRx->serial;
	p.active = picRx->active;
	p.done = picRx->done;
	p.cut = picRx->cut;
	// Colour or grey: fldigi's receiver keeps that only until the next character, but a grey
	// picture has the same byte in red, green and blue.
	if (picColorSerial_ != p.serial) {
		picColorSerial_ = p.serial;
		picColorScanned_ = 0;
		picColor_ = false;
	}
	for (int &i = picColorScanned_; !picColor_ && i + 2 < picRx->extent; i += 3)
		picColor_ = picRx->rgb[i] != picRx->rgb[i + 1] || picRx->rgb[i] != picRx->rgb[i + 2];
	p.color = picColor_;
	p.w = picRx->width;
	p.h = picRx->height;
	const int rowBytes = 3 * p.w;
	p.rows = rowBytes ? std::min(p.h, (picRx->extent + rowBytes - 1) / rowBytes) : 0;
	return p;
}

std::string MfskCore::pictureRows(int from) const
{
	Picture p = picture();
	if (!picRx || from < 0 || from >= p.rows) return std::string();
	const size_t a = (size_t)from * 3 * p.w, b = (size_t)p.rows * 3 * p.w;
	return std::string(picRx->rgb.begin() + a, picRx->rgb.begin() + b);
}

bool MfskCore::canPicture() const { return (rx_->get_cap() & modem::CAP_IMG) != 0; }

size_t MfskCore::pictureStart(const uint8_t *rgb, int w, int h, bool color, int spp, double hz)
{
	picTx_ = newTx(hz);
	picOut_.clear();
	picPos_ = 0;
	picTail_ = false;
	ShimMfsk *m = static_cast<ShimMfsk *>(picTx_->m.get());
	if (!(m->get_cap() & modem::CAP_IMG) || w <= 0 || h <= 0 || w > 4095 || h > 4095) {
		picTx_.reset();
		if (tx_) active_modem = tx_->m.get();
		return 0;
	}
	// As fldigi's picture window: the picture, the speed, then Send colour or grey.
	mfskPicSetImage(rgb, w, h);
	setpicture_link(m);
	m->setTxSpp(spp == 2 || spp == 4 ? spp : 8);
	if (color) pic_TxSendColor(); else pic_TxSendGrey();
	shim::txOut.clear();
	shim::txTaken.clear();
	shim::txQueue.clear();
	shim::txFrequency = hz;
	shim::txIdle = false;
	active_modem = m;
	// The preamble, CR STX CR, the header, the picture, CR EOT CR and the flush.
	for (int guard = 0; guard < 1000; guard++)
		if (m->tx_process() < 0) break;
	// The last 10 ms faded out, as a text over's.
	size_t n = std::min(shim::txOut.size(), (size_t)(picTx_->rate / 100));
	double *end = shim::txOut.data() + shim::txOut.size() - n;
	for (size_t i = 0; i < n; i++) end[i] *= 0.5 * (1 + cos(M_PI * (i + 1) / n));
	picOut_.assign(shim::txOut.begin(), shim::txOut.end());
	shim::txOut.clear();
	shim::txOut.shrink_to_fit();
	shim::txTaken.clear();
	setpicture_link(static_cast<mfsk *>(rx_.get()));
	if (tx_) active_modem = tx_->m.get();
	return (size_t)ceil(((double)picOut_.size() / picTx_->rate + 2 * Resampler::DELAY_S) * 48000);
}

std::vector<float> MfskCore::picturePull(size_t max)
{
	std::vector<double> y;
	if (!picTx_ || picTail_) return {};
	const int rate = picTx_->rate;
	size_t take = std::min(picOut_.size() - picPos_, (size_t)((double)max * rate / 48000));
	if (take) {
		std::vector<double> x(picOut_.begin() + picPos_, picOut_.begin() + picPos_ + take);
		picTx_->up->push(x.data(), x.size(), y);
		picPos_ += take;
	}
	if (picPos_ >= picOut_.size() && !picTail_) {
		std::vector<double> zeros((size_t)ceil(2 * Resampler::DELAY_S * rate) + 2, 0.0);
		picTx_->up->push(zeros.data(), zeros.size(), y);
		picTail_ = true;
	}
	std::vector<float> pcm(y.size());
	for (size_t i = 0; i < y.size(); i++) pcm[i] = (float)(y[i] * TX_SCALE);
	return pcm;
}

void MfskCore::pictureEnd()
{
	picTx_.reset();
	picOut_.clear();
	picOut_.shrink_to_fit();
	picPos_ = 0;
	picTail_ = false;
}
