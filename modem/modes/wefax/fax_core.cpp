// See fax_core.h. Licence: GPL-3.0-or-later.
#include "fax_core.h"

#include <cctype>
#include <cmath>
#include <cstring>
#include <numeric>

#include "wefax.h"
#include "navtex.h"
#include "fldigi/wefax-pic.h"

static const int MODEM_RATE = 11025;   // both modems' rate in fldigi
static const int WF_RATE = 8000;       // fldigi's waterfall
static const int BLOCK = 512;          // fldigi's sound-card block; wefax.cxx takes no more

// ---------------------------------------------------------------- resampling (as MFSK's)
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

void Resampler::push(const float *in, size_t n, std::vector<double> &out)
{
	hist_.insert(hist_.end(), in, in + n);
	inCount_ += n;
	produce(out);
}

// ---------------------------------------------------------------- feeding a modem
Feeder::Feeder() : toModem_(48000, MODEM_RATE), toWaterfall_(48000, WF_RATE) {}

void Feeder::reset()
{
	toModem_.reset();
	toWaterfall_.reset();
	modemBuf_.clear();
	wfBuf_.clear();
	wfUsed_ = 0;
	modemDone_ = wfDone_ = 0;
	wf->clear();
}

template <class F>
void Feeder::push(const float *in, size_t n, F &&process)
{
	modemBuf_.clear();
	toModem_.push(in, n, modemBuf_);
	toWaterfall_.push(in, n, wfBuf_);
	for (size_t i = 0; i < modemBuf_.size(); i += BLOCK) {
		int len = (int)std::min<size_t>(BLOCK, modemBuf_.size() - i);
		modemDone_ += len;
		// The waterfall up to the end of this block.
		long long wfTarget = modemDone_ * WF_RATE / MODEM_RATE;
		size_t avail = wfBuf_.size() - wfUsed_;
		size_t take = (size_t)std::max(0LL, std::min<long long>(wfTarget - wfDone_, (long long)avail));
		if (take) {
			wf->feed(wfBuf_.data() + wfUsed_, (int)take);
			wfUsed_ += take;
			wfDone_ += take;
		}
		process(modemBuf_.data() + i, len);
	}
	if (wfUsed_ > 4096) {
		wfBuf_.erase(wfBuf_.begin(), wfBuf_.begin() + wfUsed_);
		wfUsed_ = 0;
	}
}

// ---------------------------------------------------------------- weather fax
namespace {
int lpmIndex(int lpm)
{
	for (int i = 0; i < 4; i++)
		if (all_lpm_values[i].m_value == lpm) return i;
	return 1;   // 120
}

// The parts of fldigi's wefax the core reads that it keeps to itself.
class ShimWefax : public wefax {
public:
	explicit ShimWefax(trx_mode m) : wefax(m) {}
};
}

WefaxCore::WefaxCore() { reset(); }
WefaxCore::~WefaxCore() = default;

void WefaxCore::applySettings()
{
	const int idx = lpmIndex(cfg_.lpm);
	if (cfg_.ioc == 288) progdefaults.wefax_lpm_288 = idx; else progdefaults.wefax_lpm_576 = idx;
	progdefaults.wefax_filter = std::max(0, std::min(2, cfg_.filter));
	progdefaults.WEFAX_MaxRows = std::max(100, cfg_.maxRows);
	progStatus.afconoff = cfg_.afc;
	faxpic::setAutoCenter(cfg_.autoCenter);
	if (faxpic::slant() != cfg_.slant) faxpic::setSlant(cfg_.slant);
}

void WefaxCore::configure(const WefaxConfig &c)
{
	bool fresh = !rx_ || c.ioc != cfg_.ioc;
	cfg_ = c;
	if (cfg_.ioc != 288) cfg_.ioc = 576;
	if (fresh) reset(); else applySettings();
}

void WefaxCore::setDial(double hz) { wf->setRfCarrier(hz > 0 ? (unsigned long long)hz : 0); }

// fldigi keeps the correlation's verdict in a static (correlation_state), so it outlives a receiver:
// once a picture has ended, a new receiver may start one on noise too.
static bool pictureEnded = false;

