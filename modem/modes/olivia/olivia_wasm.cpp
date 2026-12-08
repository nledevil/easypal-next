// JavaScript bindings for the Olivia and Contestia modems (Emscripten embind): fldigi's olivia.cxx
// and contestia.cxx (vendored unchanged) at 48 kHz, resampled to and from their 8 kHz inside
// (olivia_core.cpp).
//
//   const m = await createOlivia();
//   const r = new m.Olivia();
//   r.configure({ contestia: false, tones: 8, bandwidth: 500, reverse: false, squelch: true, squelchLevel: 5 });
//   r.setFrequency(1500);            // fldigi's frequency for the mode: about the middle of the tones, Hz
//   const bytes = r.push(float32Samples48k);   // Uint8Array: the characters decoded from this audio
//   const rest = r.flush();          // Uint8Array: what the decoder still holds (before transmitting)
//   r.frequency(); r.metric(); r.snr(); r.offset();
//                                    // receiver frequency, signal metric 0..100, fldigi's s/n (dB)
//                                    // and f/o (Hz, the signal against the receiver)
//   r.reset();                       // forget what was heard (after our own transmission)
//   const { pcm, echo } = r.encode(new TextEncoder().encode("CQ CQ DE N0XYZ\n"), 1500);
//       pcm: Float32Array, 48 kHz, peak 1, with fldigi's start and stop tones; echo: [{ sample, ch }],
//       each byte sent (a number) and how far into the audio it was taken in by the encoder
//   r.txStart(1500);                 // a transmission sent a piece at a time (streaming)
//   const { pcm, starts } = r.txAdd(bytes, minSamples, finish);
//       pcm: Float32Array, 48 kHz, this piece; starts: Int32Array, for each byte the sample (from the
//       start of this piece, maybe past its end) where the FEC block carrying it starts going out
//   r.txEnd();                       // drop it (after Stop)
//   r.delete();
//
// Bytes, not strings: Olivia carries 8 bits (fldigi sends UTF-8 that way), and a character can be
// split across two pushes. Run it in a Web Worker: push() does the DSP synchronously.
#include <emscripten/bind.h>
#include <emscripten/val.h>

#include "olivia_core.h"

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

class Olivia {
public:
	void configure(val o)
	{
		OliviaConfig c = core_.config();
		c.contestia = boolOr(o, "contestia", c.contestia);
		c.tones = (int)numOr(o, "tones", c.tones);
		c.bandwidth = (int)numOr(o, "bandwidth", c.bandwidth);
		c.reverse = boolOr(o, "reverse", c.reverse);
		c.squelch = boolOr(o, "squelch", c.squelch);
		c.squelchLevel = numOr(o, "squelchLevel", c.squelchLevel);
		core_.configure(c);
	}
	void setFrequency(double hz) { core_.setFrequency(hz); }
	double frequency() const { return core_.frequency(); }
	double metric() const { return core_.metric(); }
	double snr() const { return core_.snr(); }
	double offset() const { return core_.offset(); }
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
		std::vector<OliviaEcho> echo;
		std::vector<float> pcm = core_.encode(std::string(in.begin(), in.end()), hz, &echo);
		val out = val::object();
		val arr = val::global("Float32Array").new_(pcm.size());
		arr.call<void>("set", val(emscripten::typed_memory_view(pcm.size(), pcm.data())));
		out.set("pcm", arr);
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
		val arr = val::global("Float32Array").new_(pcm.size());
		arr.call<void>("set", val(emscripten::typed_memory_view(pcm.size(), pcm.data())));
		out.set("pcm", arr);
		std::vector<int32_t> st(starts.begin(), starts.end());
		val sarr = val::global("Int32Array").new_(st.size());
		sarr.call<void>("set", val(emscripten::typed_memory_view(st.size(), st.data())));
		out.set("starts", sarr);
		return out;
	}

private:
	OliviaCore core_;
};

}

EMSCRIPTEN_BINDINGS(olivia)
{
	emscripten::class_<Olivia>("Olivia")
		.constructor<>()
		.function("configure", &Olivia::configure)
		.function("setFrequency", &Olivia::setFrequency)
		.function("frequency", &Olivia::frequency)
		.function("metric", &Olivia::metric)
		.function("snr", &Olivia::snr)
		.function("offset", &Olivia::offset)
		.function("reset", &Olivia::reset)
		.function("push", &Olivia::push)
		.function("flush", &Olivia::flush)
		.function("encode", &Olivia::encode)
		.function("txStart", &Olivia::txStart)
		.function("txAdd", &Olivia::txAdd)
		.function("txEnd", &Olivia::txEnd);
	emscripten::constant("sampleRate", 48000);
}
