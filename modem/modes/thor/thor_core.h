// THOR and DominoEX at 48 kHz around fldigi's modems, which run at 8000, 11025 or 16000 Hz by
// submode: the receiver and transmitter the web page uses, with the resampling done here (a
// windowed-sinc polyphase filter each way). No Emscripten: thor_wasm.cpp binds it for JavaScript,
// and it builds natively for testing.
#pragma once

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

class modem;

struct ThorConfig {
	std::string mode = "thor-16";   // "thor-micro", "thor-4" ... "thor-100", "dominoex-micro" ... "dominoex-88"
	bool reverse = false;           // tones descending (as an LSB signal)
	bool squelch = true;            // print only above the squelch level
	double squelchLevel = 5;        // 0..100, fldigi's squelch slider, against the signal metric
	bool fec = false;               // DominoEX: MultiPSK's FEC (fldigi's "MultiPSK-compatible FEC")
	std::string secText = "EasyPal Next ";   // sent while idle, as fldigi's secondary text
};

struct ThorEcho { size_t sample; uint8_t ch; };   // a character sent, and where its first symbol starts (48 kHz)

// A rational resampler, fin to fout Hz (both whole numbers): a Blackman-windowed sinc, cut off at
// 3800 Hz or 0.45 of the lower rate, 3 ms either side, one filter for each of the output's phases
// against the input. Each output sample sits at the same time as the input it is made from (no
// delay): an output is put out once the 3 ms of input after it has arrived, and flush() feeds
// silence to put out the rest.
class Resampler {
public:
	Resampler(int fin, int fout);
	void reset();
	void process(const double *in, size_t n, std::vector<double> &out);
	void flush(std::vector<double> &out);   // the outputs up to the end of the input so far
	int fin() const { return fin_; }
	int fout() const { return fout_; }
private:
	int fin_, fout_, L_, M_, H_;     // fout/fin = L/M; H_: input samples either side
	std::vector<double> table_;      // L_ phases of 2 H_ taps
	std::vector<double> buf_;        // input from bufStart_ on
	long long bufStart_ = 0;
	long long n_ = 0;                // the next output
	long long inEnd() const { return bufStart_ + (long long)buf_.size(); }
	void run(std::vector<double> &out, long long limit);   // outputs at input positions before limit
};

class ThorCore {
public:
	ThorCore();
	~ThorCore();
	void configure(const ThorConfig &c);
	const ThorConfig &config() const { return cfg_; }
	bool known(const std::string &mode) const;   // a submode this core has
	// Where to listen: fldigi's frequency for the mode (the waterfall's cursor), the middle of the
	// tones. The receiver hears tones a few tone spacings beyond the signal's edges either way.
	void setFrequency(double hz);
	double frequency() const;
	std::string push(const float *samples, size_t n);   // 48 kHz audio in, bytes decoded out
	void reset();                      // forget what was heard (the frequency stays)
	double metric() const;             // 0..100, the receiver's signal metric (what the squelch compares)
	double snr() const;                // dB, fldigi's status-bar s/n (put while the squelch is open); -99 none
	int err() const;                   // THOR: fldigi's status-bar "err" (100 - the FEC's confidence), %; -1 none
	std::string secondary();           // the other station's idle text heard since the last call
	// The submode's numbers, from fldigi's modem: its sample rate, samples a symbol, and bandwidth
	// (18 tone spacings, Hz).
	int sampleRate() const;
	int symbolLength() const;
	double bandwidth() const;
	// The bytes as THOR or DominoEX at 48 kHz on hz (fldigi's frequency for the mode), as fldigi
	// sends an over: preamble, CR STX CR, the text, CR EOT CR, the flush and the soft stop.
	std::vector<float> encode(const std::string &bytes, double hz, std::vector<ThorEcho> *echo = nullptr);
	// A transmission sent a piece at a time, as the text is typed (one modem from start to end).
	// txStart: a new one on hz, with the submode, reverse and FEC configured now; its preamble
	// goes out with the first piece. txAdd: the bytes, then, if that came to fewer than minSamples
	// (48 kHz), fldigi's idle (the secondary text) up to that; with finish, the end of the over.
	// starts: for each byte, the sample (from the start of this piece) where its first symbol starts.
	void txStart(double hz);
	std::vector<float> txAdd(const std::string &bytes, size_t minSamples, bool finish, std::vector<long> *starts);
	void txEnd();

	// ------------------------------------------------------------ pictures (fldigi's THOR pictures)
	// Received: a header in the text ("pic%" and a letter: T, M, P, S, L, V in colour at fldigi's
	// sizes 59x74, 120x150, 240x300, 160x120, 320x240, 640x480, lower case or F in grey; A the
	// other station's avatar) puts fldigi's receiver into picture mode for the picture that
	// follows, into its picture window (fldigi/thor-pic.cxx's buffer). serial: pictures started;
	// active: being received; done: received to its end; cut: the receiver was reset first; rows:
	// rows with any pixel set (the last may be partly set). pictureRows(from): the RGB bytes of
	// rows from..rows-1.
	struct Picture { int serial; bool active, done, cut, color, avatar; int w, h, rows; };
	Picture picture() const;
	std::string pictureRows(int from) const;
	// Sending: fldigi sends pictures in THOR 11, 16, 22, 25, 32, 44 and 56 (its CAP_IMG); not
	// THOR 25 here, whose receiver decodes the header only after the picture has started.
	// pictureStart makes the whole over at the modem's rate (preamble, CR STX CR, the header with
	// our idle NULs around it in THOR 32, 44 and 56 (see setHeaderPads), the
	// picture, CR EOT CR and the flush) for the RGB pixels at size sizeIndex (0..5, as above), in
	// colour or grey, on hz; it returns the over's length at 48 kHz (0: no pictures in this
	// submode). picturePull: its next piece at 48 kHz, at most max samples; empty at the end.
	bool canPicture() const;
	size_t pictureStart(const uint8_t *rgb, int sizeIndex, bool color, double hz);
	// Our avatar (59 x 74 RGB) as fldigi sends it (its avatar box's right click): the over's
	// start, "pic%A", the avatar in colour, the end. Pulled and ended as a picture; 0 as above.
	size_t avatarStart(const uint8_t *rgb, double hz);
	std::vector<float> picturePull(size_t max);
	void pictureEnd();
	// Our NULs around a picture header (thor_core.cpp's HEADER_PADS), on by default; off sends
	// fldigi's over exactly (the tests check our receiver with it).
	void setHeaderPads(bool on) { headerPads_ = on; }

	struct Tx;   // a transmitter and its resampler
private:
	size_t imageOver(const uint8_t *rgb, int sizeIndex, bool color, bool avatar, double hz);
	bool headerPads_ = true;
	std::unique_ptr<Tx> picTx_;        // a picture being sent
	std::vector<float> picOut_;        // its over at the modem's rate
	size_t picPos_ = 0;                // put out so far
	bool picTail_ = false;             // the resampler's tail put out
	ThorConfig cfg_;
	std::unique_ptr<modem> rx_;
	std::unique_ptr<Resampler> dec_;
	std::vector<double> buf_;
	std::unique_ptr<Tx> tx_;
	void applySettings();
	void makeReceiver(double hz);
};