void WefaxCore::reset()
{
	rx_.reset();
	feed_.reset();
	shim::state.clear();
	shim::metric = 0;
	shim::snrDb = -99;
	manual_ = false;
	applySettings();   // the LPM before the modem reads it
	rx_.reset(new ShimWefax(cfg_.ioc == 288 ? MODE_WEFAX_288 : MODE_WEFAX_576));
	faxpic::saved().clear();
	tones_.configure(cfg_.ioc == 288 ? 675 : 300, cfg_.lpm);
	info_ = WefaxGuardInfo();
	info_.waiting = pictureEnded;
	prevState_.clear();
	samples_ = 0;
	evidenceAt_ = lowSince_ = -1;
}

void WefaxCore::push(const float *samples, size_t n)
{
	feed_.push(samples, n, [this](const double *buf, int len) {
		tones_.push(buf, len, modem::frequency);
		rx_->rx_process(buf, len);
		samples_ += len;
		watch(buf, len);
	});
}

// ---------------------------------------------------------------- the guard (apt_guard.h)
void WefaxCore::watch(const double *, int)
{
	static const std::string IMAGE = "Rx  Image", PHASING = "Rx  Phasing", WAITING = "APT start";
	const long long rate = FaxTones::RATE;
	const long long line = rate * 60 / std::max(1, cfg_.lpm);
	std::string st = state();
	const bool start = tones_.takeStart(), stop = tones_.takeStop(), phasing = tones_.takePhasing();
	info_.startLevel = tones_.startLevel();
	info_.stopLevel = tones_.stopLevel();
	if (prevState_ == IMAGE && st != IMAGE) {   // fldigi ended a picture
		pictureEnded = true;
		info_.waiting = true;
		evidenceAt_ = -1;
	}
	if (start || phasing) evidenceAt_ = samples_;
	if (!cfg_.guard || manual_) {
		prevState_ = st;
		return;
	}

	// After a picture: fldigi's correlation has let go of it (its average under the threshold for a
	// second, on at least as many lines as it averages over), or a picture is coming in afresh
	// (lines like the ones before, with no APT tone in them).
	if (shim::metric < 100 * progdefaults.wefax_correlation) {
		if (lowSince_ < 0) lowSince_ = samples_;
	} else {
		lowSince_ = -1;
	}
	if (info_.waiting && ((lowSince_ >= 0 && samples_ - lowSince_ >= rate &&
		samples_ >= (progdefaults.wefax_correlation_rows + 1) * line) || tones_.correlatedLines() >= 10))
		info_.waiting = false;

	// The APT stop tone in a picture: fldigi has missed it.
	if (stop && st == IMAGE) {
		const int trim = (int)(tones_.stopSeconds() * cfg_.lpm / 60.0);
		saveOurs("aptstop", "APT stop tone heard by EasyPal Next's check (fldigi missed it)", trim);
		info_.stopsAdded++;
		info_.waiting = true;
		evidenceAt_ = -1;
		st = WAITING;
	}
	// The APT start tone: fldigi still waiting for it, or a picture fldigi has not ended.
	if (start && (st == WAITING || st == IMAGE)) {
		if (st == IMAGE) {
			const int trim = (int)(tones_.startSeconds() * cfg_.lpm / 60.0);
			saveOurs("apt", "APT start tone heard by EasyPal Next's check in a picture (fldigi missed the stop)", trim);
		}
		rx_->skip_apt();
		info_.startsAdded++;
		st = shim::state = PHASING;
	}
	// A picture fldigi starts after another, with no APT start tone or phasing lines since and its
	// correlation still holding on to the last one: noise. Back to waiting.
	if (st == IMAGE && prevState_ != IMAGE && info_.waiting) {
		if (evidenceAt_ >= 0 && samples_ - evidenceAt_ < 90 * rate) {
			info_.waiting = false;
		} else {
			rx_->end_reception();
			info_.blocked++;
			st = shim::state = WAITING;
		}
	}
	prevState_ = st;
}

