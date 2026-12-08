// See navtex_afc.h. Licence: GPL-3.0-or-later.
#include "navtex_afc.h"

#include <algorithm>
#include <cmath>

#include "fldigi_shim.h"

void FskPair::reset()
{
	avg_.clear();
	frame_ = -1;
	frames_ = 0;
}

bool FskPair::update(const waterfall &w)
{
	if (w.frames() == frame_) return false;
	frame_ = w.frames();
	if (avg_.size() != (size_t)IMAGE_WIDTH + 1) avg_.assign((size_t)IMAGE_WIDTH + 1, 0.0);
	// About a second's average (the FFT itself spans a second): long enough for the noise floor to
	// be smooth, short enough to follow a signal that comes and goes.
	const double a = frames_ < 16 ? 1.0 / (frames_ + 1) : 1.0 / 16;
	for (int i = 0; i <= IMAGE_WIDTH; i++) avg_[i] += a * (w.Pwr(i) - avg_[i]);
	frames_++;
	return frames_ >= 16 && frames_ % EVERY == 0;
}

// The power above the floor in a band around centre (Hz), and where its middle is (the centroid
// of that excess) and how wide it is (its rms width about the centroid), if wanted.
double FskPair::band(double centre, double floor, double *centroid, double *width) const
{
	const int lo = (int)lround(centre) - HALF, hi = (int)lround(centre) + HALF;
	double sum = 0, moment = 0, moment2 = 0;
	for (int i = lo; i <= hi; i++) {
		const double e = avg_[i] - floor;
		if (e <= 0) continue;
		sum += e;
		moment += e * i;
		moment2 += e * (double)i * i;
	}
	const double mid = sum > 0 ? moment / sum : centre;
	if (centroid) *centroid = mid;
	if (width) *width = sum > 0 ? std::sqrt(std::max(0.0, moment2 / sum - mid * mid)) : 0;
	return sum;
}

FskPair::Estimate FskPair::find(double around, int range) const
{
	Estimate est;
	if (frames_ < 16) return est;
	const int top = IMAGE_WIDTH - (int)(SHIFT / 2) - HALF - 1, bottom = (int)(SHIFT / 2) + HALF + 1;
	const int c0 = std::max(bottom, (int)lround(around) - range), c1 = std::min(top, (int)lround(around) + range);
	if (c1 <= c0) return est;

	// The noise floor: the median power over a span much wider than the signal.
	const int a0 = std::max(0, (int)lround(around) - FLOOR_SPAN), a1 = std::min(IMAGE_WIDTH, (int)lround(around) + FLOOR_SPAN);
	if (a1 - a0 < FLOOR_SPAN) return est;
	std::vector<double> span(avg_.begin() + a0, avg_.begin() + a1 + 1);
	std::nth_element(span.begin(), span.begin() + span.size() / 2, span.end());
	const double floor = span[span.size() / 2];
	if (!(floor > 0)) return est;
	const double bandFloor = floor * (2 * HALF + 1);

	// For each centre, the weaker tone's power above the floor; the centres where that peaks, from
	// the strongest down.
	std::vector<double> score((size_t)(c1 - c0 + 1));
	for (int c = c0; c <= c1; c++)
		score[c - c0] = std::min(band(c + SHIFT / 2, floor), band(c - SHIFT / 2, floor));
	std::vector<int> peaks;
	for (int c = c0; c <= c1; c++) {
		const double v = score[c - c0];
		est.strength = std::max(est.strength, v / bandFloor);
		if (v >= STRONG * bandFloor && (c == c0 || v >= score[c - c0 - 1]) && (c == c1 || v > score[c - c0 + 1]))
			peaks.push_back(c);
	}
	std::sort(peaks.begin(), peaks.end(), [&](int a, int b) { return score[a - c0] > score[b - c0]; });

	// The first whose two tones, each at the centroid of its excess power, are 170 Hz apart (a
	// carrier beside a signal's tone is not) and both spread by the keying (a carrier is a line a
	// few Hz wide in this spectrum; a 100 baud tone's lobe tens of Hz), refined to their middle a
	// few times over (the bands follow): mark and space weigh the same.
	for (int at : peaks) {
		double c = at, mark = 0, space = 0, markWidth = 0, spaceWidth = 0;
		for (int k = 0; k < 4; k++) {
			band(c + SHIFT / 2, floor, &mark, &markWidth);
			band(c - SHIFT / 2, floor, &space, &spaceWidth);
			const double next = (mark + space) / 2;
			if (std::fabs(next - at) > HALF) break;
			const bool still = std::fabs(next - c) < 0.05;
			c = next;
			if (still) break;
		}
		if (std::fabs(mark - space - SHIFT) > SPREAD || std::min(markWidth, spaceWidth) < WIDE) continue;
		est.found = true;
		est.hz = c;
		est.strength = score[at - c0] / bandFloor;
		return est;
	}
	return est;
}
