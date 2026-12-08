// MT63 at 48 kHz around fldigi's modem (8 kHz): the receiver and transmitter the web page uses,
// with the resampling done here (a 241-tap windowed-sinc filter, by 6 each way, as RTTY's and
// Olivia's). No Emscripten: mt63_wasm.cpp binds it for JavaScript, and it builds natively for
// testing.
#pragma once

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

class modem;

struct MT63Config {
	int bandwidth = 1000;          // Hz: 500, 1000, 2000 (5, 10, 20 characters a second)
	bool longInterleave = true;    // 64 symbols of interleave (fldigi's "L" modes), else 32 ("S")
	bool eightBit = true;          // fldigi's "8-bit extended characters": bytes 128-255 as 127 + byte - 128
	bool longIntegration = false;  // fldigi's "long receive integration": the sync averages 32 symbols, not 16
	bool squelch = true;           // print only when the decoder's S/N is over the level
	double squelchLevel = 5;       // fldigi's squelch slider; compared with the decoder's S/N as a ratio (0..99.9)
	// fldigi's start tones, before the text: "Transmit lower start tone" (at the band's lowest
	// carrier; off, no tones at all), "Transmit upper start tone" (also one at the highest, each at
	// half the level) and "Tone Duration (secs)", 1 to 10 (fldigi sends 512-sample blocks at 8 kHz:
	// 4 s is 62 blocks, 3.968 s).
	bool startTones = true;
	bool upperTone = true;
	int toneSeconds = 4;
};

struct MT63Echo { size_t sample; uint8_t ch; };   // a byte sent, and where its first symbol starts (48 kHz)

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

class MT63Core {
public:
	MT63Core();
	~MT63Core();
	void configure(const MT63Config &c);
	const MT63Config &config() const { return cfg_; }
	// Where to listen: fldigi's frequency for MT63, the middle of the band (its lowest carrier is
	// bandwidth / 2 below; the 64 carriers are bandwidth / 64 apart). The receiver finds a signal
	// within 8 carriers either way (bandwidth / 8) by itself.
	void setFrequency(double hz);
	double frequency() const;
	std::string push(const float *samples, size_t n);   // 48 kHz audio in, bytes decoded out
	// The characters still in the decoder: a character is spread over the interleave (32 or 64
	// symbols), so the end of a transmission comes out that long after the signal stops, or now.
	// fldigi flushes when it starts transmitting.
	std::string flush();
	void reset();                      // forget what was heard (the frequency stays)
	double metric() const;             // the decoder's S/N as a ratio, 0..99.9 (what the squelch compares)
	double snr() const;                // dB, fldigi's status-bar s/n
	double offset() const;             // Hz, fldigi's status-bar f/o: the signal against the receiver
	// The bytes as MT63 at 48 kHz on hz (fldigi's frequency for the mode), with fldigi's start
	// tones and its ending (the interleave flushed with nulls, then the jamming symbol). Peak 1.
	std::vector<float> encode(const std::string &bytes, double hz, std::vector<MT63Echo> *echo = nullptr);
	// A transmission sent a piece at a time, as the text is typed (one modem from start to end).
	// txStart: a new one on hz, with the bandwidth, interleave, 8-bit and tones configured now;
	// its start tones go out with the first piece. txAdd: the bytes (a symbol each, two for a byte
	// over 127), then, if that came to fewer than minSamples (48 kHz), fldigi's idle (null
	// characters) up to that; with finish, the ending. starts: for each byte, the sample (from the
	// start of this piece) where its first symbol starts.
	void txStart(double hz);
	std::vector<float> txAdd(const std::string &bytes, size_t minSamples, bool finish, std::vector<long> *starts);
	void txEnd();
	// The transmitter's symbol, in samples at 48 kHz (a character a symbol).
	long symbolSamples() const;
private:
	MT63Config cfg_;
	std::unique_ptr<modem> rx_;
	std::unique_ptr<modem> tx_;
	double txHz_ = 1500;
	std::vector<double> upHist_;   // the streaming interpolator's last inputs
	std::vector<float> upStream(const std::vector<double> &in);
	FirResampler6 dec_;
	std::vector<double> buf8k_;
	void applySettings();
	void makeReceiver(double hz);
	modem *newTransmitter(double hz);
};