void WefaxCore::saveOurs(const char *extra, const std::string &why, int trimRows)
{
	// As fldigi's save_automatic and wefax_pic::save_image: the notes, then the picture, then
	// a new reception. The rows of the tone itself are left out. fldigi keeps nothing under 150000
	// bytes (three a pixel); the same here.
	std::string comments = "ControlMode:APT control\n";
	comments += "LPM:" + std::to_string(cfg_.lpm) + "\n";
	comments += "Carrier:" + std::to_string((int)carrier()) + "\n";
	comments += "Comment:" + why + "\n";
	comments += "Slant:" + std::to_string(faxpic::slant()) + "\n";
	comments += std::string("Auto-Center:") + (faxpic::autoCenter() ? "On" : "Off") + "\n";
	faxpic::Saved s = faxpic::snapshot(extra, comments);
	s.height = std::max(0, s.height - std::max(0, trimRows));
	s.pixels.resize((size_t)s.height * s.width);
	if ((long long)s.height * s.width * 3 >= 150000) faxpic::saved().push_back(std::move(s));
	rx_->end_reception();
	pictureEnded = true;
}

void WefaxCore::skipApt()
{
	// fldigi's Skip APT button is shown only while waiting for the APT start.
	if (shim::state.empty() || shim::state == "APT start") rx_->skip_apt();
}
void WefaxCore::skipPhasing() { rx_->skip_phasing(true); }
void WefaxCore::abort()
{
	// fldigi's Abort: end the reception, and non-stop mode with it.
	rx_->end_reception();
	rx_->set_rx_manual_mode(false);
	manual_ = false;
}
void WefaxCore::setManual(bool on)
{
	if (on == manual_) return;
	manual_ = on;
	rx_->set_rx_manual_mode(on);
	if (on) {   // fldigi's Non stop button
		rx_->skip_apt();
		rx_->skip_phasing(true);
	}
}
bool WefaxCore::manual() const { return manual_; }
void WefaxCore::setCenter(int px) { faxpic::setCenter(px); }
int WefaxCore::center() const { return faxpic::center(); }

faxpic::Saved WefaxCore::saveNow()
{
	std::string comments = std::string("ControlMode:") + (manual_ ? "Manual" : "APT control") + "\n";
	comments += "LPM:" + std::to_string(cfg_.lpm) + "\n";
	comments += "Carrier:" + std::to_string((int)carrier()) + "\n";
	comments += "Slant:" + std::to_string(faxpic::slant()) + "\n";
	return faxpic::snapshot("gui", comments);
}

std::string WefaxCore::state() const { return shim::state.empty() ? "APT start" : shim::state; }
double WefaxCore::metric() const { return shim::metric; }
double WefaxCore::snr() const { return shim::snrDb; }
double WefaxCore::carrier() const { return modem::frequency; }
int WefaxCore::lpm() const { return cfg_.lpm; }

std::vector<faxpic::Saved> WefaxCore::takeSaved()
{
	std::vector<faxpic::Saved> out;
	out.swap(faxpic::saved());
	return out;
}

// ---------------------------------------------------------------- NAVTEX
NavtexCore::NavtexCore() { make(); }
NavtexCore::~NavtexCore() = default;

void NavtexCore::make()
{
	rx_.reset();
	feed_.reset();
	shim::rxText.clear();
	shim::messages.clear();
	shim::state.clear();
	shim::metric = 0;
	shim::snrDb = -99;
	applyAfc();
	progdefaults.ITA2 = cfg_.ita2;
	wf->setReverse(cfg_.reverse);
	rx_.reset(new navtex(cfg_.sitorB ? MODE_SITORB : MODE_NAVTEX));
	rx_->init();
	rx_->rx_init();
	rx_->set_freq(freq_);
	recent_.clear();
	headers_.clear();
	done_.clear();
	pair_.reset();
	info_ = NavtexGuardInfo();
	seen_ = missed_ = 0;
}

// fldigi's AFC runs when AFC is on and our check is off; with the check on, the check tunes.
void NavtexCore::applyAfc() { progStatus.afconoff = cfg_.afc && !cfg_.guard; }

void NavtexCore::configure(const NavtexConfig &c)
{
	bool fresh = c.sitorB != cfg_.sitorB;
	cfg_ = c;
	if (fresh) { make(); return; }
	applyAfc();
	progdefaults.ITA2 = cfg_.ita2;
	wf->setReverse(cfg_.reverse);
}

