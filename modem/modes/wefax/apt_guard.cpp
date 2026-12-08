// See apt_guard.h. Licence: GPL-3.0-or-later.
#include "apt_guard.h"

#include <algorithm>
#include <cmath>

namespace {
const double DEVIATION = 400;   // Hz, carrier to white (fldigi's WEFAX_Shift / 2)
const int TAPS = 33;            // the lowpass: a windowed sinc, ±1200 Hz at 11025 Hz
const double CUTOFF = 1200;
int popcount(uint32_t v) { int n = 0; while (v) { n += v & 1; v >>= 1; } return n; }
}

FaxTones::FaxTones()
{
	taps_.resize(TAPS);
	double sum = 0;
	for (int i = 0; i < TAPS; i++) {
		double k = i - (TAPS - 1) / 2.0;
		double x = 2 * CUTOFF / RATE * k;
		double sinc = k == 0 ? 1 : sin(M_PI * x) / (M_PI * x);
		double w = 0.54 - 0.46 * cos(2 * M_PI * i / (TAPS - 1));
		taps_[i] = sinc * w;
		sum += taps_[i];
	}
	for (double &t : taps_) t /= sum;
	configure(300, 120);
}

void FaxTones::configure(int startHz, int lpm)
{
	start_.hz = startHz;
	stop_.hz = 450;
	lpm_ = lpm > 0 ? lpm : 120;
	reset();
}

void FaxTones::reset()
{
	ring_.assign(TAPS, { 0, 0 });
	ringPos_ = 0;
	oscPhase_ = 0;
	prev_ = { 0, 0 };
	start_.hits = stop_.hits = 0;
	start_.on = stop_.on = start_.fired = stop_.fired = false;
	start_.run = stop_.run = 0;
	lastStart_ = lastStop_ = 0;
	const double hz[NF] = { start_.hz - 4, start_.hz, start_.hz + 4, stop_.hz - 4, stop_.hz, stop_.hz + 4 };
	for (int k = 0; k < NF; k++) {
		fHz_[k] = hz[k];
		step_[k] = std::polar(1.0, -2 * M_PI * hz[k] / RATE);
		rot_[k] = { 1, 0 };
		acc_[k] = { 0, 0 };
	}
	sum_ = sum2_ = 0;
	count_ = 0;
	std::fill(std::begin(ma_), std::end(ma_), 0.0);
	maPos_ = 0;
	maSum_ = 0;
	lineLen_ = (int)lround(RATE * 60.0 / lpm_);
	linePos_ = black_ = white_ = phasingRun_ = 0;
	phasingEvent_ = false;
	line_.clear();
	prevLine_.clear();
	group_ = 0;
	groupN_ = 0;
	lastCorr_ = 0;
	corrRun_ = 0;
	toneInLine_ = false;
}

void FaxTones::push(const double *x, int n, double carrier)
{
	const double dphi = 2 * M_PI * carrier / RATE;
	const double toUnit = RATE / (2 * M_PI * DEVIATION);   // rad a sample -> -1 black .. +1 white
	for (int i = 0; i < n; i++) {
		// To baseband, then the lowpass.
		ring_[ringPos_] = std::complex<double>(x[i] * cos(oscPhase_), -x[i] * sin(oscPhase_));
		oscPhase_ += dphi;
		if (oscPhase_ > 2 * M_PI) oscPhase_ -= 2 * M_PI;
		std::complex<double> z{ 0, 0 };
		size_t p = ringPos_;
		for (int k = 0; k < TAPS; k++) {
			z += taps_[k] * ring_[p];
			p = p == 0 ? TAPS - 1 : p - 1;
		}
		ringPos_ = (ringPos_ + 1) % TAPS;
		// The frequency, clipped: a click of noise counts as full white or black, no more.
		double v = std::arg(z * std::conj(prev_)) * toUnit;
		prev_ = z;
		v = std::max(-1.5, std::min(1.5, v));

		// The tones
		for (int k = 0; k < NF; k++) {
			acc_[k] += v * rot_[k];
			rot_[k] *= step_[k];
		}
		sum_ += v;
		sum2_ += v * v;
		if (++count_ == BLOCK) endBlock();

		// Phasing lines: black with a white pulse (5% of a line), smoothed over 16 samples as
		// fldigi's decode_phasing does.
		maSum_ += v - ma_[maPos_];
		ma_[maPos_] = v;
		maPos_ = (maPos_ + 1) % 16;
		const double s = maSum_ / 16;
		if (s < -0.5) black_++;
		else if (s > 0.5) white_++;
		group_ += v;
		if (++groupN_ == GROUP) {
			line_.push_back(group_ / GROUP);
			group_ = 0;
			groupN_ = 0;
		}
		if (++linePos_ == lineLen_) {
			endLine();
			const bool phasing = black_ >= 0.75 * lineLen_ && white_ >= 0.02 * lineLen_ && white_ <= 0.12 * lineLen_;
			phasingRun_ = phasing ? phasingRun_ + 1 : 0;
			if (phasingRun_ == 3) phasingEvent_ = true;
			linePos_ = black_ = white_ = 0;
		}
	}
}

