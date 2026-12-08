// JavaScript bindings for the MFSK modem (Emscripten embind): fldigi's mfsk.cxx (vendored
// unchanged) at 48 kHz, resampled to and from its 8 kHz (11025 Hz for MFSK11 and MFSK22) inside
// (mfsk_core.cpp).
//
//   const m = await createMfsk();
//   const r = new m.Mfsk();
//   r.configure({ submode: 'MFSK16', reverse: false, afc: true, squelch: true, squelchLevel: 5 });
//   r.info();                        // { samplerate, tones, spacing, symlen, symbits, depth }
//   r.setFrequency(1500, false);     // fldigi's frequency for the mode: the middle of the tones, Hz;
//                                    // with true (a waterfall click), first look for a signal near
//                                    // it in the last seconds heard and tune to its middle; returns
//                                    // the receiver's frequency
//   r.search(1500);                  // that search alone: { found, hz, level } (level: the tones'
//                                    // power against the noise's; found over 2)
//   const bytes = r.push(float32Samples48k);   // Uint8Array: the characters decoded from this audio
//   r.frequency(); r.metric(); r.snr();
//                                    // receiver frequency (AFC moves it), signal metric 0..100,
//                                    // and fldigi's s/n (dB)
//   r.reset();                       // forget what was heard (after our own transmission)
//   const { pcm, echo } = r.encode(new TextEncoder().encode("CQ CQ DE N0XYZ\n"), 1500);
//       pcm: Float32Array, 48 kHz, peak about 1, fldigi's preamble to its flush; echo: Int32Array,
//       for each byte the sample where it starts going out
//   r.txStart(1500);                 // a transmission sent a piece at a time (streaming)
//   const { pcm, starts } = r.txAdd(bytes, minSamples, finish);
//       pcm: Float32Array, 48 kHz, this piece; starts: Int32Array, for each byte the sample (from
//       the start of this piece) where it starts going out
//   r.txEnd();                       // drop it (after Stop)
//   r.picture();                     // the picture being (or last) received:
//                                    // { serial, active, done, cut, color, w, h, rows }
//   r.pictureRows(from);             // Uint8Array: RGB bytes of rows from..rows-1
//   r.canPicture();                  // the submode sends pictures (fldigi: MFSK16, 32, 64, 128)
//   r.pictureStart(rgbUint8Array, w, h, color, spp, 1500);
//                                    // a picture over (spp 8, 4 or 2: X1, X2, X4); returns its
//                                    // length at 48 kHz, 0 if the submode has no pictures
//   r.picturePull(maxSamples);       // Float32Array: its next piece at 48 kHz; empty at the end
//   r.pictureEnd();                  // drop it
//   r.delete();
//
// Bytes, not strings: MFSK's varicode carries 8 bits (fldigi sends UTF-8 that way), and a
// character can be split across two pushes. Run it in a Web Worker: push() does the DSP
// synchronously.
#include <emscripten/bind.h>
#include <emscripten/val.h>

#include "mfsk_core.h"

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

val bytes(const std::string &s)
{
	val arr = val::global("Uint8Array").new_(s.size());
	arr.call<void>("set", val(emscripten::typed_memory_view(s.size(), (const uint8_t *)s.data())));
	return arr;
}

val audio(const std::vector<float> &pcm, const std::vector<long> &starts, const char *name)
{
	val out = val::object();
	val arr = val::global("Float32Array").new_(pcm.size());
	arr.call<void>("set", val(emscripten::typed_memory_view(pcm.size(), pcm.data())));
	out.set("pcm", arr);
	std::vector<int32_t> st(starts.begin(), starts.end());
	val sarr = val::global("Int32Array").new_(st.size());
	sarr.call<void>("set", val(emscripten::typed_memory_view(st.size(), st.data())));
	out.set(name, sarr);
	return out;
}

