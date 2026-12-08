// JavaScript bindings for fldigi's CW modem (Emscripten embind). fldigi's cw.cxx and morse.cxx
// are compiled unchanged (../../../third_party/fldigi); the stand-ins for the rest of fldigi are in
// shim/. fldigi's modems run at 8 kHz and the page at 48 kHz, so this file resamples both ways
// (by 6, with a windowed-sinc low-pass): the worker hands it 48 kHz audio and gets 48 kHz audio.
//
//   const m = await createCw();
//   const rx = new m.Receiver();
//   rx.configure({ freq: 700, bandwidth: 150, matched: false, wpm: 20, track: true,
//                  squelch: 0..100, squelchOn: false });
//   const text = rx.push(float32Samples48k);   // the characters decoded meanwhile ('' if none)
//   rx.state();   // { wpm (heard), metric (fldigi's S/N metric 0-100, the squelch compares it),
//                 //   level (signal over its peak, 0-1), freq, bandwidth }
//   rx.reset();   // forget the speed heard and any half-decoded character
//   const pcm = m.encode("CQ CQ DE K1ABC K", { wpm: 20, farnsworth: 0, hz: 700 });   // Float32Array, 48 kHz
//   m.txLookup(">")   // ".-.-." : the code fldigi's keyer sends for a character ('' if none)
//
// fldigi keeps much of the CW modem's state in globals (the settings, the frequency, the key shape,
// some decoder statics), so use one Receiver at a time. encode() uses its own modem object and
// leaves the receiver's settings as they were.

#include <emscripten/bind.h>
#include <emscripten/val.h>

#include <cmath>
#include <memory>
#include <string>
#include <vector>

#include "cw.h"
#include "cw_shim_state.h"

using emscripten::val;

namespace {

constexpr int RATIO = 6;            // 48000 / 8000
constexpr int TAPS = 192;           // a multiple of RATIO
constexpr double CUTOFF = 3600.0;   // Hz: CW sits in 200-3000 Hz; 8 kHz's Nyquist is 4 kHz

// Windowed-sinc low-pass at 48 kHz (Blackman window), unity gain at DC.
const std::vector<double> &lowpass()
{
	static std::vector<double> h;
	if (!h.empty()) return h;
	h.resize(TAPS);
	double sum = 0, fc = CUTOFF / 48000.0;
	for (int i = 0; i < TAPS; i++) {
		double x = i - (TAPS - 1) / 2.0;
		double s = std::fabs(x) < 1e-9 ? 2 * fc : std::sin(2 * M_PI * fc * x) / (M_PI * x);
		double w = 0.42 - 0.5 * std::cos(2 * M_PI * i / (TAPS - 1)) + 0.08 * std::cos(4 * M_PI * i / (TAPS - 1));
		h[i] = s * w;
		sum += h[i];
	}
	for (double &v : h) v /= sum;
	return h;
}

// 48 kHz -> 8 kHz: low-pass, keep every 6th sample.
class Decimator {
	std::vector<double> hist = std::vector<double>(TAPS, 0.0);
	int pos = 0, phase = 0;
public:
	void run(const float *in, size_t n, std::vector<double> &out)
	{
		const auto &h = lowpass();
		for (size_t i = 0; i < n; i++) {
			hist[pos] = in[i];
			pos = (pos + 1) % TAPS;
			if (++phase < RATIO) continue;
			phase = 0;
			double acc = 0;
			for (int k = 0, j = pos; k < TAPS; k++, j = (j + 1) % TAPS) acc += h[k] * hist[j];
			out.push_back(acc);
		}
	}
};

// 8 kHz -> 48 kHz: zero-stuff, low-pass with gain 6.
std::vector<float> interpolate(const std::vector<double> &in)
{
	const auto &h = lowpass();
	const int half = TAPS / 2;
	size_t n = in.size() * RATIO;
	std::vector<float> out(n);
	for (size_t t = 0; t < n; t++) {
		// y[t] = 6 * sum_k h[k] x6[t + half - k], where x6 is the input zero-stuffed by 6
		double acc = 0;
		long base = (long)t + half;
		int k0 = (int)(base % RATIO);
		for (int k = k0; k < TAPS; k += RATIO) {
			long m = (base - k) / RATIO;
			if (m >= 0 && m < (long)in.size()) acc += h[k] * in[m];
		}
		out[t] = (float)(acc * RATIO);
	}
	return out;
}

val toFloat32(const std::vector<float> &v)
{
	val arr = val::global("Float32Array").new_(v.size());
	arr.call<void>("set", val(emscripten::typed_memory_view(v.size(), v.data())));
	return arr;
}

double numOr(const val &o, const char *k, double d)
{
	val v = o[k];
	return v.isNumber() ? v.as<double>() : d;
}
bool boolOr(const val &o, const char *k, bool d)
{
	val v = o[k];
	return v.isTrue() ? true : v.isFalse() ? false : d;
}

// The decoder's numbers are protected in fldigi's class; this reads them out.
class CwModem : public cw {
public:
	int    receiveWpm() const { return cw_receive_speed; }
	double level() const { return siglevel; }
	void   sync() { sync_parameters(); }
	// fldigi's reset event, and its speed tracking started again from the set speed (as fldigi
	// does when that speed changes).
	void   resetDecoder()
	{
		std::string sc;
		trackingfilter->reset();
		two_dots = 2 * KWPM / progdefaults.CWspeed;
		put_cwRcvWPM(progdefaults.CWspeed);
		handle_event(CW_RESET_EVENT, sc);
	}
};

class Receiver {
	std::unique_ptr<CwModem> m;
	Decimator dec;
	std::vector<double> buf;
public:
	Receiver()
	{
		cwshim::rxText.clear();
		m.reset(new CwModem());
		active_modem = m.get();
		m->init();
	}
	~Receiver()
	{
		if (active_modem == m.get()) active_modem = nullptr;
	}

