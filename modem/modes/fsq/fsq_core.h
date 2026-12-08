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

	struct Tx;
private:
	FsqConfig cfg_;
	std::string dir_;
	std::unique_ptr<modem> rx_;
	std::unique_ptr<Resampler> dec_;
	std::vector<double> buf_;
	std::unique_ptr<Tx> tx_;
	std::vector<shim::Event> events_;
	void applySettings();
	void makeReceiver(double hz);
};