void FaxTones::endLine()
{
	double c = 0;
	if (prevLine_.size() == line_.size() && !line_.empty()) {
		const size_t n = line_.size();
		double ma = 0, mb = 0;
		for (size_t i = 0; i < n; i++) { ma += prevLine_[i]; mb += line_[i]; }
		ma /= n;
		mb /= n;
		double sab = 0, saa = 0, sbb = 0;
		for (size_t i = 0; i < n; i++) {
			const double a = prevLine_[i] - ma, b = line_[i] - mb;
			sab += a * b;
			saa += a * a;
			sbb += b * b;
		}
		c = saa > 0 && sbb > 0 ? sab / sqrt(saa * sbb) : 0;
	}
	lastCorr_ = c;
	corrRun_ = c >= CORR && !toneInLine_ ? corrRun_ + 1 : 0;
	toneInLine_ = false;
	prevLine_.swap(line_);
	line_.clear();
	group_ = 0;
	groupN_ = 0;
}

void FaxTones::endBlock()
{
	const double mean = sum_ / count_;
	const double var = std::max(1e-9, sum2_ / count_ - mean * mean);
	double share[2] = { 0, 0 };
	for (int k = 0; k < NF; k++) {
		// 2|X|^2 / N^2: the power of the sine at this frequency; as a share of all the power.
		const double s = 2 * std::norm(acc_[k]) / ((double)count_ * count_) / var;
		share[k / 3] = std::max(share[k / 3], s);
		acc_[k] = { 0, 0 };
		rot_[k] /= std::abs(rot_[k]);   // keep the rotator on the unit circle
	}
	sum_ = sum2_ = 0;
	count_ = 0;
	lastStart_ = share[0];
	lastStop_ = share[1];
	judge(start_, share[0]);
	judge(stop_, share[1]);
	if (share[0] >= SHARE || share[1] >= SHARE) toneInLine_ = true;
}

void FaxTones::judge(Tone &t, double share)
{
	const uint32_t mask = (1u << HISTORY) - 1;
	t.hits = ((t.hits << 1) | (share >= SHARE ? 1u : 0u)) & mask;
	const int n = popcount(t.hits);
	if (!t.on && n >= NEED) {
		t.on = true;
		t.fired = true;
		// Heard since the oldest hit still in view.
		int oldest = 0;
		for (int b = 0; b < HISTORY; b++) if (t.hits & (1u << b)) oldest = b;
		t.run = oldest + 1;
	} else if (t.on) {
		if (n <= 1) { t.on = false; t.run = 0; }
		else t.run++;
	}
}

bool FaxTones::takeStart() { bool f = start_.fired; start_.fired = false; return f; }
bool FaxTones::takeStop() { bool f = stop_.fired; stop_.fired = false; return f; }
bool FaxTones::takePhasing() { bool f = phasingEvent_; phasingEvent_ = false; return f; }
