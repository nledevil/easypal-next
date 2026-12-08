// See hell_core.h. Licence: GPL-3.0-or-later.
#include "hell_core.h"

#include <cmath>
#include <numeric>

#include "feld.h"
#include "shim_io.h"

void shimSetTxFrequency(double hz);   // fldigi_shim.cpp

// ---------------------------------------------------------------- resampling (THOR's)
Resampler::Resampler(int fin, int fout) : fin_(fin), fout_(fout)
{
	int g = std::gcd(fin, fout);
	L_ = fout / g;
	M_ = fin / g;
	H_ = (int)std::ceil(0.003 * fin);
	const double fc = std::min(3800.0, 0.45 * std::min(fin, fout)) / fin;   // cycles an input sample
	table_.assign((size_t)L_ * 2 * H_, 0.0);
	for (int r = 0; r < L_; r++) {
		double *t = &table_[(size_t)r * 2 * H_];
		double sum = 0;
		for (int j = 0; j < 2 * H_; j++) {
			// tap j weighs input k0 - H + 1 + j for an output at k0 + r/L
			double tau = (H_ - 1 - j) + (double)r / L_;
			if (std::fabs(tau) >= H_) continue;
			double s = std::fabs(tau) < 1e-12 ? 2 * fc : std::sin(2 * M_PI * fc * tau) / (M_PI * tau);
			double w = 0.42 + 0.5 * std::cos(M_PI * tau / H_) + 0.08 * std::cos(2 * M_PI * tau / H_);
			t[j] = s * w;
			sum += t[j];
		}
		for (int j = 0; j < 2 * H_; j++) t[j] /= sum;
	}
	reset();
}

void Resampler::reset()
{
	buf_.assign(H_, 0.0);   // silence before the start
	bufStart_ = -H_;
	n_ = 0;
}

void Resampler::run(std::vector<double> &out, long long limit)
{
	for (;;) {
		long long p = n_ * M_;
		long long k0 = p / L_;
		int r = (int)(p % L_);
		if (k0 + H_ >= inEnd() || k0 >= limit) break;
		const double *t = &table_[(size_t)r * 2 * H_];
		const double *x = &buf_[(size_t)(k0 - H_ + 1 - bufStart_)];
		double acc = 0;
		for (int j = 0; j < 2 * H_; j++) acc += t[j] * x[j];
		out.push_back(acc);
		n_++;
	}
	long long keep = (n_ * M_) / L_ - H_ + 1;
	if (keep - bufStart_ > 8192) {
		buf_.erase(buf_.begin(), buf_.begin() + (size_t)(keep - bufStart_));
		bufStart_ = keep;
	}
}

void Resampler::process(const double *in, size_t n, std::vector<double> &out)
{
	buf_.insert(buf_.end(), in, in + n);
	run(out, inEnd());
}

void Resampler::flush(std::vector<double> &out)
{
	long long end = inEnd();
	buf_.insert(buf_.end(), (size_t)H_, 0.0);
	run(out, end);
}

// ---------------------------------------------------------------- the modem
// fldigi's feld, with what the core reads of it. fldigi makes the receive filter from the
// settings' slider (HELL_BW) the first time rx_process finds it differs from the mode's default
// that restart() made (and from then on whenever the slider moves); refilter() has it do that
// on the next call even when they are equal, so the filter is always the slider's.
class HellModem : public feld {
public:
	explicit HellModem(trx_mode m) : feld(m) { default_ = filter_bandwidth; }
	double defaultFilter() const { return default_; }
	void refilter() { filter_bandwidth = -1; }
	double agcLevel() const { return agc; }
	int columnHeight() const { return 2 * RxColumnLen; }
	double pixelRate() const { return txpixrate; }
private:
	double default_;
};

struct ModeDef { const char *id; trx_mode mode; };
static const ModeDef MODES[] = {
	{ "feld", MODE_FELDHELL }, { "slow", MODE_SLOWHELL }, { "x5", MODE_HELLX5 }, { "x9", MODE_HELLX9 },
	{ "fsk245", MODE_FSKH245 }, { "fsk105", MODE_FSKH105 }, { "hell80", MODE_HELL80 },
};

static const ModeDef *findMode(const std::string &id)
{
	for (const ModeDef &m : MODES)
		if (id == m.id) return &m;
	return nullptr;
}

