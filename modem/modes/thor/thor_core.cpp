// See thor_core.h. Licence: GPL-3.0-or-later.
#include "thor_core.h"

#include <cmath>
#include <numeric>

#include "thor.h"
#include "dominoex.h"
#include "shim_io.h"

void shimSetTxFrequency(double hz);   // fldigi_shim.cpp

// ---------------------------------------------------------------- resampling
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
	// Keep what the next output needs.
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
	// The outputs up to the input's end, with silence after it.
	long long end = inEnd();
	buf_.insert(buf_.end(), (size_t)H_, 0.0);
	run(out, end);
}

// ---------------------------------------------------------------- the submodes
struct ModeDef { const char *id; trx_mode mode; bool dominoex; };
static const ModeDef MODES[] = {
	{ "thor-micro", MODE_THORMICRO, false }, { "thor-4", MODE_THOR4, false }, { "thor-5", MODE_THOR5, false },
	{ "thor-8", MODE_THOR8, false }, { "thor-11", MODE_THOR11, false }, { "thor-16", MODE_THOR16, false },
	{ "thor-22", MODE_THOR22, false }, { "thor-25", MODE_THOR25, false }, { "thor-32", MODE_THOR32, false },
	{ "thor-44", MODE_THOR44, false }, { "thor-56", MODE_THOR56, false }, { "thor-25x4", MODE_THOR25x4, false },
	{ "thor-50x1", MODE_THOR50x1, false }, { "thor-50x2", MODE_THOR50x2, false }, { "thor-100", MODE_THOR100, false },
	{ "dominoex-micro", MODE_DOMINOEXMICRO, true }, { "dominoex-4", MODE_DOMINOEX4, true }, { "dominoex-5", MODE_DOMINOEX5, true },
	{ "dominoex-8", MODE_DOMINOEX8, true }, { "dominoex-11", MODE_DOMINOEX11, true }, { "dominoex-16", MODE_DOMINOEX16, true },
	{ "dominoex-22", MODE_DOMINOEX22, true }, { "dominoex-44", MODE_DOMINOEX44, true }, { "dominoex-88", MODE_DOMINOEX88, true },
};

static const ModeDef *findMode(const std::string &id)
{
	for (const ModeDef &m : MODES)
		if (id == m.id) return &m;
	return nullptr;
}

// A modem for the submode, initialised as fldigi does when a mode is picked (thor's constructor
// calls init() itself; dominoex's leaves it to fldigi's trx thread).
static modem *newModem(const std::string &id)
{
	const ModeDef *d = findMode(id);
	if (!d) d = &MODES[5];
	modem *m;
	if (d->dominoex) m = new dominoex(d->mode);
	else m = new thor(d->mode);
	m->init();
	return m;
}

// fldigi's transmitters put out a peak of 1; the resampling filter's ringing adds a little.
static const double TX_SCALE = 1 / 1.02;

// ---------------------------------------------------------------- the core
struct ThorCore::Tx {
	std::unique_ptr<modem> m;
	std::unique_ptr<Resampler> up;
	double hz = 1500;
	size_t samples = 0;    // samples the modem has put out (its rate)
	size_t out = 0;        // samples put out at 48 kHz
};

ThorCore::ThorCore()
{
	applySettings();
	makeReceiver(1500);
}

ThorCore::~ThorCore() = default;

bool ThorCore::known(const std::string &mode) const { return findMode(mode) != nullptr; }

// The submodes that send pictures (fldigi's CAP_IMG, less THOR 25: see canPicture()).
static bool pictureMode(trx_mode m)
{
	return m == MODE_THOR11 || m == MODE_THOR16 || m == MODE_THOR22 || m == MODE_THOR32 || m == MODE_THOR44 || m == MODE_THOR56;
}

