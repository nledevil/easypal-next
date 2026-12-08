// easypal-next: fldigi's PSK modem driven at the page's 48 kHz. The modem runs at 8 kHz, as in
// fldigi; this engine resamples (a windowed-sinc FIR, by 6 each way) in front of the receiver and
// after the transmitter. Plain C++, no Emscripten: psk_wasm.cpp binds it for the page.
#pragma once
#include <string>
#include <vector>

// What a fldigi GUI call left for us (psk_shim.cpp writes it, the engine reads it).
struct PskIo {
	std::string rx_text;            // put_rx_char: decoded characters
	std::string status1, status2;   // put_Status1/2: "S/N 23 dB", "IMD -28 dB" (PSK31) or "Phase: 90%"
	int dcd_symbols = 0;            // set_phase: symbols received with the squelch open
	double phase = 0;               // the last of those symbols' phase change, radians
	// transmit
	std::string tx_text;            // what get_tx_char hands out, one character a call
	size_t tx_pos = 0;
	bool tx_idle = false;           // when tx_text runs out: fldigi's idle (true) or the end (false)
	std::vector<double> tx_audio;   // ModulateXmtr's samples, 8 kHz
	std::vector<int> char_starts;   // tx_audio's length when each character was taken
};

class psk;

// 48 kHz <-> 8 kHz by 6, with the same low-pass FIR (cut-off 3.5 kHz) both ways.
class Resampler {
public:
	Resampler();
	void reset();
	std::vector<double> down(const float *in, int n);        // 48 kHz in, 8 kHz out
	std::vector<float> up(const std::vector<double> &in);    // 8 kHz in, 48 kHz out
	// 8 kHz in, 48 kHz out, a piece at a time: the pieces join seamlessly. Causal, so the output
	// lags by UP_DELAY samples; upFlush() lets the last of it out.
	std::vector<float> upStream(const std::vector<double> &in);
	std::vector<float> upFlush();
	static const int UP_DELAY = 120;
private:
	std::vector<double> taps, hist, uphist;
	int phase = 0;
};

// Submodes: 31, 63 or 125 (PSK31, PSK63, PSK125: BPSK at 31.25, 62.5, 125 baud).
int psk_mode_for(int baud);

class PskReceiver {
public:
	explicit PskReceiver(int submode);
	~PskReceiver();
	// Tune to hz; search: look for the strongest signal within 25 Hz (fldigi's waterfall click).
	void setFrequency(double hz, bool search);
	void setAfc(bool on);
	void setSquelch(bool on, double level);
	void reset();
	// 48 kHz audio in; returns the characters decoded from it.
	std::string push(const float *samples, int n);
	double frequency() const;
	double metric() const;          // fldigi's signal quality 0-100, compared with the squelch
	bool dcd() const { return last_dcd; }
	double phase() const { return io.phase; }
	std::string status1() const { return io.status1; }
	std::string status2() const { return io.status2; }
	int submode() const { return sub; }
private:
	int sub;
	psk *m;
	PskIo io;
	Resampler rs;
	std::vector<double> pending;
	bool last_dcd = false;
};

struct PskTx {
	std::vector<float> audio;       // 48 kHz, peak about 1
	std::vector<int> char_starts;   // the 48 kHz sample where each character of the text starts
};
// The text sent as fldigi sends it: preamble (phase reversals), varicode, postamble (carrier).
PskTx psk_encode(const std::string &text, int submode, double hz);

// A transmission sent a piece at a time, as the text is typed: one modem from the preamble to
// the postamble, so its phase and symbol timing run on unbroken from piece to piece.
class PskTxStream {
public:
	PskTxStream(int submode, double hz);
	~PskTxStream();
	// The text (preamble first, the first time); then, if that came to fewer than min_samples
	// (48 kHz), fldigi's idle (phase reversals, a symbol at a time) up to at least that many;
	// finish: then the postamble. char_starts: where each byte of the text starts in this piece.
	PskTx add(const std::string &text, int min_samples, bool finish);
	bool finished() const { return done; }
private:
	int sub;
	double hz;
	psk *m;
	PskIo io;
	Resampler rs;
	bool done = false;
};
