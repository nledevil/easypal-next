// FSQ and IFKP at 48 kHz around fldigi's modems, which run at 12000 Hz (FSQ) and 16000 Hz (IFKP):
// the receiver and transmitter the web page uses, with the resampling done here (a windowed-sinc
// polyphase filter each way), and FSQ's directed-mode (FSQCALL) parser's messages, heard stations,
// answers and saved '#' messages passed on. No Emscripten: fsq_wasm.cpp binds it for JavaScript,
// and it builds natively for testing.
#pragma once

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

#include "shim_io.h"

class modem;

struct FsqConfig {
	std::string mode = "fsq";       // "fsq" or "ifkp"
	double fsqBaud = 4.5;           // FSQ: 2, 3, 4.5 or 6 (fldigi's speeds; 1.5 works too)
	int ifkpBaud = 1;               // IFKP: 0 = 0.5x, 1 = 1.0x, 2 = 2.0x (fldigi's ifkp_baud)
	bool squelch = true;            // print only above the squelch level
	double squelchLevel = 20;       // 0..100, fldigi's squelch slider, against the signal metric
	std::string myCall;             // our call, as FSQ sends it in each over's header and listens for
	std::string myQth;              // FSQ's answer to '@' (fldigi's "QTH"; the page gives the grid)
	bool lowercase = false;         // FSQ: our call in lower case (fldigi's fsq_lowercase)
	bool freqLock = true;           // IFKP: always on 1500 Hz (fldigi's ifkp_freqlock, on by default)
};

struct FsqEcho { size_t sample; uint8_t ch; };    // a character sent, and where its first symbol starts (48 kHz)
struct FsqFile { std::string name, text; };       // an FSQ '#' message, as fldigi saves it

// A rational resampler, fin to fout Hz: as thor_core.h's (a Blackman-windowed sinc, cut off at
// 3800 Hz or 0.45 of the lower rate, 3 ms either side, no delay).
class Resampler {
public:
	Resampler(int fin, int fout);
	void reset();
	void process(const double *in, size_t n, std::vector<double> &out);
	void flush(std::vector<double> &out);
private:
	int L_, M_, H_;
	std::vector<double> table_;
	std::vector<double> buf_;
	long long bufStart_ = 0;
	long long n_ = 0;
	long long inEnd() const { return bufStart_ + (long long)buf_.size(); }
	void run(std::vector<double> &out, long long limit);
};

class FsqCore {
public:
	// dir: where FSQ's '#' messages are saved (fldigi's TempDir); emptied of them as they are read.
	explicit FsqCore(const std::string &dir = "/fsq/");
	~FsqCore();
	void configure(const FsqConfig &c);
	const FsqConfig &config() const { return cfg_; }
	// Where to listen: fldigi's frequency for the mode, the middle of the tones (FSQ's signal is
	// 290 Hz wide, IFKP's 386 Hz). IFKP with freqLock stays on 1500 Hz.
	void setFrequency(double hz);
	double frequency() const;
	std::string push(const float *samples, size_t n);   // 48 kHz audio in, text decoded out (UTF-8)
	std::vector<shim::Event> events();                   // what the parser said meanwhile (shim_io.h)
	std::vector<FsqFile> files();                        // '#' messages saved meanwhile
	void reset();                      // forget what was heard (the frequency stays)
	double metric() const;             // 0..100, the receiver's signal metric (what the squelch compares)
	double snr() const;                // dB, the receiver's s/n estimate (fldigi's s2n)
	bool squelchOpen() const;          // FSQ: fldigi's fsq_squelch_open(); IFKP: the metric over the level
	int sampleRate() const;
	double bandwidth() const;
	int txSymbolLength() const;        // samples a symbol at the modem's rate, as sent at this speed
	std::string crc(const std::string &s) const;   // fldigi's CRC8 (crc8.h), two hex digits