void ThorCore::applySettings()
{
	// THOR's picture submodes: our squelch on the text, fldigi's off (shim_io.h, fldigi_shim.cpp).
	const ModeDef *d = findMode(cfg_.mode);
	shim::ownSquelch = d && !d->dominoex && pictureMode(d->mode);
	shim::sqOn = cfg_.squelch;
	shim::sqLevel = cfg_.squelchLevel;
	progStatus.sqlonoff = shim::ownSquelch ? false : cfg_.squelch;
	progStatus.sldrSquelchValue = cfg_.squelchLevel;
	progdefaults.DOMINOEX_FEC = cfg_.fec;
	progdefaults.THORsecText = progdefaults.secText = cfg_.secText;
	wf->setReverse(cfg_.reverse);
}

void ThorCore::makeReceiver(double hz)
{
	// A picture being received is cut short.
	::picture *pic = thorRxPicture();
	if (pic->active) {
		pic->active = false;
		pic->cut = true;
	}
	rx_.reset();
	wf->setCarrier((int)lround(hz));
	trx_state = STATE_RX;
	rx_.reset(newModem(cfg_.mode));   // init(): the reverse from the waterfall, set_freq(wf->Carrier())
	thorPicSetReceiver(rx_.get());
	dec_.reset(new Resampler(48000, rx_->get_samplerate()));
	buf_.clear();
	shim::rxText.clear();
	shim::secText.clear();
	shim::held.clear();
	shim::metric = 0;
	shim::snrDb = -99;
	shim::errPct = -1;
}

void ThorCore::configure(const ThorConfig &c)
{
	ThorConfig n = c;
	if (!findMode(n.mode)) n.mode = cfg_.mode;
	bool remake = n.mode != cfg_.mode || n.fec != cfg_.fec;
	cfg_ = n;
	applySettings();
	if (remake) makeReceiver(modem::frequency);
	else rx_->set_reverse(cfg_.reverse);
}

void ThorCore::setFrequency(double hz)
{
	wf->setCarrier((int)lround(hz));
	rx_->set_freq(hz);
}

double ThorCore::frequency() const { return modem::frequency; }
double ThorCore::metric() const { return shim::metric; }
double ThorCore::snr() const { return shim::snrDb; }
int ThorCore::err() const { return shim::errPct; }
int ThorCore::sampleRate() const { return rx_->get_samplerate(); }
int ThorCore::symbolLength() const { return rx_->get_symlen(); }
double ThorCore::bandwidth() const { return rx_->get_bandwidth(); }

std::string ThorCore::secondary()
{
	std::string s;
	s.swap(shim::secText);
	return s;
}

void ThorCore::reset() { makeReceiver(modem::frequency); }

std::string ThorCore::push(const float *samples, size_t n)
{
	std::vector<double> in(samples, samples + n);
	buf_.clear();
	dec_->process(in.data(), in.size(), buf_);
	if (!buf_.empty()) rx_->rx_process(buf_.data(), (int)buf_.size());
	std::string out;
	out.swap(shim::rxText);
	return out;
}

// ---------------------------------------------------------------- transmitting
static std::unique_ptr<ThorCore::Tx> startTx(const ThorConfig &cfg, double hz)
{
	std::unique_ptr<ThorCore::Tx> t(new ThorCore::Tx);
	t->hz = hz;
	shimSetTxFrequency(hz);
	std::string rxText;
	rxText.swap(shim::rxText);   // init() runs the new modem's own receiver start: keep ours
	std::string sec = shim::secText;
	t->m.reset(newModem(cfg.mode));
	t->m->set_reverse(cfg.reverse);
	t->m->tx_init();
	shim::rxText.swap(rxText);
	shim::secText = sec;
	t->up.reset(new Resampler(t->m->get_samplerate(), 48000));
	return t;
}

