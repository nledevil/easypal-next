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
#include "apt_guard.h"
#include "navtex_afc.h"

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
	bool guard = true;          // our own APT tone and phasing checks beside fldigi's (apt_guard.h):
	                            // a picture fldigi runs past the APT stop tone is ended there, and
	                            // after a picture a new one starts only on an APT start tone or
	                            // phasing lines, or once fldigi's correlation has let go of the last
	                            // one. Off: fldigi's own behaviour.
};

// What the guard did and hears (for the page and the tests).
struct WefaxGuardInfo {
	int stopsAdded = 0;         // pictures we ended at an APT stop tone fldigi missed
	int startsAdded = 0;        // APT start tones fldigi missed that we started it on
	int blocked = 0;            // pictures fldigi started on noise after a picture, turned back
	bool waiting = false;       // after a picture: a new one needs an APT start or phasing lines
	double startLevel = 0;      // the APT start tone's share of the signal (0..1), last quarter second
	double stopLevel = 0;       // the APT stop tone's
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
	const WefaxGuardInfo &guard() const { return info_; }
private:
	WefaxConfig cfg_;
	bool manual_ = false;
	std::unique_ptr<wefax> rx_;
	Feeder feed_;
	void applySettings();
	// The guard (apt_guard.h)
	FaxTones tones_;
	WefaxGuardInfo info_;
	std::string prevState_;
	long long samples_ = 0;                  // at 11025 Hz since the receiver was made
	long long evidenceAt_ = -1;              // when an APT start tone or phasing lines were last heard
	long long lowSince_ = -1;                // since when fldigi's correlation has been under its threshold
	void watch(const double *buf, int len);  // around each block fldigi decodes
	void saveOurs(const char *extra, const std::string &why, int trimRows);
};

// ---------------------------------------------------------------- NAVTEX
struct NavtexConfig {
	bool sitorB = false;        // plain SITOR-B: no ZCZC/NNNN messages, just the text
	bool afc = true;
	bool reverse = false;       // mark and space swapped (an LSB receiver)
	bool ita2 = false;          // figures as ITA2 (fldigi's option; US TTY's by default)
	bool guard = true;          // our AFC check beside fldigi's (navtex_afc.h): with AFC on, the
	                            // receiver is tuned to the middle of the signal's two tones, found
	                            // within 150 Hz, through fldigi's own set_freq, and fldigi's AFC
	                            // (which settles 10-20 Hz high and wanders on noise) is held. Off:
	                            // fldigi's own AFC.
};

// What the AFC check hears and did (for the page and the tests).
struct NavtexGuardInfo {
	bool locked = false;        // a NAVTEX signal's two tones heard, steadily, where it tunes
	double signalHz = 0;        // the middle of the two tones, when heard (0 if not)
	double strength = 0;        // the weaker tone's power above the noise floor (FskPair::STRONG counts)
	int moves = 0;              // times it retuned the receiver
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
	const NavtexGuardInfo &guard() const { return info_; }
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
	// The AFC check (navtex_afc.h)
	FskPair pair_;
	NavtexGuardInfo info_;
	int seen_ = 0, missed_ = 0;              // estimates in a row with the pair (near the last), without
	double lastHz_ = 0;
	void applyAfc();
	void watch();                            // after each block fldigi decodes
};
