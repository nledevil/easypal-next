// MFSK at 48 kHz around fldigi's modem (8 kHz; MFSK11 and MFSK22 at 11025 Hz): the receiver and
// transmitter the web page uses, with the resampling done here (a windowed-sinc filter 241 taps
// long at 48 kHz, as the RTTY and Olivia modems', in a polyphase form for any rate). No
// Emscripten: mfsk_wasm.cpp binds it for JavaScript, and it builds natively for testing.
#pragma once

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

class modem;

struct MfskConfig {
	std::string submode = "MFSK16";   // MFSK4, 8, 11, 16, 22, 31, 32, 64, 128, 64L, 128L
	bool reverse = false;      // tones descending (as an LSB signal)
	bool afc = true;           // follow a signal that drifts (fldigi's AFC)
	bool squelch = true;       // print only above the level
	double squelchLevel = 5;   // 0..100, against the decoder's metric (fldigi's slider)
};

// A submode's numbers: fldigi's modem rate, tones, tone spacing (Hz, also the symbol rate),
// samples a symbol at the modem rate, bits a symbol, interleaver depth.
struct MfskInfo { int samplerate; int tones; double spacing; int symlen; int symbits; int depth; };
bool mfskInfo(const std::string &submode, MfskInfo *info);

// A streaming resampler from one rate to another, by a windowed sinc (Blackman) cut off at half
// the lower rate, 241 taps long at 48 kHz (5 ms), in polyphase form. Causal: the output lags the
// input by half the filter, 2.5 ms (DELAY_S).
class Resampler {
public:
	static constexpr double DELAY_S = 120.0 / 48000;
	Resampler(int inRate, int outRate);
	void reset();
	void push(const double *in, size_t n, std::vector<double> &out);
	void push(const float *in, size_t n, std::vector<double> &out);
	int inRate() const { return inRate_; }
	int outRate() const { return outRate_; }
private:
	int inRate_, outRate_;
	long long L_, M_;                  // output m sits at input position m * M / L
	int taps_;                         // input samples a phase
	std::vector<double> table_;        // L phases of taps_ each, newest input first
	std::vector<double> hist_;         // the input, oldest first (trimmed now and then)
	long long histStart_ = 0;          // the input index of hist_[0]
	long long inCount_ = 0;            // input samples so far
	long long outCount_ = 0;           // output samples so far
	void produce(std::vector<double> &out);
};

class MfskCore {
public:
	MfskCore();
	~MfskCore();
	void configure(const MfskConfig &c);
	const MfskConfig &config() const { return cfg_; }
	MfskInfo info() const;
	// Where to listen: fldigi's frequency for the mode, the middle of the tones (the lowest is
	// half the bandwidth, (tones - 1) * spacing, below). AFC moves the receiver from there.
	// search: as a click on the waterfall, look near hz for an MFSK signal first (searchNear) and
	// tune to its middle if there is one. Returns where the receiver is now.
	double setFrequency(double hz, bool search = false);
	double frequency() const;
	// fldigi's MFSK has no search of its own (a click there only restarts the AFC, which pulls in a
	// quarter of a tone spacing), yet MFSK16 must be tuned within about 8 Hz. This looks through
	// the last 8 s of audio heard (48 symbols for the slow modes) for the submode's comb of tones:
	// an averaged spectrum (Hann windows 4 symbols long, half overlapped: bins a quarter of a
	// spacing wide), and in it the frequency within half the signal's width and 2 spacings of hz
	// where the tones' power adds up most. found: that power is over SEARCH_LEVEL times the
	// noise's (the spectrum's median around it); level: that ratio.
	struct Search { bool found; double hz; double level; };
	static constexpr double SEARCH_LEVEL = 2.0;
	Search searchNear(double hz) const;
	std::string push(const float *samples, size_t n);   // 48 kHz audio in, bytes decoded out
	void reset();                      // forget what was heard (the frequency stays)
	double metric() const;             // 0..100, the decoder's metric (fldigi's signal bar)
	double snr() const;                // dB, fldigi's status-bar s/n
	// The bytes as MFSK at 48 kHz on hz (fldigi's frequency for the mode), with fldigi's preamble,
	// the start (CR STX CR) and the end (CR EOT CR, the flush). Peak about 1. echo: for each byte,
	// the sample where it starts going out.
	std::vector<float> encode(const std::string &bytes, double hz, std::vector<long> *echo = nullptr);
	// A transmission sent a piece at a time, as the text is typed (one modem from start to end).
	// txStart: a new one on hz, with the submode and reverse configured now; fldigi's preamble and
	// start go out with the first piece. txAdd: the bytes, then, if that came to fewer than
	// minSamples (48 kHz), fldigi's idle (a null character and zero bits) up to that; with finish,
	// fldigi's end (CR EOT CR, the flush) and the end of the audio. starts: for each byte, the
	// sample (from the start of this piece) where it starts going out.
	void txStart(double hz);
	std::vector<float> txAdd(const std::string &bytes, size_t minSamples, bool finish, std::vector<long> *starts);
	void txEnd();

	// ------------------------------------------------------------ pictures (fldigi's MFSK pictures)
	// Received: fldigi's receiver, on a header in the text ("Pic:WxH;", "Pic:WxHC;" in colour,
	// "p4;" or "p2;" before the ";" at two or four times the speed), receives the picture that
	// follows into its picture window (fldigi/mfsk-pic.cxx's buffer). serial: pictures started;
	// active: being received; done: received to its end; cut: the receiver was reset before its
	// end; rows: rows with any pixel set (the last may be partly set). pictureRows(from): the RGB
	// bytes (three a pixel) of rows from..rows-1.
	struct Picture { int serial; bool active, done, cut, color; int w, h, rows; };
	Picture picture() const;
	std::string pictureRows(int from) const;
	// Sending: fldigi sends pictures in MFSK16, 32, 64 and 128 (its CAP_IMG). pictureStart makes
	// the whole over at the modem's rate (fldigi's preamble, the header, the picture at spp samples
	// a pixel: 8, 4 or 2; the end), for W x H RGB pixels, in colour or grey, on hz; it returns the
	// over's length at 48 kHz. picturePull: the next piece of it at 48 kHz, at most max samples;
	// empty at the end. pictureEnd: drop it.
	bool canPicture() const;
	size_t pictureStart(const uint8_t *rgb, int w, int h, bool color, int spp, double hz);
	std::vector<float> picturePull(size_t max);
	void pictureEnd();
private:
	struct Tx;                         // a transmitter: fldigi's modem and the resampler after it
	MfskConfig cfg_;
	std::unique_ptr<modem> rx_;
	std::unique_ptr<Tx> tx_;           // the streamed transmission
	std::unique_ptr<Tx> picTx_;        // a picture being sent
	std::vector<float> picOut_;        // its over at the modem's rate
	size_t picPos_ = 0;                // put out so far
	bool picTail_ = false;             // the resampler's tail put out
	mutable int picColorSerial_ = 0;   // picture(): the received picture's colour, found so far
	mutable int picColorScanned_ = 0;
	mutable bool picColor_ = false;
	std::unique_ptr<Resampler> dec_;   // 48 kHz to the modem rate
	std::vector<double> bufIn_;
	std::vector<double> heard_;        // the last seconds of audio at the modem's rate (searchNear)
	void applySettings();
	void makeReceiver(double hz);
	std::unique_ptr<Tx> newTx(double hz) const;
	std::vector<float> run(Tx &t, const std::string &bytes, size_t minSamples, bool finish, std::vector<long> *starts);
};
