// JavaScript bindings for the Hell modem (Emscripten embind): fldigi's feld.cxx (vendored
// unchanged) at 48 kHz, resampled to and from its 8000 Hz inside (hell_core.cpp).
//
//   const m = await createHell();
//   const r = new m.Hell();
//   r.configure({ mode: 'feld', reverse: false, squelch: false, squelchLevel: 5, filterHz: 0,
//                 rxHeight: 20, rxWidth: 2, blackboard: false, agc: 2,
//                 font: 4, txWidth: 1, pulse: 1, idleDots: false });
//       mode: 'feld', 'slow', 'x5', 'x9', 'fsk245', 'fsk105', 'hell80'; filterHz 0: the mode's default
//   r.setFrequency(1500);            // fldigi's frequency for Hell: the carrier, or the middle of the FSK tones
//   const cols = r.push(float32Samples48k);    // Uint8Array: the columns painted, columnHeight() each
//                                    // (grey levels, 0 black, the bottom pixel first)
//   r.frequency(); r.metric(); r.level(); r.columnHeight();
//   r.pixelRate(); r.bandwidth(); r.defaultFilter();   // the mode's, from fldigi's modem
//   r.glyph(font, charCode);         // Int32Array: the character's columns as sent, 14 bits, bit 0 the bottom row
//   r.reset();                       // forget what was heard (after our own transmission)
//   const { pcm, starts } = r.encode(bytes, 1500);
//       pcm: Float32Array, 48 kHz, a whole over as fldigi sends it; starts: Int32Array, for each
//       byte the sample where its first column starts
//   r.txStart(1500);                 // a transmission sent a piece at a time (streaming)
//   const { pcm, starts } = r.txAdd(bytes, minSamples, finish);
//   r.txEnd();                       // drop it (after Stop)
//   r.delete();
//
// Run it in a Web Worker: push() does the DSP synchronously.
#include <emscripten/bind.h>
#include <emscripten/val.h>

#include "hell_core.h"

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
std::string strOr(const val &o, const char *k, const std::string &d)
{
	val v = o[k];
	return v.isString() ? v.as<std::string>() : d;
}

template <typename T>
val typed(const char *type, const std::vector<T> &v)
{
	val arr = val::global(type).new_(v.size());
	arr.call<void>("set", val(emscripten::typed_memory_view(v.size(), v.data())));
	return arr;
}

val pcmAndStarts(const std::vector<float> &pcm, const std::vector<long> &starts)
{
	val out = val::object();
	out.set("pcm", typed("Float32Array", pcm));
	out.set("starts", typed("Int32Array", std::vector<int32_t>(starts.begin(), starts.end())));
	return out;
}

class Hell {
public:
	void configure(val o)
	{
		HellConfig c = core_.config();
		c.mode = strOr(o, "mode", c.mode);
		c.reverse = boolOr(o, "reverse", c.reverse);
		c.squelch = boolOr(o, "squelch", c.squelch);
		c.squelchLevel = numOr(o, "squelchLevel", c.squelchLevel);
		c.filterHz = numOr(o, "filterHz", c.filterHz);
		c.rxHeight = (int)numOr(o, "rxHeight", c.rxHeight);
		c.rxWidth = (int)numOr(o, "rxWidth", c.rxWidth);
		c.blackboard = boolOr(o, "blackboard", c.blackboard);
		c.agc = (int)numOr(o, "agc", c.agc);
		c.font = (int)numOr(o, "font", c.font);
		c.txWidth = (int)numOr(o, "txWidth", c.txWidth);
		c.pulse = (int)numOr(o, "pulse", c.pulse);
		c.idleDots = boolOr(o, "idleDots", c.idleDots);
		core_.configure(c);
	}
	bool known(std::string mode) const { return core_.known(mode); }
	void setFrequency(double hz) { core_.setFrequency(hz); }
	double frequency() const { return core_.frequency(); }
	double metric() const { return core_.metric(); }
	double level() const { return core_.level(); }
	int columnHeight() const { return core_.columnHeight(); }
	double pixelRate() const { return core_.pixelRate(); }
	double bandwidth() const { return core_.bandwidth(); }
	double defaultFilter() const { return core_.defaultFilter(); }
	val glyph(int font, int ch) { return typed("Int32Array", core_.glyph(font, ch)); }
	void reset() { core_.reset(); }

	val push(val samples)
	{
		std::vector<float> buf = emscripten::convertJSArrayToNumberVector<float>(samples);
		return typed("Uint8Array", core_.push(buf.data(), buf.size()));
	}

	val encode(val text, double hz)
	{
		std::vector<uint8_t> in = emscripten::convertJSArrayToNumberVector<uint8_t>(text);
		std::vector<long> starts;
		std::vector<float> pcm = core_.encode(std::string(in.begin(), in.end()), hz, &starts);
		return pcmAndStarts(pcm, starts);
	}

	void txStart(double hz) { core_.txStart(hz); }
	void txEnd() { core_.txEnd(); }
	val txAdd(val text, double minSamples, bool finish)
	{
		std::vector<uint8_t> in = emscripten::convertJSArrayToNumberVector<uint8_t>(text);
		std::vector<long> starts;
		std::vector<float> pcm = core_.txAdd(std::string(in.begin(), in.end()), (size_t)minSamples, finish, &starts);
		return pcmAndStarts(pcm, starts);
	}

private:
	HellCore core_;
};

}

EMSCRIPTEN_BINDINGS(hell)
{
	emscripten::class_<Hell>("Hell")
		.constructor<>()
		.function("configure", &Hell::configure)
		.function("known", &Hell::known)
		.function("setFrequency", &Hell::setFrequency)
		.function("frequency", &Hell::frequency)
		.function("metric", &Hell::metric)
		.function("level", &Hell::level)
		.function("columnHeight", &Hell::columnHeight)
		.function("pixelRate", &Hell::pixelRate)
		.function("bandwidth", &Hell::bandwidth)
		.function("defaultFilter", &Hell::defaultFilter)
		.function("glyph", &Hell::glyph)
		.function("reset", &Hell::reset)
		.function("push", &Hell::push)
		.function("encode", &Hell::encode)
		.function("txStart", &Hell::txStart)
		.function("txAdd", &Hell::txAdd)
		.function("txEnd", &Hell::txEnd);
	emscripten::constant("sampleRate", 48000);
}