	// The settings fldigi's CW tab and status bar hold. A new frequency, bandwidth or speed makes
	// fldigi rebuild its filter at the next push (cw::reset_rx_filter); a new speed also restarts
	// its speed tracking from that speed, as in fldigi.
	void configure(val o)
	{
		wf->carrier = numOr(o, "freq", wf->carrier);
		progdefaults.CWbandwidth = (int)numOr(o, "bandwidth", progdefaults.CWbandwidth);
		progdefaults.CWmfilt = boolOr(o, "matched", progdefaults.CWmfilt);
		progdefaults.CWspeed = numOr(o, "wpm", progdefaults.CWspeed);
		progdefaults.CWtrack = boolOr(o, "track", progdefaults.CWtrack);
		progStatus.sldrSquelchValue = numOr(o, "squelch", progStatus.sldrSquelchValue);
		progStatus.sqlonoff = boolOr(o, "squelchOn", progStatus.sqlonoff);
		m->sync();
	}

	std::string push(val samples)
	{
		auto in = emscripten::convertJSArrayToNumberVector<float>(samples);
		buf.clear();
		dec.run(in.data(), in.size(), buf);
		// fldigi feeds its modems in blocks of up to 4096 samples (CWMaxSymLen).
		for (size_t i = 0; i < buf.size(); i += 2048)
			m->rx_process(buf.data() + i, (int)std::min<size_t>(2048, buf.size() - i));
		std::string out;
		out.swap(cwshim::rxText);
		return out;
	}

	val state() const
	{
		val s = val::object();
		s.set("wpm", m->receiveWpm());
		s.set("metric", m->shown_metric);
		s.set("level", m->level());
		s.set("freq", modem::frequency);
		s.set("bandwidth", m->get_bandwidth());
		return s;
	}

	void reset() { m->resetDecoder(); }
};

// Sends text with fldigi's keyer (cw::send_ch: raised-cosine edges of CWrisetime, 4 ms, Farnsworth
// spacing when asked) at 8 kHz, then resamples to 48 kHz.
val encode(std::string text, val o)
{
	// Its settings are fldigi's globals, shared with the receiver: set them for this, then put back.
	configuration saved = progdefaults;
	double savedTx = modem::tx_frequency;
	modem *savedActive = active_modem;
	double wpm = numOr(o, "wpm", 20), fw = numOr(o, "farnsworth", 0);
	progdefaults.CWspeed = wpm;
	progdefaults.CWusefarnsworth = fw > 0 && fw < wpm;
	if (progdefaults.CWusefarnsworth) progdefaults.CWfarnsworth = fw;
	modem::tx_frequency = numOr(o, "hz", 700);

	std::vector<double> pcm8;
	{
		std::unique_ptr<cw> tx(new cw());   // over 1 MB: not on the stack
		tx->txout = &pcm8;
		active_modem = tx.get();
		tx->tx_init();
		cwshim::txQueue.clear();
		for (unsigned char c : text) cwshim::txQueue.push_back(c);
		cwshim::txQueue.push_back(GET_TX_CHAR_ETX);
		while (tx->tx_process() >= 0) {}
	}
	progdefaults = saved;
	modem::tx_frequency = savedTx;
	active_modem = savedActive;
	return toFloat32(interpolate(pcm8));
}

std::string txLookup(std::string ch)
{
	cMorse morse;
	std::string code;
	for (unsigned char c : ch) code = morse.tx_lookup(c);
	return code;
}

}  // namespace

EMSCRIPTEN_BINDINGS(cw_modem)
{
	emscripten::class_<Receiver>("Receiver")
		.constructor<>()
		.function("configure", &Receiver::configure)
		.function("push", &Receiver::push)
		.function("state", &Receiver::state)
		.function("reset", &Receiver::reset);
	emscripten::function("encode", &encode);
	emscripten::function("txLookup", &txLookup);
}
