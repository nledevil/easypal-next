// JavaScript bindings for the THOR and DominoEX modems (Emscripten embind): fldigi's thor.cxx and
// dominoex.cxx (vendored unchanged) at 48 kHz, resampled to and from their 8000, 11025 or 16000 Hz
// inside (thor_core.cpp).
//
//   const m = await createThor();
//   const r = new m.Thor();
//   r.configure({ mode: 'thor-16', reverse: false, squelch: true, squelchLevel: 30, fec: false,
//                 secText: 'N0XYZ ' });
//       mode: 'thor-micro', 'thor-4' ... 'thor-100', 'dominoex-micro' ... 'dominoex-88';
//       fec: DominoEX's MultiPSK FEC; secText: what goes out while idle (fldigi's secondary text)
//   r.setFrequency(1500);            // fldigi's frequency for the mode: the middle of the tones, Hz
//   const bytes = r.push(float32Samples48k);   // Uint8Array: the characters decoded from this audio
//   r.frequency(); r.metric(); r.snr(); r.err();
//                                    // receiver frequency, signal metric 0..100 (what the squelch
//                                    // compares), fldigi's s/n (dB, -99 none) and THOR's err (%, -1 none)
//   r.secondary();                   // Uint8Array: the other station's idle text heard since the last call
//   r.sampleRate(); r.symbolLength(); r.bandwidth();   // the submode's, from fldigi's modem
//   r.reset();                       // forget what was heard (after our own transmission)
//   const { pcm, echo } = r.encode(new TextEncoder().encode("CQ CQ DE N0XYZ\n"), 1500);
//       pcm: Float32Array, 48 kHz, a whole over as fldigi sends it; echo: [{ sample, ch }], each byte
//       sent (a number) and where its first symbol starts
//   r.txStart(1500);                 // a transmission sent a piece at a time (streaming)
//   const { pcm, starts } = r.txAdd(bytes, minSamples, finish);
//       pcm: Float32Array, 48 kHz, this piece; starts: Int32Array, for each byte the sample (from the
//       start of this piece) where its first symbol starts
//   r.txEnd();                       // drop it (after Stop)
//   r.picture();                     // the picture being (or last) received:
//                                    // { serial, active, done, cut, color, avatar, w, h, rows }
//   r.pictureRows(from);             // Uint8Array: RGB bytes of rows from..rows-1
//   r.canPicture();                  // the submode sends pictures (THOR 11, 16, 22, 32, 44, 56)
//   r.pictureStart(rgbUint8Array, sizeIndex, color, 1500);
//                                    // a picture over, fldigi's size sizeIndex (0 59x74, 1 120x150,
//                                    // 2 240x300, 3 160x120, 4 320x240, 5 640x480); returns its
//                                    // length at 48 kHz, 0 if the submode has no pictures
//   r.avatarStart(rgbUint8Array, 1500);   // our avatar over (59x74 colour, "pic%A", as fldigi's
//                                    // avatar box sends it); its length, 0 as above
//   r.picturePull(maxSamples);       // Float32Array: its next piece at 48 kHz; empty at the end
//   r.pictureEnd();                  // drop it
//   r.headerPads(false);             // send fldigi's picture over exactly, without our NULs around
//                                    // the header (THOR 32, 44, 56; on by default)
//   r.delete();
//
// Bytes, not strings: THOR and DominoEX carry 8 bits (fldigi sends UTF-8 that way), and a
// character can be split across two pushes. Run it in a Web Worker: push() does the DSP
// synchronously.
#include <emscripten/bind.h>
#include <emscripten/val.h>

#include "thor_core.h"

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

val floats(const std::vector<float> &pcm)
{
	val arr = val::global("Float32Array").new_(pcm.size());
	arr.call<void>("set", val(emscripten::typed_memory_view(pcm.size(), pcm.data())));
	return arr;
}