// A modem for the mode, initialised as fldigi does when a mode is picked (init(): the reverse from
// the waterfall, the frequency from its cursor, rx_init()).
static HellModem *newModem(const std::string &id)
{
	const ModeDef *d = findMode(id);
	if (!d) d = &MODES[0];
	HellModem *m = new HellModem(d->mode);
	m->init();
	return m;
}

// fldigi's transmitter puts out a peak of 1; the resampling filter's ringing adds a little.
static const double TX_SCALE = 1 / 1.02;

// ---------------------------------------------------------------- the core
struct HellCore::Tx {
	std::unique_ptr<HellModem> m;
	std::unique_ptr<Resampler> up;
	double hz = 1500;
	size_t samples = 0;    // samples the modem has put out (8000 Hz)
	size_t out = 0;        // samples put out at 48 kHz
};

HellCore::HellCore()
{
	applySettings();
	makeReceiver(1500);
}

HellCore::~HellCore() = default;

bool HellCore::known(const std::string &mode) const { return findMode(mode) != nullptr; }

void HellCore::applySettings()
{
	progStatus.sqlonoff = cfg_.squelch;
	progStatus.sldrSquelchValue = cfg_.squelchLevel;
	progdefaults.HellRcvHeight = CLAMP(cfg_.rxHeight, 14, 42) & ~1;
	progdefaults.HellRcvWidth = CLAMP(cfg_.rxWidth, 1, 4);
	progdefaults.HellBlackboard = cfg_.blackboard;
	progdefaults.hellagc = CLAMP(cfg_.agc, 1, 3);
	progdefaults.feldfontnbr = CLAMP(cfg_.font, 0, 14);
	progdefaults.HellXmtWidth = CLAMP(cfg_.txWidth, 1, 3);
	progdefaults.HellPulseFast = CLAMP(cfg_.pulse, 0, 3);
	progdefaults.HellXmtIdle = cfg_.idleDots;
	if (rx_) progdefaults.HELL_BW = cfg_.filterHz > 0 ? CLAMP(cfg_.filterHz, 10.0, 4000.0) : defaultFilter_;
	wf->setReverse(cfg_.reverse);
}

void HellCore::makeReceiver(double hz)
{
	rx_.reset();
	wf->setCarrier((int)lround(hz));
	rx_.reset(newModem(cfg_.mode));
	defaultFilter_ = rx_->defaultFilter();
	applySettings();
	rx_->refilter();
	dec_.reset(new Resampler(48000, rx_->get_samplerate()));
	buf_.clear();
	shim::columns.clear();
	shim::metric = 0;
}

void HellCore::configure(const HellConfig &c)
{
	HellConfig n = c;
	if (!findMode(n.mode)) n.mode = cfg_.mode;
	bool remake = n.mode != cfg_.mode || (CLAMP(n.rxHeight, 14, 42) & ~1) != (CLAMP(cfg_.rxHeight, 14, 42) & ~1);
	cfg_ = n;
	applySettings();
	if (remake) makeReceiver(modem::frequency);
	else rx_->set_reverse(cfg_.reverse);
}

void HellCore::setFrequency(double hz)
{
	wf->setCarrier((int)lround(hz));
	rx_->set_freq(hz);
}

double HellCore::frequency() const { return modem::frequency; }
double HellCore::metric() const { return shim::metric; }
double HellCore::level() const { return rx_->agcLevel(); }
int HellCore::columnHeight() const { return rx_->columnHeight(); }
double HellCore::pixelRate() const { return rx_->pixelRate(); }
double HellCore::bandwidth() const { return rx_->get_bandwidth(); }
double HellCore::defaultFilter() const { return defaultFilter_; }

void HellCore::reset() { makeReceiver(modem::frequency); }

std::vector<uint8_t> HellCore::push(const float *samples, size_t n)
{
	std::vector<double> in(samples, samples + n);
	buf_.clear();
	dec_->process(in.data(), in.size(), buf_);
	if (!buf_.empty()) rx_->rx_process(buf_.data(), (int)buf_.size());
	std::vector<uint8_t> out;
	out.swap(shim::columns);
	return out;
}