void NavtexCore::setFrequency(double hz)
{
	freq_ = hz;
	rx_->set_freq(hz);
	seen_ = missed_ = 0;   // a click on the waterfall: look again around there
	info_.locked = false;
}

double NavtexCore::frequency() const { return modem::frequency; }
void NavtexCore::reset() { make(); }

// fldigi's header test (ccir_message::detect_header) on the printed text, where the CR after the
// header is not printed but the LF is: "ZCZC " then B1 B2 (letters or digits) and B3 B4 (digits).
void NavtexCore::watchHeaders(const std::string &printed)
{
	for (char c : printed) {
		printed_++;
		recent_.push_back(c);
		if (recent_.size() > 10) recent_.erase(0, recent_.size() - 10);
		if (recent_.size() == 10 && c == '\n' && recent_.compare(0, 5, "ZCZC ") == 0 &&
			isalnum((unsigned char)recent_[5]) && isalnum((unsigned char)recent_[6]) &&
			isdigit((unsigned char)recent_[7]) && isdigit((unsigned char)recent_[8])) {
			headers_.push_back({ recent_[5], recent_[6], (recent_[7] - '0') * 10 + (recent_[8] - '0'), printed_ });
			if (headers_.size() > 16) headers_.erase(headers_.begin());
		}
	}
}

std::string NavtexCore::push(const float *samples, size_t n)
{
	navtex *m = rx_.get();
	shim::rxText.clear();
	shim::messages.clear();
	feed_.push(samples, n, [this, m](const double *buf, int len) {
		m->rx_process(buf, len);
		watch();
	});
	std::string text;
	text.swap(shim::rxText);
	const long long base = printed_;
	watchHeaders(text);
	for (const shim::NavtexMessage &sm : shim::messages) {
		NavtexMessage msg;
		msg.text = strreplace(sm.text, ADIF_EOL, "\n");
		// Its header: the last one printed in full before the message ended (the one that ends
		// a message without its NNNN is still being read then), unless fldigi says it was lost.
		const long long at = base + (long long)sm.at;
		if (msg.text.compare(0, 13, "[Lost header]") != 0) {
			for (auto it = headers_.rbegin(); it != headers_.rend(); ++it) {
				if (it->end < at) {
					msg.origin = it->origin;
					msg.subject = it->subject;
					msg.number = it->number;
					break;
				}
			}
		}
		done_.push_back(msg);
	}
	shim::messages.clear();
	return text;
}

// The AFC check (navtex_afc.h): every half second, the two tones within 150 Hz of where the user
// tuned (within 40 Hz of the signal while it has one). Heard three times running in the same place
// (within 8 Hz), the receiver is tuned to their middle through fldigi's set_freq, as a click on the
// waterfall does; while fldigi is reading a message a move is at most 3 Hz each half second, as
// fldigi's own AFC is careful to be. Not heard (noise, a carrier): the receiver stays where it is.
void NavtexCore::watch()
{
	if (!pair_.update(*wf)) return;
	const FskPair::Estimate e = info_.locked ? pair_.find(lastHz_, FskPair::TRACK) : pair_.find(freq_);
	info_.strength = e.strength;
	if (e.found) {
		seen_ = seen_ > 0 && std::fabs(e.hz - lastHz_) < 8 ? seen_ + 1 : 1;
		lastHz_ = e.hz;
		missed_ = 0;
	} else if (++missed_ >= 4) {
		seen_ = 0;
	}
	info_.locked = seen_ >= 3;
	info_.signalHz = e.found ? e.hz : 0;
	if (!cfg_.guard || !cfg_.afc || !info_.locked || !e.found) return;
	double d = e.hz - modem::frequency;
	if (std::fabs(d) < 1.5) return;
	if (state() == "READ_DATA") d = std::max(-3.0, std::min(3.0, d));
	rx_->set_freq(modem::frequency + d);
	info_.moves++;
}

std::vector<NavtexMessage> NavtexCore::takeMessages()
{
	std::vector<NavtexMessage> out;
	out.swap(done_);
	return out;
}

std::string NavtexCore::state() const { return shim::state.empty() ? "SYNC_SETUP" : shim::state; }
double NavtexCore::metric() const { return shim::metric; }
double NavtexCore::snr() const { return shim::snrDb; }
