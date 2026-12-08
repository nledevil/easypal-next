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
private:
	RttyConfig cfg_;
	std::unique_ptr<rtty> rx_;
	FirResampler6 dec_;
	std::vector<double> buf8k_;
	void applySettings();
};
