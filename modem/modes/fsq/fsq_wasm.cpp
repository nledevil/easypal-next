// JavaScript bindings for the FSQ and IFKP modems (Emscripten embind): fldigi's fsq.cxx and
// ifkp.cxx (vendored unchanged) at 48 kHz, resampled to and from their 12000 and 16000 Hz inside
// (fsq_core.cpp).
//
//   const m = await createFsq();
//   const r = new m.Fsq();
//   r.configure({ mode: 'fsq', fsqBaud: 4.5, ifkpBaud: 1, squelch: true, squelchLevel: 20,
//                 myCall: 'n0xyz', myQth: 'FN42', lowercase: false, freqLock: true });
//   r.setFrequency(1500);            // the middle of the tones, Hz
//   const text = r.push(float32Samples48k);   // string: what was decoded from this audio
//   r.events();                      // [{ kind, a, b }]: 'dir' (a: a directed message for us, as
//                                    // fldigi prints it), 'heard' (a: call, b: s/n), 'reply' and
//                                    // 'delayed' (a: what fldigi would send in answer)
//   r.files();                       // [{ name, text }]: FSQ '#' messages, as fldigi saves them
//   r.frequency(); r.metric(); r.snr(); r.squelchOpen();
//   r.sampleRate(); r.bandwidth(); r.txSymbolLength();
//   r.crc('n0xyz');                  // fldigi's CRC8 of a string, two hex digits
//   r.reset();                       // forget what was heard (after our own transmission)
//   const { pcm, echo } = r.encode(bytes, 1500);   // a whole over; echo: [{ sample, ch }]
//   r.txStart(1500);                 // a transmission sent a piece at a time (streaming)
//   const { pcm, starts } = r.txAdd(bytes, minSamples, finish);
//   r.txEnd();
//   r.picture();                     // the picture being (or last) received:
//                                    // { serial, active, done, cut, color, avatar, w, h, rows }
//   r.pictureRows(from);             // Uint8Array: RGB bytes of rows from..rows-1
//   r.pictureStart(rgbUint8Array, w, h, color, 1500, 'k1abc');
//                                    // a picture over as fldigi's Xmt button sends it (FSQ: to
//                                    // that call, or 'allcall'); its length at 48 kHz, 0 if fldigi
//                                    // has no such size and colour in the mode
//   r.avatarStart(rgbUint8Array, 1500);   // IFKP: our avatar over (59x74 colour, "pic%A")
//   r.picturePull(maxSamples);       // Float32Array: its next piece at 48 kHz; empty at the end
//   r.pictureEnd();                  // drop it
//   r.heard(ifkp);                   // fldigi's heard list: ["k1abc,12:34,-5 db", ...], newest first
//   r.clearHeard();
//   r.setClock(unixSeconds);         // 0: the real clock (else a fixed time, for tests)
//   r.delete();
//
// Bytes in for sending: FSQ and IFKP send ISO 8859-1 (their alphabets have £ ° ± × ÷ above 127).
// Text out is UTF-8, as JavaScript strings. Run it in a Web Worker: push() does the DSP
// synchronously.
#include <emscripten/bind.h>
#include <emscripten/val.h>

#include "fsq_core.h"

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

class Fsq {
public:
	void configure(val o)
	{
		FsqConfig c = core_.config();
		c.mode = strOr(o, "mode", c.mode);
		c.fsqBaud = numOr(o, "fsqBaud", c.fsqBaud);
		c.ifkpBaud = (int)numOr(o, "ifkpBaud", c.ifkpBaud);
		c.squelch = boolOr(o, "squelch", c.squelch);
		c.squelchLevel = numOr(o, "squelchLevel", c.squelchLevel);
		c.myCall = strOr(o, "myCall", c.myCall);
		c.myQth = strOr(o, "myQth", c.myQth);
		c.lowercase = boolOr(o, "lowercase", c.lowercase);
		c.freqLock = boolOr(o, "freqLock", c.freqLock);
		core_.configure(c);
	}
	void setFrequency(double hz) { core_.setFrequency(hz); }
	double frequency() const { return core_.frequency(); }
	double metric() const { return core_.metric(); }
	double snr() const { return core_.snr(); }
	bool squelchOpen() const { return core_.squelchOpen(); }
	int sampleRate() const { return core_.sampleRate(); }
	double bandwidth() const { return core_.bandwidth(); }
	int txSymbolLength() const { return core_.txSymbolLength(); }
	std::string crc(std::string s) const { return core_.crc(s); }
	void reset() { core_.reset(); }

