// Olivia and Contestia at 48 kHz around fldigi's modems (8 kHz): the receiver and transmitter the
// web page uses, with the resampling done here (a 241-tap windowed-sinc filter, by 6 each way). No
// Emscripten: olivia_wasm.cpp binds it for JavaScript, and it builds natively for testing.
#pragma once

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

class modem;

struct OliviaConfig {
	bool contestia = false;    // Contestia (6-bit characters, capitals) instead of Olivia
	int tones = 8;             // 4, 8, 16, 32, 64 (2..256, a power of two)
	int bandwidth = 500;       // Hz: 125, 250, 500, 1000, 2000
	bool reverse = false;      // tones descending (as an LSB signal)
	bool squelch = true;       // print only above the S/N level
	double squelchLevel = 5;   // 0..100, fldigi's squelch slider: the decoder's threshold is level/5 + 3
};

struct OliviaEcho { size_t sample; uint8_t ch; };   // a character sent, and how much audio was out then (48 kHz)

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

class OliviaCore {
public:
	OliviaCore();
	~OliviaCore();
	void configure(const OliviaConfig &c);
	const OliviaConfig &config() const { return cfg_; }
	// Where to listen: fldigi's frequency for the mode (the waterfall's cursor), which is near the
	// middle of the tones. The decoder finds a signal within its tuning margin (8 FFT bins: 4 tone
	// spacings either way) by itself.
	void setFrequency(double hz);
	double frequency() const;
	std::string push(const float *samples, size_t n);   // 48 kHz audio in, bytes decoded out
	// The characters still in the decoder: it prints each FEC block about four blocks after it
	// has heard it (the synchronizer integrates over them), so the end of a transmission comes out
	// some seconds after the signal stops, or now. fldigi flushes when it starts transmitting.
	std::string flush();
	void reset();                      // forget what was heard (the frequency stays)
	double metric() const;             // 0..100, from the decoder's S/N
	double snr() const;                // dB, fldigi's status-bar s/n (updated as characters print)
	double offset() const;             // Hz, fldigi's status-bar f/o: the signal against the receiver
	// The bytes as Olivia or Contestia at 48 kHz on hz (fldigi's frequency for the mode), with
	// fldigi's start and stop tones. Peak about 1.
	std::vector<float> encode(const std::string &bytes, double hz, std::vector<OliviaEcho> *echo = nullptr);
	// A transmission sent a piece at a time, as the text is typed (one modem from start to end).
	// txStart: a new one on hz, with the mode, tones, bandwidth and reverse configured now; its
	// start tones go out with the first piece. txAdd: the bytes, then, if that came to fewer than
	// minSamples (48 kHz), fldigi's idle (null characters) up to that; with finish, what is still
	// in the encoder, the stop tones and the end. starts: for each byte, the sample (from the start
	// of this piece, maybe past its end) where the FEC block carrying it starts.
	void txStart(double hz);
	std::vector<float> txAdd(const std::string &bytes, size_t minSamples, bool finish, std::vector<long> *starts);
	void txEnd();
private:
	OliviaConfig cfg_;
	std::unique_ptr<modem> rx_;
	std::unique_ptr<modem> tx_;
	double txHz_ = 1500;
	size_t txSamples_ = 0;         // 8 kHz samples the stream has put out
	std::vector<double> upHist_;   // the streaming interpolator's last inputs
	std::vector<float> upStream(const std::vector<double> &in);
	FirResampler6 dec_;
	std::vector<double> buf8k_;
	void applySettings();
	void makeReceiver(double hz);
};
