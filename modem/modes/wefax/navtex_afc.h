// Our own tuning estimate beside fldigi's NAVTEX receiver (navtex.cxx, unchanged), used by the core
// (fax_core.cpp, NavtexCore) to cover two weak spots of fldigi's AFC (navtex_implementation::
// process_afc):
//
//  - It looks for the strongest bin in two 15 Hz bands, one at each tone where the receiver is now
//    (85-95 Hz either side of its centre, -10/+5 Hz around the space and -5/+10 Hz around the
//    mark), and goes to the average of the two weighted by each band's power. CCIR 476 characters
//    have four 1s (mark) and three 0s (space), so the mark band weighs more and the AFC settles
//    10-20 Hz above the signal (below it with Reverse). A signal whose tones are outside those
//    bands is not seen at all, so the AFC catches only about ±10 Hz (its "jump 85 Hz" step while
//    looking for a signal helps sometimes, when one band holds five times the other's power).
//  - With no signal, it follows whatever bin is strongest in those bands, so on noise or beside a
//    carrier the receiver wanders, by hundreds of Hz over a few minutes.
//
// FskPair keeps an average of the same waterfall spectrum both modems read (fldigi_shim.cpp: an
// 8192-point FFT at 8 kHz, every 64 ms) and looks for a NAVTEX signal's two tones, 170 Hz apart,
// within ±RANGE Hz of where the user tuned (±TRACK Hz of the signal once it has one): for each centre, the power above the noise floor in a
// band around each tone, and the weaker of the two (so one carrier, or noise, is not a pair). The
// best centre is then refined to the middle of the two tones' centroids, so mark and space count
// the same however often each is sent. It says nothing unless both tones stand out of the noise.
#pragma once

#include <vector>

class waterfall;

class FskPair {
public:
	static constexpr double SHIFT = 170;       // Hz, mark to space
	static constexpr int HALF = 30;            // Hz either side of a tone in its band
	static constexpr int RANGE = 150;          // Hz either side of where the user tuned searched
	static constexpr int TRACK = 40;           // Hz either side of a signal followed
	static constexpr int FLOOR_SPAN = 500;     // Hz either side over which the noise floor is the median
	static constexpr double STRONG = 1.0;      // the weaker tone's power above the floor, as a share of
	                                           // the floor's in its band, for a pair to count
	static constexpr double SPREAD = 8;        // Hz the two tones' centroids may be off 170 Hz apart
	static constexpr double WIDE = 6;          // Hz rms each tone's power spreads at least (a carrier: 2-3)
	static constexpr int EVERY = 8;            // spectra (64 ms each) between estimates: 0.5 s

	struct Estimate {
		bool found = false;
		double hz = 0;                         // the centre between the two tones
		double strength = 0;                   // the weaker tone's excess over the floor (see STRONG)
	};

	void reset();
	// Takes the waterfall's newest spectrum if it has one; true when an estimate is due.
	bool update(const waterfall &w);
	// The strongest pair within ±range Hz of around (Hz).
	Estimate find(double around, int range = RANGE) const;
private:
	std::vector<double> avg_;                  // power at 1 Hz steps, averaged
	long long frame_ = -1;                     // the waterfall's spectrum last taken
	int frames_ = 0;                           // spectra taken
	double band(double centre, double floor, double *centroid = nullptr, double *width = nullptr) const;
};