	std::string push(val samples)
	{
		std::vector<float> buf = emscripten::convertJSArrayToNumberVector<float>(samples);
		return core_.push(buf.data(), buf.size());
	}

	val events()
	{
		val list = val::array();
		for (const shim::Event &e : core_.events()) {
			val o = val::object();
			o.set("kind", e.kind);
			o.set("a", e.a);
			o.set("b", e.b);
			list.call<void>("push", o);
		}
		return list;
	}

	val files()
	{
		val list = val::array();
		for (const FsqFile &f : core_.files()) {
			val o = val::object();
			o.set("name", f.name);
			o.set("text", f.text);
			list.call<void>("push", o);
		}
		return list;
	}

	val encode(val text, double hz)
	{
		std::vector<uint8_t> in = emscripten::convertJSArrayToNumberVector<uint8_t>(text);
		std::vector<FsqEcho> echo;
		std::vector<float> pcm = core_.encode(std::string(in.begin(), in.end()), hz, &echo);
		val out = val::object();
		out.set("pcm", floats(pcm));
		val list = val::array();
		for (const FsqEcho &e : echo) {
			val o = val::object();
			o.set("sample", (double)e.sample);
			o.set("ch", (int)e.ch);
			list.call<void>("push", o);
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
		FsqCore::Picture p = core_.picture();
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
	double pictureStart(val rgb, int w, int h, bool color, double hz, std::string to)
	{
		std::vector<uint8_t> in = emscripten::convertJSArrayToNumberVector<uint8_t>(rgb);
		if (w <= 0 || h <= 0 || in.size() < (size_t)w * h * 3) return 0;
		return (double)core_.pictureStart(in.data(), w, h, color, hz, to);
	}
	double avatarStart(val rgb, double hz)
	{
		std::vector<uint8_t> in = emscripten::convertJSArrayToNumberVector<uint8_t>(rgb);
		if (in.size() < (size_t)59 * 74 * 3) return 0;
		return (double)core_.avatarStart(in.data(), hz);
	}
	val picturePull(double max) { return floats(core_.picturePull((size_t)max)); }
	void pictureEnd() { core_.pictureEnd(); }

	val heard(bool ifkp) const
	{
		val list = val::array();
		for (const std::string &l : core_.heard(ifkp)) list.call<void>("push", l);
		return list;
	}
	void clearHeard() { core_.clearHeard(); }
	void setClock(double unixSeconds) { core_.setClock(unixSeconds); }

private:
	FsqCore core_;
};

}

EMSCRIPTEN_BINDINGS(fsq)
{
	emscripten::class_<Fsq>("Fsq")
		.constructor<>()
		.function("configure", &Fsq::configure)
		.function("setFrequency", &Fsq::setFrequency)
		.function("frequency", &Fsq::frequency)
		.function("metric", &Fsq::metric)
		.function("snr", &Fsq::snr)
		.function("squelchOpen", &Fsq::squelchOpen)
		.function("sampleRate", &Fsq::sampleRate)
		.function("bandwidth", &Fsq::bandwidth)
		.function("txSymbolLength", &Fsq::txSymbolLength)
		.function("crc", &Fsq::crc)
		.function("reset", &Fsq::reset)
		.function("push", &Fsq::push)
		.function("events", &Fsq::events)
		.function("files", &Fsq::files)
		.function("encode", &Fsq::encode)
		.function("txStart", &Fsq::txStart)
		.function("txAdd", &Fsq::txAdd)
		.function("txEnd", &Fsq::txEnd)
		.function("picture", &Fsq::picture)
		.function("pictureRows", &Fsq::pictureRows)
		.function("pictureStart", &Fsq::pictureStart)
		.function("avatarStart", &Fsq::avatarStart)
		.function("picturePull", &Fsq::picturePull)
		.function("pictureEnd", &Fsq::pictureEnd)
		.function("heard", &Fsq::heard)
		.function("clearHeard", &Fsq::clearHeard)
		.function("setClock", &Fsq::setClock);
	emscripten::constant("sampleRate", 48000);
}
