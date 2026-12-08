// JavaScript bindings for the RTTY modem (Emscripten embind): fldigi's RTTY (rtty.cxx, vendored
// unchanged) at 48 kHz, resampled to and from its 8 kHz inside (rtty_core.cpp).
//
//   const m = await createRtty();
//   const r = new m.Rtty();
//   r.configure({ shift: 170, baud: 45.45, reverse: false, usos: true, afc: true, squelch: true, squelchLevel: 5 });
//   r.setFrequency(1500);            // centre between mark (+shift/2) and space (-shift/2), Hz
//   const text = r.push(float32Samples48k);   // the characters decoded from this audio ('\r' '\n' included)
//   r.frequency(); r.metric(); r.snr();       // where AFC has the receiver, signal metric 0..100, s/n dB
//   r.reset();                       // forget what was heard (after our own transmission)
//   const { pcm, echo } = r.encode("CQ CQ DE N0XYZ\n", 1500);
//       pcm: Float32Array, 48 kHz, peak 1; echo: [{ sample, ch }], each character sent and the
//       sample where its audio ends, for showing the text as it goes out
//   r.txStart(1500);                 // a transmission sent a piece at a time (streaming)
//   const { pcm, starts } = r.txAdd("CQ CQ ", minSamples, finish);
//       the text (after 2 LTRS, the first time), then fldigi's idle (LTRS) up to minSamples at
//       48 kHz if the text came to less, then with finish CR LF and the end. The pieces follow
//       each other seamlessly; starts: each character's first sample within this piece.
//   r.delete();
//
// Run it in a Web Worker: push() does the DSP synchronously.
#include <emscripten/bind.h>
#include <emscripten/val.h>

#include "rtty_core.h"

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

class Rtty {
public:
	void configure(val o)
	{
		RttyConfig c = core_.config();
		c.shift = numOr(o, "shift", c.shift);
		c.baud = numOr(o, "baud", c.baud);
		c.reverse = boolOr(o, "reverse", c.reverse);
		c.usos = boolOr(o, "usos", c.usos);
		c.afc = boolOr(o, "afc", c.afc);
		c.squelch = boolOr(o, "squelch", c.squelch);
		c.squelchLevel = numOr(o, "squelchLevel", c.squelchLevel);
		core_.configure(c);
	}
	void setFrequency(double hz) { core_.setFrequency(hz); }
	double frequency() const { return core_.frequency(); }
	double metric() const { return core_.metric(); }
	double snr() const { return core_.snr(); }
	void reset() { core_.reset(); }

	std::string push(val samples)
	{
		std::vector<float> buf = emscripten::convertJSArrayToNumberVector<float>(samples);
		return core_.push(buf.data(), buf.size());
	}

	val encode(std::string text, double hz)
	{
		std::vector<RttyEcho> echo;
		std::vector<float> pcm = core_.encode(text, hz, &echo);
		val out = val::object();
		val arr = val::global("Float32Array").new_(pcm.size());
		arr.call<void>("set", val(emscripten::typed_memory_view(pcm.size(), pcm.data())));
		out.set("pcm", arr);
		val list = val::array();
		for (size_t i = 0; i < echo.size(); i++) {
			val e = val::object();
			e.set("sample", (double)echo[i].sample);
			e.set("ch", std::string(1, echo[i].ch));
			list.call<void>("push", e);
		}
		out.set("echo", list);
		return out;
	}

	void txStart(double hz) { core_.txStart(hz); }
	val txAdd(std::string text, double minSamples, bool finish)
	{
		std::vector<int> starts;
		std::vector<float> pcm = core_.txAdd(text, (size_t)minSamples, finish, &starts);
		val out = val::object();
		val arr = val::global("Float32Array").new_(pcm.size());
		arr.call<void>("set", val(emscripten::typed_memory_view(pcm.size(), pcm.data())));
		out.set("pcm", arr);
		out.set("starts", val::global("Int32Array").new_(emscripten::typed_memory_view(starts.size(), starts.data())).call<val>("slice"));
		return out;
	}

private:
	RttyCore core_;
};

}

EMSCRIPTEN_BINDINGS(rtty)
{
	emscripten::class_<Rtty>("Rtty")
		.constructor<>()
		.function("configure", &Rtty::configure)
		.function("setFrequency", &Rtty::setFrequency)
		.function("frequency", &Rtty::frequency)
		.function("metric", &Rtty::metric)
		.function("snr", &Rtty::snr)
		.function("reset", &Rtty::reset)
		.function("push", &Rtty::push)
		.function("encode", &Rtty::encode)
		.function("txStart", &Rtty::txStart)
		.function("txAdd", &Rtty::txAdd);
	emscripten::constant("sampleRate", 48000);
}