std::vector<int> HellCore::glyph(int font, int ch)
{
	int keep = progdefaults.feldfontnbr;
	progdefaults.feldfontnbr = CLAMP(font, 0, 14);
	std::vector<int> cols;
	for (int col = 0; col < 16; col++) {
		int bits = rx_->get_font_data((unsigned char)ch, col);
		if (bits < 0) break;
		cols.push_back(bits);
	}
	progdefaults.feldfontnbr = keep;
	return cols;
}

// ---------------------------------------------------------------- transmitting
// fldigi's transmitter also paints what it sends into its own raster (send_symbol runs its
// receiver on it); those columns are the transmitter's, not what was heard, so they are dropped.
struct KeepRx {
	std::vector<uint8_t> columns;
	double metric;
	KeepRx() : metric(shim::metric) { columns.swap(shim::columns); }
	~KeepRx() { columns.swap(shim::columns); shim::metric = metric; }
};

static std::unique_ptr<HellCore::Tx> startTx(const HellConfig &cfg, double hz)
{
	KeepRx keep;
	std::unique_ptr<HellCore::Tx> t(new HellCore::Tx);
	t->hz = hz;
	shimSetTxFrequency(hz);
	double rxHz = modem::frequency;
	t->m.reset(newModem(cfg.mode));   // init() puts the shared modem::frequency at the cursor: the receiver's
	modem::frequency = rxHz;
	t->m->set_reverse(cfg.reverse);
	t->m->tx_init();
	t->up.reset(new Resampler(t->m->get_samplerate(), 48000));
	return t;
}

static std::vector<float> addTx(HellCore::Tx &t, const std::string &bytes, size_t minSamples, bool finish,
	std::vector<long> *starts)
{
	KeepRx keep;
	if (starts) starts->assign(bytes.size(), -1);
	const int sr = t.m->get_samplerate();
	double rxHz = modem::frequency;
	shimSetTxFrequency(t.hz);
	shim::txOut.clear();
	shim::txTaken.clear();
	shim::txBase = t.samples;
	for (char c : bytes) shim::txQueue.push_back((unsigned char)c);
	shim::txIdle = true;
	// The three dots first (the first piece), then a character a call, each sent there and then.
	for (size_t guard = 0; !shim::txQueue.empty() && guard < bytes.size() + 16; guard++) t.m->tx_process();
	// Idle: two blank columns (or a dot) a call.
	while (shim::txOut.size() * 48000.0 / sr < minSamples) t.m->tx_process();
	if (finish) {
		shim::txIdle = false;
		for (int guard = 0; guard < 64; guard++)
			if (t.m->tx_process() < 0) break;   // three dots and a space
	}
	shim::txIdle = false;
	shim::txQueue.clear();
	modem::frequency = rxHz;
	std::vector<double> pcm48;
	t.up->process(shim::txOut.data(), shim::txOut.size(), pcm48);
	if (finish) t.up->flush(pcm48);
	if (starts) {
		size_t n = std::min(shim::txTaken.size(), bytes.size());
		for (size_t i = 0; i < n; i++)
			(*starts)[i] = (long)llround(shim::txTaken[i] * 48000.0 / sr) - (long)t.out;
	}
	t.samples += shim::txOut.size();
	t.out += pcm48.size();
	shim::txOut.clear();
	shim::txTaken.clear();
	std::vector<float> pcm(pcm48.size());
	for (size_t i = 0; i < pcm48.size(); i++) pcm[i] = (float)(pcm48[i] * TX_SCALE);
	return pcm;
}

std::vector<float> HellCore::encode(const std::string &bytes, double hz, std::vector<long> *starts)
{
	std::unique_ptr<Tx> t = startTx(cfg_, hz);
	return addTx(*t, bytes, 0, true, starts);
}

void HellCore::txStart(double hz) { tx_ = startTx(cfg_, hz); }
void HellCore::txEnd() { tx_.reset(); }

std::vector<float> HellCore::txAdd(const std::string &bytes, size_t minSamples, bool finish, std::vector<long> *starts)
{
	if (!tx_) {
		if (starts) starts->assign(bytes.size(), -1);
		return {};
	}
	std::vector<float> pcm = addTx(*tx_, bytes, minSamples, finish, starts);
	if (finish) tx_.reset();
	return pcm;
}