class Mfsk {
public:
	void configure(val o)
	{
		MfskConfig c = core_.config();
		c.submode = strOr(o, "submode", c.submode);
		c.reverse = boolOr(o, "reverse", c.reverse);
		c.afc = boolOr(o, "afc", c.afc);
		c.squelch = boolOr(o, "squelch", c.squelch);
		c.squelchLevel = numOr(o, "squelchLevel", c.squelchLevel);
		core_.configure(c);
	}
	val info() const
	{
		MfskInfo i = core_.info();
		val o = val::object();
		o.set("samplerate", i.samplerate);
		o.set("tones", i.tones);
		o.set("spacing", i.spacing);
		o.set("symlen", i.symlen);
		o.set("symbits", i.symbits);
		o.set("depth", i.depth);
		return o;
	}
	double setFrequency(double hz, bool search) { return core_.setFrequency(hz, search); }
	val search(double hz) const
	{
		MfskCore::Search s = core_.searchNear(hz);
		val o = val::object();
		o.set("found", s.found);
		o.set("hz", s.hz);
		o.set("level", s.level);
		return o;
	}
	double frequency() const { return core_.frequency(); }
	double metric() const { return core_.metric(); }
	double snr() const { return core_.snr(); }
	void reset() { core_.reset(); }

	val push(val samples)
	{
		std::vector<float> buf = emscripten::convertJSArrayToNumberVector<float>(samples);
		return bytes(core_.push(buf.data(), buf.size()));
	}

	val encode(val text, double hz)
	{
		std::vector<uint8_t> in = emscripten::convertJSArrayToNumberVector<uint8_t>(text);
		std::vector<long> echo;
		std::vector<float> pcm = core_.encode(std::string(in.begin(), in.end()), hz, &echo);
		return audio(pcm, echo, "echo");
	}

	void txStart(double hz) { core_.txStart(hz); }
	void txEnd() { core_.txEnd(); }
	val txAdd(val text, double minSamples, bool finish)
	{
		std::vector<uint8_t> in = emscripten::convertJSArrayToNumberVector<uint8_t>(text);
		std::vector<long> starts;
		std::vector<float> pcm = core_.txAdd(std::string(in.begin(), in.end()), (size_t)minSamples, finish, &starts);
		return audio(pcm, starts, "starts");
	}

	val picture() const
	{
		MfskCore::Picture p = core_.picture();
		val o = val::object();
		o.set("serial", p.serial);
		o.set("active", p.active);
		o.set("done", p.done);
		o.set("cut", p.cut);
		o.set("color", p.color);
		o.set("w", p.w);
		o.set("h", p.h);
		o.set("rows", p.rows);
		return o;
	}
	val pictureRows(int from) const { return bytes(core_.pictureRows(from)); }
	bool canPicture() const { return core_.canPicture(); }
	double pictureStart(val rgb, int w, int h, bool color, int spp, double hz)
	{
		std::vector<uint8_t> in = emscripten::convertJSArrayToNumberVector<uint8_t>(rgb);
		if (in.size() < (size_t)w * h * 3) return 0;
		return (double)core_.pictureStart(in.data(), w, h, color, spp, hz);
	}
	val picturePull(double max)
	{
		std::vector<float> pcm = core_.picturePull((size_t)max);
		val arr = val::global("Float32Array").new_(pcm.size());
		arr.call<void>("set", val(emscripten::typed_memory_view(pcm.size(), pcm.data())));
		return arr;
	}
	void pictureEnd() { core_.pictureEnd(); }

private:
	MfskCore core_;
};

}

EMSCRIPTEN_BINDINGS(mfsk)
{
	emscripten::class_<Mfsk>("Mfsk")
		.constructor<>()
		.function("configure", &Mfsk::configure)
		.function("info", &Mfsk::info)
		.function("setFrequency", &Mfsk::setFrequency)
		.function("search", &Mfsk::search)
		.function("frequency", &Mfsk::frequency)
		.function("metric", &Mfsk::metric)
		.function("snr", &Mfsk::snr)
		.function("reset", &Mfsk::reset)
		.function("push", &Mfsk::push)
		.function("encode", &Mfsk::encode)
		.function("txStart", &Mfsk::txStart)
		.function("txAdd", &Mfsk::txAdd)
		.function("txEnd", &Mfsk::txEnd)
		.function("picture", &Mfsk::picture)
		.function("pictureRows", &Mfsk::pictureRows)
		.function("canPicture", &Mfsk::canPicture)
		.function("pictureStart", &Mfsk::pictureStart)
		.function("picturePull", &Mfsk::picturePull)
		.function("pictureEnd", &Mfsk::pictureEnd);
	emscripten::constant("sampleRate", 48000);
}
