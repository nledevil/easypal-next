// Hellschreiber at 48 kHz around fldigi's Hell modem (feld.cxx), which runs at 8000 Hz: the
// receiver and transmitter the web page uses, with the resampling done here (a windowed-sinc
// polyphase filter each way, as THOR's). Hell is not decoded to text: the receiver paints columns
// of grey pixels, as fldigi's Hell raster shows them, and the eye reads them. No Emscripten:
// hell_wasm.cpp binds it for JavaScript, and it builds natively for testing.
#pragma once

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

class HellModem;

struct HellConfig {
	// "feld" (Feld Hell), "slow" (Slow Hell), "x5" (Hell X5), "x9" (Hell X9), "fsk245" (FSK Hell-245),
	// "fsk105" (FSK Hell-105), "hell80" (Hell 80): fldigi's seven Hell modes
	std::string mode = "feld";
	bool reverse = false;        // FSK modes: black on the higher tone (a station on LSB)
	bool squelch = false;        // paint only while the metric is over the level
	double squelchLevel = 5;     // 0..100, fldigi's squelch slider, against the metric
	double filterHz = 0;         // the receive filter (fldigi's slider, 10-2400 Hz); 0: the mode's default
	int rxHeight = 20;           // pixels a received column (fldigi: 14-42, even)
	int rxWidth = 2;             // each received column painted 1-4 times
	bool blackboard = false;     // white on black
	int agc = 2;                 // 1 slow, 2 medium, 3 fast
	int font = 4;                // the transmit font, 0-14 (fldigi's list; 4 is "hell", its default)
	int txWidth = 1;             // each transmitted column sent 1-3 times
	int pulse = 1;               // pulse edges: 0 4 ms, 1 2 ms, 2 1 ms, 3 hard keying
	bool idleDots = false;       // send dots while the typist is behind (else blank columns)
};

// A rational resampler, fin to fout Hz (both whole numbers): a Blackman-windowed sinc, cut off at
// 3800 Hz or 0.45 of the lower rate, 3 ms either side, one filter for each of the output's phases
// against the input. Each output sample sits at the same time as the input it is made from (no
// delay): an output is put out once the 3 ms of input after it has arrived, and flush() feeds
// silence to put out the rest. (THOR's, modem/modes/thor/thor_core.cpp.)
class Resampler {
public:
	Resampler(int fin, int fout);
	void reset();
	void process(const double *in, size_t n, std::vector<double> &out);
	void flush(std::vector<double> &out);
	int fin() const { return fin_; }
	int fout() const { return fout_; }
private:
	int fin_, fout_, L_, M_, H_;
	std::vector<double> table_;
	std::vector<double> buf_;
	long long bufStart_ = 0;
	long long n_ = 0;
	long long inEnd() const { return bufStart_ + (long long)buf_.size(); }
	void run(std::vector<double> &out, long long limit);
};

class HellCore {
public:
	HellCore();
	~HellCore();
	void configure(const HellConfig &c);
	const HellConfig &config() const { return cfg_; }
	bool known(const std::string &mode) const;
	// Where to listen: fldigi's frequency for Hell, the carrier (AM modes) or the middle of the two
	// tones (FSK modes), the middle of the receive filter.
	void setFrequency(double hz);
	double frequency() const;
	// 48 kHz audio in; out: the columns painted, each columnHeight() grey levels (0 black .. 255
	// white, the bottom pixel first: two copies of the column, the one before below this one), one
	// after another, each rxWidth times.
	std::vector<uint8_t> push(const float *samples, size_t n);
	void reset();                      // forget what was heard (the frequency stays)
	double metric() const;             // 0..100, fldigi's metric (1000 x the AGC level), what the squelch compares
	double level() const;              // the AGC level itself (not clamped): the average amplitude in the filter
	int columnHeight() const;          // 2 x rxHeight
	// The mode's numbers, from fldigi's modem: transmitted pixels a second (14 a column), the
	// signal's bandwidth (fldigi's, for the waterfall), and the receive filter it starts with.
	double pixelRate() const;
	double bandwidth() const;
	double defaultFilter() const;
	// A character of a font as fldigi sends it: its columns, each 14 bits, bit 0 the bottom row
	// (sent first); empty for a character the font has no columns for (space).
	std::vector<int> glyph(int font, int ch);
	// The bytes as Hell at 48 kHz on hz, as fldigi sends an over: three dots, the text, three dots
	// and a space. starts: for each byte, the sample where its first column starts.
	std::vector<float> encode(const std::string &bytes, double hz, std::vector<long> *starts = nullptr);
	// A transmission sent a piece at a time, as the text is typed (one modem from start to end).
	// txStart: a new one on hz, with the mode and settings configured now; its three dots go out
	// with the first piece. txAdd: the bytes, then, if that came to fewer than minSamples (48 kHz),
	// fldigi's idle (blank columns, or dots) up to that; with finish, the end of the over.
	void txStart(double hz);
	std::vector<float> txAdd(const std::string &bytes, size_t minSamples, bool finish, std::vector<long> *starts);
	void txEnd();

	struct Tx;
private:
	HellConfig cfg_;
	std::unique_ptr<HellModem> rx_;
	std::unique_ptr<Resampler> dec_;
	std::vector<double> buf_;
	std::unique_ptr<Tx> tx_;
	double defaultFilter_ = 0;
	void applySettings();
	void makeReceiver(double hz);
};
