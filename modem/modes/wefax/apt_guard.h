// Our own listening beside fldigi's weather fax receiver (wefax.cxx, unchanged), used by the core
// (fax_core.cpp) to cover two weak spots of fldigi's:
//
//  - fldigi hears the APT tones by counting black/white transitions of its demodulated signal,
//    after its input filter. Narrow (fldigi's default) cuts off about 400 Hz either side of the
//    carrier, so the 450 Hz stop tone comes out at a fraction of full swing and the thresholds
//    (above 215, below 40) are crossed only now and then: the stop is missed even at 15-20 dB S/N,
//    and the picture runs on into the noise until the correlation drops.
//  - After a picture, fldigi's line-to-line correlation is averaged over many lines and its state
//    (a static in correlation_state) still says "image" for a good 20 s of noise: fldigi starts
//    phasing and then a picture on that noise.
//
// FaxTones demodulates the same 11025 Hz audio with its own wider filter (±1200 Hz) and measures,
// every quarter second, the share of the demodulated signal's power at the APT tone (a matched
// filter for its fundamental: a square wave puts 81% of its power there, noise a few thousandths),
// looks for phasing lines (black with 5% white, once a line), and measures the correlation of
// each line with the one before, afresh (lines with an APT tone in them do not count: a tone
// repeats exactly from line to line, which is what keeps fldigi's average up after a fax).
#pragma once

#include <complex>
#include <cstdint>
#include <vector>

class FaxTones {
public:
	FaxTones();
	void configure(int startHz, int lpm);     // APT start (300 or 675 Hz) and the line rate
	void reset();
	// x: 11025 Hz audio, as fldigi gets it; carrier: where fldigi's receiver is (AFC moves it).
	void push(const double *x, int n, double carrier);

	// Events since the last call (each tone once per hearing, while it lasts).
	bool takeStart();
	bool takeStop();
	bool takePhasing();
	double stopSeconds() const { return stop_.run * BLOCK_S; }   // how long the stop tone has been heard
	double startLevel() const { return lastStart_; }               // the last block's share, 0..1
	double stopLevel() const { return lastStop_; }
	double startSeconds() const { return start_.run * BLOCK_S; }
	double lineCorr() const { return lastCorr_; }             // the last line's with the one before
	int correlatedLines() const { return corrRun_; }          // lines in a row like the one before

	static constexpr int RATE = 11025;
	static constexpr double BLOCK_S = 0.25;
	static constexpr int BLOCK = 2756;     // samples a block (0.25 s)
	static constexpr int HISTORY = 12;     // blocks looked back over (3 s)
	static constexpr int NEED = 7;         // of which this many hold the tone (1.75 s)
	static constexpr double SHARE = 0.05;  // the tone's share of the power in a block that counts
	static constexpr double CORR = 0.3;    // a line this correlated with the one before is a picture's
private:
	struct Tone {
		double hz = 0;
		uint32_t hits = 0;                 // a bit a block, newest lowest
		bool on = false, fired = false;
		int run = 0;                       // blocks since this hearing began
	};
	int lpm_ = 120;
	Tone start_, stop_;
	double lastStart_ = 0, lastStop_ = 0;
	// Demodulation
	std::vector<double> taps_;
	std::vector<std::complex<double>> ring_;
	size_t ringPos_ = 0;
	double oscPhase_ = 0;
	std::complex<double> prev_{ 0, 0 };
	// The block being measured: a phasor per frequency (tone ± 4 Hz), and the power.
	static constexpr int NF = 6;
	double fHz_[NF] = {};
	std::complex<double> acc_[NF], rot_[NF], step_[NF];
	double sum_ = 0, sum2_ = 0;
	int count_ = 0;
	// Phasing lines
	double ma_[16] = {};
	int maPos_ = 0;
	double maSum_ = 0;
	int lineLen_ = 0, linePos_ = 0, black_ = 0, white_ = 0, phasingRun_ = 0;
	bool phasingEvent_ = false;
	// Line to line correlation: each line as the means of groups of 8 samples.
	static constexpr int GROUP = 8;
	std::vector<double> line_, prevLine_;
	double group_ = 0;
	int groupN_ = 0;
	double lastCorr_ = 0;
	int corrRun_ = 0;
	bool toneInLine_ = false;
	void endLine();

	void endBlock();
	void judge(Tone &t, double share);
};
