// JavaScript bindings for the MT63 modem (Emscripten embind): fldigi's mt63.cxx (vendored
// unchanged) at 48 kHz, resampled to and from its 8 kHz inside (mt63_core.cpp).
//
//   const m = await createMt63();
//   const r = new m.MT63();
//   r.configure({ bandwidth: 1000, longInterleave: true, eightBit: true, longIntegration: false,
//                 squelch: true, squelchLevel: 5, startTones: true, upperTone: true,
//                 toneSeconds: 4 });      // fldigi's start tones: lower, upper, seconds (1-10)
//   r.setFrequency(1500);            // fldigi's frequency for MT63: the middle of the band, Hz
//   const bytes = r.push(float32Samples48k);   // Uint8Array: the characters decoded from this audio
//   const rest = r.flush();          // Uint8Array: what the decoder still holds (before transmitting)
//   r.frequency(); r.metric(); r.snr(); r.offset();
//                                    // receiver frequency, the decoder's S/N as a ratio 0..99.9 (what
//                                    // the squelch compares), fldigi's s/n (dB) and f/o (Hz, the
//                                    // signal against the receiver)
//   r.symbolSamples();               // samples a symbol (a character) at 48 kHz
//   r.reset();                       // forget what was heard (after our own transmission)
//   const { pcm, echo } = r.encode(new TextEncoder().encode("CQ CQ DE N0XYZ\n"), 1500);
//       pcm: Float32Array, 48 kHz, peak 1, with fldigi's start tones and ending; echo: [{ sample, ch }],
//       each byte sent (a number) and the sample where its first symbol starts
//   r.txStart(1500);                 // a transmission sent a piece at a time (streaming)
//   const { pcm, starts } = r.txAdd(bytes, minSamples, finish);
//       pcm: Float32Array, 48 kHz, this piece; starts: Int32Array, for each byte the sample (from the
//       start of this piece) where its first symbol starts
//   r.txEnd();                       // drop it (after Stop)
//   r.delete();
//
// Bytes, not strings: with 8-bit characters on, MT63 carries bytes 128-255 (fldigi sends UTF-8
// that way), and a character can be split across two pushes. Run it in a Web Worker: push() does
// the DSP synchronously.
#include <emscripten/bind.h>
#include <emscripten/val.h>

#include "mt63_core.h"

using emscripten::val;

namespace {

double numOr(const val &o, const char *k, double d)
{
	val v = o[k];
	return v.isNumber() ? v.as<double>() : d;
}
bool boolOr(const val &o, const char *k, bool d)
{
	val v = o[k];
	return v.isUndefined() || v.isNull() ? d : v.as<bool>();
}

val bytes(const std::string &s)
{
	val arr = val::global("Uint8Array").new_(s.size());
	arr.call<void>("set", val(emscripten::typed_memory_view(s.size(), (const uint8_t *)s.data())));
	return arr;
}

val floats(const std::vector<float> &pcm)
{
	val arr = val::global("Float32Array").new_(pcm.size());
	arr.call<void>("set", val(emscripten::typed_memory_view(pcm.size(), pcm.data())));
	return arr;
}

class MT63 {
public:
	void configure(val o)
	{
		MT63Config c = core_.config();
		c.bandwidth = (int)numOr(o, "bandwidth", c.bandwidth);
		c.longInterleave = boolOr(o, "longInterleave", c.longInterleave);
		c.eightBit = boolOr(o, "eightBit", c.eightBit);
		c.longIntegration = boolOr(o, "longIntegration", c.longIntegration);
		c.squelch = boolOr(o, "squelch", c.squelch);
		c.squelchLevel = numOr(o, "squelchLevel", c.squelchLevel);
		c.startTones = boolOr(o, "startTones", c.startTones);
		c.upperTone = boolOr(o, "upperTone", c.upperTone);
		c.toneSeconds = (int)numOr(o, "toneSeconds", c.toneSeconds);
		core_.configure(c);
	}
	void setFrequency(double hz) { core_.setFrequency(hz); }
	double frequency() const { return core_.frequency(); }
	double metric() const { return core_.metric(); }
	double snr() const { return core_.snr(); }
	double offset() const { return core_.offset(); }
	double symbolSamples() const { return (double)core_.symbolSamples(); }
	void reset() { core_.reset(); }

	val push(val samples)
	{
		std::vector<float> buf = emscripten::convertJSArrayToNumberVector<float>(samples);
		return bytes(core_.push(buf.data(), buf.size()));
	}
	val flush() { return bytes(core_.flush()); }

	val encode(val text, double hz)
	{
		std::vector<uint8_t> in = emscripten::convertJSArrayToNumberVector<uint8_t>(text);
		std::vector<MT63Echo> echo;
		std::vector<float> pcm = core_.encode(std::string(in.begin(), in.end()), hz, &echo);
		val out = val::object();
		out.set("pcm", floats(pcm));
		val list = val::array();
		for (size_t i = 0; i < echo.size(); i++) {
			val e = val::object();
			e.set("sample", (double)echo[i].sample);
			e.set("ch", (int)echo[i].ch);
			list.call<void>("push", e);
		}
		out.set("echo", list);
		return out;
	}

	void txStart(double hz) { core_.txStart(hz); }
	void txEnd() { core_.txEnd(); }
	val txAdd(val text, double minSamples, bool finish)
	{
		std::vector<uint8_t> in = emscripten::convertJSArrayToNumberVector<uint8_t>(text);
		std::vector<long> starts;
		std::vector<float> pcm = core_.txAdd(std::string(in.begin(), in.end()), (size_t)minSamples, finish, &starts);
		val out = val::object();
		out.set("pcm", floats(pcm));
		std::vector<int32_t> st(starts.begin(), starts.end());
		val sarr = val::global("Int32Array").new_(st.size());
		sarr.call<void>("set", val(emscripten::typed_memory_view(st.size(), st.data())));
		out.set("starts", sarr);
		return out;
	}

private:
	MT63Core core_;
};

}

EMSCRIPTEN_BINDINGS(mt63)
{
	emscripten::class_<MT63>("MT63")
		.constructor<>()
		.function("configure", &MT63::configure)
		.function("setFrequency", &MT63::setFrequency)
		.function("frequency", &MT63::frequency)
		.function("metric", &MT63::metric)
		.function("snr", &MT63::snr)
		.function("offset", &MT63::offset)
		.function("symbolSamples", &MT63::symbolSamples)
		.function("reset", &MT63::reset)
		.function("push", &MT63::push)
		.function("flush", &MT63::flush)
		.function("encode", &MT63::encode)
		.function("txStart", &MT63::txStart)
		.function("txAdd", &MT63::txAdd)
		.function("txEnd", &MT63::txEnd);
	emscripten::constant("sampleRate", 48000);
}