class Thor {
public:
	void configure(val o)
	{
		ThorConfig c = core_.config();
		c.mode = strOr(o, "mode", c.mode);
		c.reverse = boolOr(o, "reverse", c.reverse);
		c.squelch = boolOr(o, "squelch", c.squelch);
		c.squelchLevel = numOr(o, "squelchLevel", c.squelchLevel);
		c.fec = boolOr(o, "fec", c.fec);
		c.secText = strOr(o, "secText", c.secText);
		core_.configure(c);
	}
	bool known(std::string mode) const { return core_.known(mode); }
	void setFrequency(double hz) { core_.setFrequency(hz); }
	double frequency() const { return core_.frequency(); }
	double metric() const { return core_.metric(); }
	double snr() const { return core_.snr(); }
	int err() const { return core_.err(); }
	val secondary() { return bytes(core_.secondary()); }
	int sampleRate() const { return core_.sampleRate(); }
	int symbolLength() const { return core_.symbolLength(); }
	double bandwidth() const { return core_.bandwidth(); }
	void reset() { core_.reset(); }

	val push(val samples)
	{
		std::vector<float> buf = emscripten::convertJSArrayToNumberVector<float>(samples);
		return bytes(core_.push(buf.data(), buf.size()));
	}

	val encode(val text, double hz)
	{
		std::vector<uint8_t> in = emscripten::convertJSArrayToNumberVector<uint8_t>(text);
		std::vector<ThorEcho> echo;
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

	val picture() const
	{
		ThorCore::Picture p = core_.picture();
		val o = val::object();
		o.set("serial", p.serial);
		o.set("active", p.active);
		o.set("done", p.done);
		o.set("cut", p.cut);
		o.set("color", p.color);
		o.set("avatar", p.avatar);
		o.set("w", p.w);
		o.set("h", p.h);
		o.set("rows", p.rows);
		return o;
	}
	val pictureRows(int from) const { return bytes(core_.pictureRows(from)); }
	bool canPicture() const { return core_.canPicture(); }
	double pictureStart(val rgb, int sizeIndex, bool color, double hz)
	{
		std::vector<uint8_t> in = emscripten::convertJSArrayToNumberVector<uint8_t>(rgb);
		static const int dims[6][2] = { { 59, 74 }, { 120, 150 }, { 240, 300 }, { 160, 120 }, { 320, 240 }, { 640, 480 } };
		if (sizeIndex < 0 || sizeIndex > 5 || in.size() < (size_t)dims[sizeIndex][0] * dims[sizeIndex][1] * 3) return 0;
		return (double)core_.pictureStart(in.data(), sizeIndex, color, hz);
	}
	double avatarStart(val rgb, double hz)
	{
		std::vector<uint8_t> in = emscripten::convertJSArrayToNumberVector<uint8_t>(rgb);
		if (in.size() < (size_t)59 * 74 * 3) return 0;
		return (double)core_.avatarStart(in.data(), hz);
	}
	val picturePull(double max) { return floats(core_.picturePull((size_t)max)); }
	void pictureEnd() { core_.pictureEnd(); }
	void headerPads(bool on) { core_.setHeaderPads(on); }

private:
	ThorCore core_;
};

}

EMSCRIPTEN_BINDINGS(thor)
{
	emscripten::class_<Thor>("Thor")
		.constructor<>()
		.function("configure", &Thor::configure)
		.function("known", &Thor::known)
		.function("setFrequency", &Thor::setFrequency)
		.function("frequency", &Thor::frequency)
		.function("metric", &Thor::metric)
		.function("snr", &Thor::snr)
		.function("err", &Thor::err)
		.function("secondary", &Thor::secondary)
		.function("sampleRate", &Thor::sampleRate)
		.function("symbolLength", &Thor::symbolLength)
		.function("bandwidth", &Thor::bandwidth)
		.function("reset", &Thor::reset)
		.function("push", &Thor::push)
		.function("encode", &Thor::encode)
		.function("txStart", &Thor::txStart)
		.function("txAdd", &Thor::txAdd)
		.function("txEnd", &Thor::txEnd)
		.function("picture", &Thor::picture)
		.function("pictureRows", &Thor::pictureRows)
		.function("canPicture", &Thor::canPicture)
		.function("pictureStart", &Thor::pictureStart)
		.function("avatarStart", &Thor::avatarStart)
		.function("picturePull", &Thor::picturePull)
		.function("pictureEnd", &Thor::pictureEnd)
		.function("headerPads", &Thor::headerPads);
	emscripten::constant("sampleRate", 48000);
}