	// The bytes as an over at 48 kHz on hz: FSQ, as fldigi sends it in directed mode (" \n",
	// mycall, ':', the CRC of mycall, the text, then "  \b  " and the flush); IFKP, two idle
	// symbols, the text and one idle.
	std::vector<float> encode(const std::string &bytes, double hz, std::vector<FsqEcho> *echo = nullptr);
	// A transmission sent a piece at a time, as the text is typed: txStart, then txAdd(bytes,
	// minSamples, finish, starts) as in thor_core.h, the idle being the modem's own (FSQ: symbols
	// 28 and 30, IFKP: a null), then txEnd.
	void txStart(double hz);
	std::vector<float> txAdd(const std::string &bytes, size_t minSamples, bool finish, std::vector<long> *starts);
	void txEnd();

	// ------------------------------------------------------------ pictures (fldigi's FSQ and IFKP pictures)
	// Received: FSQ, a '%' message for us or allcall ("k1abc% L"; S, L, V, P, M colour at fldigi's
	// sizes 160x120, 320x240, 640x480, 240x300, 120x150; F, p, m grey 640x480, 240x300, 120x150);
	// IFKP, "pic%" and a letter in the text (T, S, L, V, P, M colour, 59x74 to 640x480; the lower
	// case and F grey; A the other station's avatar, 59x74 colour) puts fldigi's receiver into
	// picture mode for the picture that follows, into its picture window (the shim's buffer).
	// serial: pictures started; active: being received; done: received to its end; cut: the
	// receiver was reset first; rows: rows with any pixel set (the last may be partly set).
	// pictureRows(from): the RGB bytes of rows from..rows-1.
	struct Picture { int serial; bool active, done, cut, color, avatar; int w, h, rows; };
	Picture picture() const;
	std::string pictureRows(int from) const;
	// Sending, as fldigi's Xmt buttons do: FSQ sends the over "to% X" (to: the call it is for, or
	// allcall) at 3 baud whatever the speed (fsq.cxx: "must use 3 baud symlen for image xfrs"),
	// then the picture; IFKP sends " pic%X", a null, its sync tone and the picture. rgb: w x h
	// pixels, three bytes each; color or grey. Returns the over's length at 48 kHz, 0 if fldigi
	// doesn't offer that size and colour in the mode (FSQ: no 59x74, and 160x120 and 320x240 in
	// colour only). picturePull: its next piece at 48 kHz, at most max samples; empty at the end.
	size_t pictureStart(const uint8_t *rgb, int w, int h, bool color, double hz, const std::string &to = "allcall");
	// IFKP: our avatar (59x74 colour) after "pic%A", as fldigi's avatar box sends it; 0 in FSQ.
	size_t avatarStart(const uint8_t *rgb, double hz);
	std::vector<float> picturePull(size_t max);
	void pictureEnd();

	// ------------------------------------------------------------ fldigi's heard lists
	// FSQ's and IFKP's, as fldigi's main window keeps them (fl_digi.cxx's add_to_heard_list): each
	// station once, newest first, "call,HH:MM,-5 db" (UTC). fsq.cxx's '$' answer is "call Heard:"
	// and FSQ's list as heard_list() gives it. clearHeard(): fldigi's clear_heard_list(), both.
	std::vector<std::string> heard(bool ifkp) const;
	void clearHeard();
	// The clock fldigi's heard list and file names read: 0 for the real one, or a fixed time
	// (seconds since 1970, UTC), for tests.
	void setClock(double unixSeconds);

	struct Tx;
private:
	FsqConfig cfg_;
	std::string dir_;
	std::unique_ptr<modem> rx_;
	std::unique_ptr<Resampler> dec_;
	std::vector<double> buf_;
	std::unique_ptr<Tx> tx_;
	std::vector<shim::Event> events_;
	std::unique_ptr<Tx> picTx_;        // a picture being sent
	std::vector<float> picOut_;        // its over at the modem's rate
	size_t picPos_ = 0;                // put out so far
	bool picTail_ = false;             // the resampler's tail put out
	size_t imageOver(const uint8_t *rgb, int w, int h, bool color, bool avatar, double hz, const std::string &to);
	void applySettings();
	void makeReceiver(double hz);
};
