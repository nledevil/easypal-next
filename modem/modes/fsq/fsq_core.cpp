// See fsq_core.h. Licence: GPL-3.0-or-later.
#include "fsq_core.h"

#include <cmath>
#include <cstdio>
#include <dirent.h>
#include <fstream>
#include <numeric>
#include <sstream>
#include <sys/stat.h>
#include <unistd.h>

#include "fsq.h"
#include "ifkp.h"
#include "crc8.h"

// ---------------------------------------------------------------- resampling
Resampler::Resampler(int fin, int fout)
{
	int g = std::gcd(fin, fout);
	L_ = fout / g;
	M_ = fin / g;
	H_ = (int)std::ceil(0.003 * fin);
	const double fc = std::min(3800.0, 0.45 * std::min(fin, fout)) / fin;
	table_.assign((size_t)L_ * 2 * H_, 0.0);
	for (int r = 0; r < L_; r++) {
		double *t = &table_[(size_t)r * 2 * H_];
		double sum = 0;
		for (int j = 0; j < 2 * H_; j++) {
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
	buf_.assign(H_, 0.0);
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

// ---------------------------------------------------------------- the modems
// fldigi's, with their s/n estimate (protected there) readable.
class FsqModem : public fsq {
public:
	FsqModem() : fsq(MODE_FSQ) {}
	double snr() const { return s2n; }
	// fsq.cxx sets the picture receiver's frequency (phidiff) only when the modem is made, so in
	// fldigi a picture received after the frequency was moved comes out shifted in colour; here
	// it follows the frequency.
	void set_freq(double f) override
	{
		fsq::set_freq(f);
		phidiff = 2.0 * M_PI * frequency / samplerate;
	}
};
class IfkpModem : public ifkp {
public:
	IfkpModem() : ifkp(MODE_IFKP) {}
	double snr() const { return s2n; }
};

static bool isIfkp(const FsqConfig &c) { return c.mode == "ifkp"; }

// A modem for the mode, initialised as fldigi does when a mode is picked (its trx thread calls
// init()), on hz.
static modem *newModem(const FsqConfig &c, double hz)
{
	wf->setCarrier((int)lround(hz));
	modem *m;
	if (isIfkp(c)) m = new IfkpModem();
	else m = new FsqModem();
	m->init();
	m->set_freq(hz);
	return m;
}

static double modemSnr(const modem *m, bool ifkp)
{
	return ifkp ? static_cast<const IfkpModem *>(m)->snr() : static_cast<const FsqModem *>(m)->snr();
}

// fldigi's transmitters put out a peak of 1; the resampling filter's ringing adds a little.
static const double TX_SCALE = 1 / 1.02;

// ---------------------------------------------------------------- the core
struct FsqCore::Tx {
	std::unique_ptr<modem> m;
	std::unique_ptr<Resampler> up;
	double hz = 1500;
	size_t samples = 0;    // samples the modem has put out (its rate)
	size_t out = 0;        // samples put out at 48 kHz
};

FsqCore::FsqCore(const std::string &dir) : dir_(dir)
{
	if (dir_.empty() || dir_.back() != '/') dir_ += '/';
	mkdir(dir_.c_str(), 0700);
	TempDir = dir_;
	applySettings();
	makeReceiver(1500);
}

FsqCore::~FsqCore()
{
	tx_.reset();
	pictureEnd();
	fsqPicSetReceiver(nullptr);
	ifkpPicSetReceiver(nullptr);
	active_modem = fsq_modem = ifkp_modem = nullptr;
	rx_.reset();
}

void FsqCore::applySettings()
{
	progStatus.sqlonoff = cfg_.squelch;
	// IFKP prints only over the level even with the squelch off (ifkp.cxx's process_symbol): off
	// is a level of 0 there.
	progStatus.sldrSquelchValue = cfg_.squelch ? cfg_.squelchLevel : 0;
	progdefaults.fsqbaud = cfg_.fsqBaud;
	progdefaults.ifkp_baud = cfg_.ifkpBaud;
	progdefaults.myCall = cfg_.myCall;
	progdefaults.myQth = cfg_.myQth;
	progdefaults.fsq_lowercase = cfg_.lowercase;
	progdefaults.ifkp_freqlock = cfg_.freqLock;
}

void FsqCore::makeReceiver(double hz)
{
	// A picture being received is cut short.
	::picture *pic = shimRxPicture();
	if (pic->active) {
		pic->active = false;
		pic->cut = true;
	}
	fsqPicSetReceiver(nullptr);
	ifkpPicSetReceiver(nullptr);
	active_modem = fsq_modem = ifkp_modem = nullptr;
	rx_.reset();
	trx_state = STATE_RX;
	rx_.reset(newModem(cfg_, hz));
	active_modem = rx_.get();
	(isIfkp(cfg_) ? ifkp_modem : fsq_modem) = rx_.get();
	fsqPicSetReceiver(rx_.get());
	ifkpPicSetReceiver(rx_.get());
	dec_.reset(new Resampler(48000, rx_->get_samplerate()));
	buf_.clear();
	shim::rxText.clear();
	shim::events.clear();
	shim::metric = 0;
}

void FsqCore::configure(const FsqConfig &c)
{
	FsqConfig n = c;
	if (n.mode != "ifkp") n.mode = "fsq";
	if (!(n.fsqBaud == 1.5 || n.fsqBaud == 2 || n.fsqBaud == 3 || n.fsqBaud == 4.5 || n.fsqBaud == 6)) n.fsqBaud = cfg_.fsqBaud;
	if (n.ifkpBaud < 0 || n.ifkpBaud > 2) n.ifkpBaud = cfg_.ifkpBaud;
	bool remake = n.mode != cfg_.mode;
	bool restart = n.myCall != cfg_.myCall || n.lowercase != cfg_.lowercase || n.ifkpBaud != cfg_.ifkpBaud || n.freqLock != cfg_.freqLock;
	double hz = rx_->frequency;
	cfg_ = n;
	applySettings();
	if (remake) makeReceiver(hz);
	else if (restart) {
		// mycall and IFKP's speed are read in restart() (FSQ's speed it notices itself)
		wf->setCarrier((int)lround(hz));
		rx_->restart();
		rx_->set_freq(hz);
	}
}

void FsqCore::setFrequency(double hz)
{
	wf->setCarrier((int)lround(hz));
	rx_->set_freq(hz);
}

double FsqCore::frequency() const { return rx_->frequency; }
double FsqCore::metric() const { return shim::metric; }
double FsqCore::snr() const { return modemSnr(rx_.get(), isIfkp(cfg_)); }
int FsqCore::sampleRate() const { return rx_->get_samplerate(); }
double FsqCore::bandwidth() const { return rx_->get_bandwidth(); }

bool FsqCore::squelchOpen() const
{
	if (isIfkp(cfg_)) return shim::metric >= progStatus.sldrSquelchValue && shim::metric > 0;
	return rx_->fsq_squelch_open();
}

int FsqCore::txSymbolLength() const
{
	if (!isIfkp(cfg_)) {
		double b = cfg_.fsqBaud;
		return b == 1.5 ? 8192 : b == 2 ? 6144 : b == 3 ? 4096 : b == 4.5 ? 3072 : 2048;   // fsq::adjust_for_speed
	}
	return cfg_.ifkpBaud == 2 ? 2048 : cfg_.ifkpBaud == 0 ? 8192 : 4096;               // ifkp::send_tone
}

std::string FsqCore::crc(const std::string &s) const
{
	CRC8 c;
	return c.sval(s);
}

void FsqCore::reset() { makeReceiver(rx_->frequency); }

std::string FsqCore::push(const float *samples, size_t n)
{
	std::vector<double> in(samples, samples + n);
	buf_.clear();
	dec_->process(in.data(), in.size(), buf_);
	// fldigi feeds its modems 512 samples at a time at most (fsq.cxx complains of more)
	for (size_t i = 0; i < buf_.size(); i += 512)
		rx_->rx_process(buf_.data() + i, (int)std::min<size_t>(512, buf_.size() - i));
	// fldigi obeys a station that asks it to go faster or slower ('>', '<'); here the speed stays
	// the one picked on the page (the receiver goes back to it on its next block).
	progdefaults.fsqbaud = cfg_.fsqBaud;
	events_.insert(events_.end(), shim::events.begin(), shim::events.end());
	shim::events.clear();
	std::string out;
	out.swap(shim::rxText);
	return out;
}

std::vector<shim::Event> FsqCore::events()
{
	std::vector<shim::Event> e;
	e.swap(events_);
	return e;
}

std::vector<FsqFile> FsqCore::files()
{
	std::vector<FsqFile> out;
	DIR *d = opendir(dir_.c_str());
	if (!d) return out;
	std::vector<std::string> names;
	while (struct dirent *e = readdir(d)) {
		std::string name = e->d_name;
		if (name != "." && name != "..") names.push_back(name);
	}
	closedir(d);
	for (const std::string &name : names) {
		std::string path = dir_ + name;
		std::ifstream f(path, std::ios::binary);
		std::stringstream ss;
		ss << f.rdbuf();
		f.close();
		std::remove(path.c_str());
		out.push_back({ name, ss.str() });
	}
	return out;
}

// ---------------------------------------------------------------- transmitting
std::unique_ptr<FsqCore::Tx> startTx(const FsqConfig &cfg, double hz)
{
	std::unique_ptr<FsqCore::Tx> t(new FsqCore::Tx);
	t->hz = hz;
	modem *keepActive = active_modem, *keepFsq = fsq_modem, *keepIfkp = ifkp_modem;
	std::string rxText;
	rxText.swap(shim::rxText);   // the new modem's own receiver start: keep ours
	std::vector<shim::Event> ev;
	ev.swap(shim::events);
	t->m.reset(newModem(cfg, hz));
	t->m->tx_init();
	shim::rxText.swap(rxText);
	shim::events.swap(ev);
	active_modem = keepActive;
	fsq_modem = keepFsq;
	ifkp_modem = keepIfkp;
	t->up.reset(new Resampler(t->m->get_samplerate(), 48000));
	return t;
}

static std::vector<float> addTx(FsqCore::Tx &t, const std::string &bytes, size_t minSamples, bool finish,
	std::vector<long> *starts)
{
	if (starts) starts->assign(bytes.size(), -1);
	const int sr = t.m->get_samplerate();
	shim::txOut.clear();
	shim::txTaken.clear();
	shim::txBase = t.samples;
	for (char c : bytes) shim::txQueue.push_back((unsigned char)c);
	shim::txIdle = true;
	// The over's start first (with the first call), then a byte a call.
	for (size_t guard = 0; !shim::txQueue.empty() && guard < bytes.size() + 16; guard++) t.m->tx_process();
	// Idle: the modem's idle symbols, a call at a time.
	for (int guard = 0; shim::txOut.size() * 48000.0 / sr < minSamples && guard < 1000; guard++) t.m->tx_process();
	if (finish) {
		shim::txIdle = false;
		for (int guard = 0; guard < 64; guard++)
			if (t.m->tx_process() < 0) break;   // FSQ: "  \b  " and the flush; IFKP: an idle symbol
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

std::vector<float> FsqCore::encode(const std::string &bytes, double hz, std::vector<FsqEcho> *echo)
{
	std::unique_ptr<Tx> t = startTx(cfg_, hz);
	std::vector<long> starts;
	std::vector<float> pcm = addTx(*t, bytes, 0, true, &starts);
	if (echo) {
		echo->clear();
		for (size_t i = 0; i < bytes.size(); i++) echo->push_back({ (size_t)std::max(0L, starts[i]), (uint8_t)bytes[i] });
	}
	return pcm;
}

void FsqCore::txStart(double hz) { tx_ = startTx(cfg_, hz); }
void FsqCore::txEnd() { tx_.reset(); }

std::vector<float> FsqCore::txAdd(const std::string &bytes, size_t minSamples, bool finish, std::vector<long> *starts)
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
FsqCore::Picture FsqCore::picture() const
{
	const ::picture *pic = shimRxPicture();
	Picture p = { pic->serial, pic->active, pic->done, pic->cut, pic->color, pic->avatar, pic->width, pic->height, 0 };
	const int rowBytes = 3 * p.w;
	p.rows = rowBytes ? std::min(p.h, (pic->extent + rowBytes - 1) / rowBytes) : 0;
	return p;
}

std::string FsqCore::pictureRows(int from) const
{
	const ::picture *pic = shimRxPicture();
	Picture p = picture();
	if (from < 0 || from >= p.rows) return std::string();
	return std::string(pic->rgb.begin() + (size_t)from * 3 * p.w, pic->rgb.begin() + (size_t)p.rows * 3 * p.w);
}

size_t FsqCore::pictureStart(const uint8_t *rgb, int w, int h, bool color, double hz, const std::string &to)
{
	return imageOver(rgb, w, h, color, false, hz, to);
}

size_t FsqCore::avatarStart(const uint8_t *rgb, double hz)
{
	return imageOver(rgb, 59, 74, true, true, hz, "");
}

size_t FsqCore::imageOver(const uint8_t *rgb, int w, int h, bool color, bool avatar, double hz, const std::string &to)
{
	pictureEnd();
	const bool ifkp_ = isIfkp(cfg_);
	if (avatar && !ifkp_) return 0;
	char letter = 0;
	if (!avatar) {
		letter = ifkp_ ? ifkpPicSetImage(rgb, w, h, color) : fsqPicSetImage(rgb, w, h, color);
		if (!letter) return 0;
	}
	picTx_ = startTx(cfg_, hz);
	shim::txOut.clear();
	shim::txTaken.clear();
	shim::txQueue.clear();
	shim::txBase = 0;
	shim::txIdle = false;
	if (ifkp_) {
		ifkp *m = static_cast<ifkp *>(picTx_->m.get());
		if (avatar) {
			// as fldigi's m_ifkp_send_avatar() once it has the avatar
			ifkpPicSetAvatar(rgb);
			m->ifkp_send_avatar();
		} else {
			// as fldigi's Xmt button (cb_ifkppicTransmit)
			m->ifkp_send_image(std::string(" pic%") + letter, !color);
		}
	} else {
		// as fldigi's Xmt button (cb_fsqpicTransmit): the call it is for (fldigi's selected one
		// in its heard list), '%', a space and the letter, as the over's text
		std::string text = (to.empty() ? std::string("allcall") : to) + "% " + letter;
		static_cast<fsq *>(picTx_->m.get())->fsq_send_image(text);
		for (char c : text) shim::txQueue.push_back((unsigned char)c);
	}
	for (int guard = 0; guard < 1000; guard++)
		if (picTx_->m->tx_process() < 0) break;   // the start, the header, the picture, the end
	shim::txQueue.clear();
	picOut_.assign(shim::txOut.begin(), shim::txOut.end());
	shim::txOut.clear();
	shim::txOut.shrink_to_fit();
	shim::txTaken.clear();
	return (size_t)ceil((double)picOut_.size() * 48000 / picTx_->m->get_samplerate());
}

std::vector<float> FsqCore::picturePull(size_t max)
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

void FsqCore::pictureEnd()
{
	picTx_.reset();
	picOut_.clear();
	picOut_.shrink_to_fit();
	picPos_ = 0;
	picTail_ = false;
	fsqPicSetImage(nullptr, 0, 0, true);    // the transmit windows closed
	ifkpPicSetImage(nullptr, 0, 0, true);
}

// ---------------------------------------------------------------- the heard lists
std::vector<std::string> FsqCore::heard(bool ifkp_) const { return ifkp_ ? shim::ifkpHeard : shim::fsqHeard; }
void FsqCore::clearHeard() { shim::fsqHeard.clear(); shim::ifkpHeard.clear(); }
void FsqCore::setClock(double unixSeconds) { shim::fakeClock = unixSeconds; }
