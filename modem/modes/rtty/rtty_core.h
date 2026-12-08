// RTTY at 48 kHz around fldigi's modem (8 kHz): the receiver and transmitter the web page uses,
// with the resampling done here (a 241-tap windowed-sinc filter, by 6 each way). No Emscripten:
// rtty_wasm.cpp binds it for JavaScript, and it builds natively for testing.
#pragma once

#include <memory>
#include <string>
#include <vector>

class rtty;

struct RttyConfig {
	double shift = 170;        // Hz: 85, 170, 425, 850 (any of fldigi's list, or another value)
	double baud = 45.45;       // 45.45 or 50 (any of fldigi's list)
	bool reverse = false;      // mark below space
	bool usos = true;          // unshift on space, receive and transmit
	bool afc = true;
	bool squelch = true;
	double squelchLevel = 5;   // 0..100, against the signal metric
};

struct RttyEcho { size_t sample; char ch; };   // a character sent, and where its audio ends (48 kHz)

class FirResampler6 {
public:
	FirResampler6();
	void reset();
	// 48 kHz in, 8 kHz out
	void decimate(const float *in, size_t n, std::vector<double> &out);
	// 8 kHz in, 48 kHz out
	static std::vector<float> interpolate(const std::vector<double> &in);
	static const std::vector<double> &taps();
private:
	std::vector<double> hist_;   // the last taps-1 input samples
	int phase_ = 0;              // input samples until the next output
};

class RttyCore {
public:
	RttyCore();
	~RttyCore();
	void configure(const RttyConfig &c);
	const RttyConfig &config() const { return cfg_; }
	void setFrequency(double hz);      // the centre between mark and space
	double frequency() const;          // where the receiver is now (AFC moves it)
	std::string push(const float *samples, size_t n);   // 48 kHz audio in, text decoded out
	void reset();                      // forget what was heard (the frequency stays)
	double metric() const;             // 0..100
	double snr() const;                // dB, as fldigi's status bar
	// The text as RTTY at 48 kHz, centred on hz: fldigi's 2 LTRS to start, CR LF at the end.
	std::vector<float> encode(const std::string &text, double hz, std::vector<RttyEcho> *echo = nullptr);

	// A transmission sent a piece at a time, as the text is typed: one transmitter from the first
	// LTRS to the closing CR LF, so the bit timing runs on unbroken from piece to piece.
	// txStart: a new one centred on hz, with the shift, speed and reverse configured now.
	// txAdd: the text; then, if that came to fewer than minSamples (48 kHz), fldigi's idle (LTRS,
	// its "diddle") up to at least that many; finish: then CR LF and the end. starts: for each
	// character of text, the sample in this piece where it starts going out (a new line: its CR).
	void txStart(double hz);
	std::vector<float> txAdd(const std::string &text, size_t minSamples, bool finish, std::vector<int> *starts);
	bool txFinished() const { return !tx_; }
private:
	std::unique_ptr<rtty> tx_;
	double txHz_ = 1500;
	std::vector<double> upHist_;   // the streaming interpolator's last input samples, newest last
	std::vector<float> upStream(const std::vector<double> &in);
	RttyConfig cfg_;
	std::unique_ptr<rtty> rx_;
	FirResampler6 dec_;
	std::vector<double> buf8k_;
	void applySettings();
};