// The bytes, idle up to minSamples, and with finish the end; see thor_core.h.
static std::vector<float> addTx(ThorCore::Tx &t, const std::string &bytes, size_t minSamples, bool finish,
	std::vector<long> *starts)
{
	if (starts) starts->assign(bytes.size(), -1);
	const int sr = t.m->get_samplerate();
	shimSetTxFrequency(t.hz);
	shim::txOut.clear();
	shim::txTaken.clear();
	shim::txBase = t.samples;
	for (char c : bytes) shim::txQueue.push_back((unsigned char)c);
	shim::txIdle = true;
	// Preamble and start first, then a byte a call, each sent there and then.
	for (size_t guard = 0; !shim::txQueue.empty() && guard < bytes.size() + 16; guard++) t.m->tx_process();
	// Idle: a secondary character a call.
	while (shim::txOut.size() * 48000.0 / sr < minSamples) t.m->tx_process();
	if (finish) {
		shim::txIdle = false;
		for (int guard = 0; guard < 64; guard++)
			if (t.m->tx_process() < 0) break;   // CR EOT CR, the flush, the soft stop
	}
	shim::txIdle = false;
	shim::txQueue.clear();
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

std::vector<float> ThorCore::encode(const std::string &bytes, double hz, std::vector<ThorEcho> *echo)
{
	// A transmitter of its own, which leaves a streamed one alone.
	std::unique_ptr<Tx> t = startTx(cfg_, hz);
	std::vector<long> starts;
	std::vector<float> pcm = addTx(*t, bytes, 0, true, &starts);
	if (echo) {
		echo->clear();
		for (size_t i = 0; i < bytes.size(); i++) echo->push_back({ (size_t)std::max(0L, starts[i]), (uint8_t)bytes[i] });
	}
	return pcm;
}

void ThorCore::txStart(double hz) { tx_ = startTx(cfg_, hz); }
void ThorCore::txEnd() { tx_.reset(); }

std::vector<float> ThorCore::txAdd(const std::string &bytes, size_t minSamples, bool finish, std::vector<long> *starts)
{
	if (!tx_) {
		if (starts) starts->assign(bytes.size(), -1);
		return {};
	}
	std::vector<float> pcm = addTx(*tx_, bytes, minSamples, finish, starts);
	if (finish) tx_.reset();
	return pcm;
}

// ---------------------------------------------------------------- pictures
ThorCore::Picture ThorCore::picture() const
{
	const ::picture *pic = thorRxPicture();
	Picture p = { pic->serial, pic->active, pic->done, pic->cut, pic->color, pic->avatar, pic->width, pic->height, 0 };
	const int rowBytes = 3 * p.w;
	p.rows = rowBytes ? std::min(p.h, (pic->extent + rowBytes - 1) / rowBytes) : 0;
	return p;
}

std::string ThorCore::pictureRows(int from) const
{
	const ::picture *pic = thorRxPicture();
	Picture p = picture();
	if (from < 0 || from >= p.rows) return std::string();
	return std::string(pic->rgb.begin() + (size_t)from * 3 * p.w, pic->rgb.begin() + (size_t)p.rows * 3 * p.w);
}

// fldigi's CAP_IMG, less THOR 25: there fldigi's receiver reads the header (its long-constraint
// code decodes late) only after the picture has started, so a picture sent can't be received.
bool ThorCore::canPicture() const
{
	const ModeDef *d = findMode(cfg_.mode);
	return d && !d->dominoex && d->mode != MODE_THOR25 && (rx_->get_cap() & modem::CAP_IMG);
}

size_t ThorCore::pictureStart(const uint8_t *rgb, int sizeIndex, bool color, double hz)
{
	return imageOver(rgb, sizeIndex, color, false, hz);
}

size_t ThorCore::avatarStart(const uint8_t *rgb, double hz)
{
	return imageOver(rgb, 0, true, true, hz);
}

// Ours, not fldigi's (PLAN.md, VENDORED.md): idle NULs around a picture header, so receivers
// catch all of it. Before it, about a second's worth in THOR 32, 44 and 56, whose short symbols
// put the header out before a receiver's signal metric has risen past a squelch level of 30
// (fldigi's squelch drops what it hears until then); after it, 4 more in THOR 44, whose flush
// (fldigi's flushlength, 4) is too short for the decoder to give the header's last characters
// before the silence ahead of the sync tone (THOR 11 and 16 flush 8, and are fine). A NUL is
// fldigi's idle (sendidle()), ignored by any receiver; once fldigi's has the header it listens for
// the picture, and decodes no more. The other submodes need none.
struct HeaderPad { const char *id; int before, after; };
static const HeaderPad HEADER_PADS[] = { { "thor-32", 6, 0 }, { "thor-44", 8, 4 }, { "thor-56", 10, 0 } };

static std::string padHeader(const std::string &h, const std::string &id)
{
	for (const HeaderPad &p : HEADER_PADS)
		if (id == p.id) return std::string((size_t)p.before, '\0') + h + std::string((size_t)p.after, '\0');
	return h;
}

size_t ThorCore::imageOver(const uint8_t *rgb, int sizeIndex, bool color, bool avatar, double hz)
{
	pictureEnd();
	if (!canPicture() || sizeIndex < 0 || sizeIndex > 5) return 0;
	const double rxHz = modem::frequency;
	picTx_ = startTx(cfg_, hz);
	modem::frequency = hz;   // send_image() and send_avatar() send on the modem's frequency
	if (avatar) {
		// as fldigi's avatar box on a right click: the avatar, its header, and the transmitter
		thorPicSetAvatar(rgb);
		thor::avatarheader = headerPads_ ? padHeader(thor::avatarheader, cfg_.mode) : thor::avatarheader;
		static_cast<thor *>(picTx_->m.get())->thor_send_avatar();
	} else {
		// fldigi's header letters, as its Xmt button picks them (cb_thorpicTransmit), on a line
		// of their own.
		static const char COLOUR[] = "TMPSLV", GREY[] = "tmpslF";
		std::string header = "\npic% ";
		header[5] = color ? COLOUR[sizeIndex] : GREY[sizeIndex];
		thorPicSetImage(rgb, sizeIndex);
		static_cast<thor *>(picTx_->m.get())->thor_send_image(headerPads_ ? padHeader(header, cfg_.mode) : header, !color);
	}
	shim::txOut.clear();
	shim::txTaken.clear();
	shim::txQueue.clear();
	shim::txBase = 0;
	shim::txIdle = false;
	shimSetTxFrequency(hz);
	for (int guard = 0; guard < 1000; guard++)
		if (picTx_->m->tx_process() < 0) break;   // the start, the picture, the end
	modem::frequency = rxHz;
	picOut_.assign(shim::txOut.begin(), shim::txOut.end());
	shim::txOut.clear();
	shim::txOut.shrink_to_fit();
	shim::txTaken.clear();
	return (size_t)ceil((double)picOut_.size() * 48000 / picTx_->m->get_samplerate());
}

std::vector<float> ThorCore::picturePull(size_t max)
{
	if (!picTx_ || picTail_) return {};
	const int sr = picTx_->m->get_samplerate();
	std::vector<double> y;
	size_t take = std::min(picOut_.size() - picPos_, (size_t)((double)max * sr / 48000));
	if (take) {
		std::vector<double> x(picOut_.begin() + picPos_, picOut_.begin() + picPos_ + take);
		picTx_->up->process(x.data(), x.size(), y);
		picPos_ += take;
	}
	if (picPos_ >= picOut_.size()) {
		picTx_->up->flush(y);
		picTail_ = true;
	}
	std::vector<float> pcm(y.size());
	for (size_t i = 0; i < y.size(); i++) pcm[i] = (float)(y[i] * TX_SCALE);
	return pcm;
}

void ThorCore::pictureEnd()
{
	picTx_.reset();
	picOut_.clear();
	picOut_.shrink_to_fit();
	picPos_ = 0;
	picTail_ = false;
}
