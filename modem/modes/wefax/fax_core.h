// Weather fax and NAVTEX receivers at 48 kHz around fldigi's modems (11025 Hz): what the web page
// uses, with the resampling done here (to 11025 Hz for the modem and to 8 kHz for the waterfall
// measurements both modems take their s/n and AFC from, fldigi_shim.cpp). No Emscripten:
// fax_wasm.cpp binds it for JavaScript, and it builds natively for testing.
//
// Receive only: weather fax and NAVTEX are broadcasts that hams listen to.
#pragma once

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

#include "shim_io.h"

class wefax;
class navtex;

// A streaming resampler from one rate to another, by a windowed sinc (Blackman) cut off at half
// the lower rate, 241 taps long at 48 kHz (5 ms), in polyphase form (as the MFSK modem's,
// modem/modes/mfsk). Causal: the output lags the input by half the filter, 2.5 ms (DELAY_S).
class Resampler {
public:
	static constexpr double DELAY_S = 120.0 / 48000;
	Resampler(int inRate, int outRate);
	void reset();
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

// 48 kHz audio to a modem at 11025 Hz in fldigi's blocks (512 samples at most, as wefax.cxx
// wants), with the waterfall (8 kHz) fed just ahead of each block, as fldigi's receive loop does.
class Feeder {
public:
	Feeder();
	template <class F> void push(const float *in, size_t n, F &&process);
	void reset();
private:
	Resampler toModem_, toWaterfall_;
	std::vector<double> modemBuf_, wfBuf_;
	size_t wfUsed_ = 0;
	long long modemDone_ = 0, wfDone_ = 0;
};

// ---------------------------------------------------------------- weather fax
struct WefaxConfig {
	int ioc = 576;              // index of cooperation: 576 (1809 pixels a line) or 288 (904)
	int lpm = 120;              // lines a minute: 240, 120, 90 or 60
	int filter = 0;             // fldigi's input filter: 0 narrow, 1 medium, 2 wide
	bool afc = true;            // follow the carrier within 25 Hz of 1900 Hz (fldigi's AFC)
	bool autoCenter = true;     // find the picture's margin and move it to the left edge
	int maxRows = 4000;         // a picture ends (and is saved) after this many rows
	double slant = 0;           // percent, fldigi's "Tilt": corrects a sound card's clock error
};

class WefaxCore {
public:
	WefaxCore();
	~WefaxCore();
	void configure(const WefaxConfig &c);   // a new IOC starts a new receiver
	const WefaxConfig &config() const { return cfg_; }
	void setDial(double hz);                 // the radio's frequency, for the saved pictures' comments
	void push(const float *samples, size_t n);   // 48 kHz
	void reset();                            // a new receiver, waiting for the APT start

	// fldigi's buttons
	void skipApt();                          // as if the APT start had been heard: look for phasing
	void skipPhasing();                      // as if phasing had been found: the picture starts now
	void abort();                            // drop the picture and wait for the next APT start
	void setManual(bool on);                 // non-stop: no APT or phasing, rows from now on
	bool manual() const;
	void setCenter(int px);                  // fldigi's "Align": move this picture right by px (left if < 0)
	int center() const;                      // where it is now (the automatic centring moves it too)
	faxpic::Saved saveNow();                 // the picture so far, as fldigi's Save ("gui")

	// What it hears
	std::string state() const;               // fldigi's status: "APT start", "Rx  Phasing", "Rx  Image"...
	double metric() const;                   // line-to-line correlation x 100 (fldigi's signal bar)
	double snr() const;                      // dB, the status bar's s/n
	double carrier() const;                  // Hz, where the receiver is (AFC moves it)
	int lpm() const;
	std::vector<faxpic::Saved> takeSaved();  // pictures finished since the last call
private:
	WefaxConfig cfg_;
	bool manual_ = false;
	std::unique_ptr<wefax> rx_;
	Feeder feed_;
	void applySettings();
};

// ---------------------------------------------------------------- NAVTEX
struct NavtexConfig {
	bool sitorB = false;        // plain SITOR-B: no ZCZC/NNNN messages, just the text
	bool afc = true;
	bool reverse = false;       // mark and space swapped (an LSB receiver)
	bool ita2 = false;          // figures as ITA2 (fldigi's option; US TTY's by default)
};

struct NavtexMessage {
	char origin = '?';          // B1: the station
	char subject = '?';         // B2: the kind of message
	int number = -1;            // B3B4: its number, -1 if the header was lost
	std::string text;           // as fldigi shows it (with "[Lost header]:" or ":[Lost trailer]")
};

class NavtexCore {
public:
	NavtexCore();
	~NavtexCore();
	void configure(const NavtexConfig &c);   // SITOR-B on or off starts a new receiver
	const NavtexConfig &config() const { return cfg_; }
	void setFrequency(double hz);            // the centre, between mark and space (fldigi: 1000 Hz)
	double frequency() const;                // where AFC has it now
	std::string push(const float *samples, size_t n);   // 48 kHz in, the characters printed out
	void reset();
	std::vector<NavtexMessage> takeMessages();
	std::string state() const;               // SYNC_SETUP, SYNC or READ_DATA
	double metric() const;                   // 0..100
	double snr() const;                      // dB
private:
	NavtexConfig cfg_;
	std::unique_ptr<navtex> rx_;
	Feeder feed_;
	double freq_ = 1000;
	std::string recent_;                     // the last characters printed, for the header
	long long printed_ = 0;                  // characters printed so far
	struct Header { char origin, subject; int number; long long end; };
	std::vector<Header> headers_;            // headers printed lately, with where each ended
	std::vector<NavtexMessage> done_;
	void make();
	void watchHeaders(const std::string &printed);
};
