// JavaScript bindings for the weather fax and NAVTEX receivers (Emscripten embind): fldigi's
// wefax.cxx and navtex.cxx (vendored unchanged) at 48 kHz, resampled to their 11025 Hz inside
// (fax_core.cpp). Receive only.
//
//   const m = await createWefax();
//   const fax = new m.Wefax();
//   fax.configure({ ioc: 576, lpm: 120, filter: 0, afc: true, autoCenter: true, maxRows: 4000, slant: 0,
//                   guard: true });  // guard: our APT tone and phasing checks (apt_guard.h)
//   fax.setDial(8678200);            // the radio's frequency (Hz), for the saved pictures' comments
//   fax.push(float32Samples48k);     // decode
//   fax.state(); fax.metric(); fax.snr(); fax.carrier();
//                                    // fldigi's status ("APT start", "Rx  Phasing", "Rx  Image"), the
//                                    // line-to-line correlation x 100, the s/n (dB), the carrier (Hz)
//   fax.width(); fax.height(); fax.epoch(); fax.dirtyFrom();
//                                    // the picture: pixels a row, rows so far, a count that goes up
//                                    // each time it is emptied, the first row changed since rows()
//   fax.rows(from);                  // Uint8Array: rows from..height() - 1 (grey, white 255), and
//                                    // marks everything read
//   fax.takeSaved();                 // [{ extra, comments, width, height, pixels: Uint8Array }]:
//                                    // pictures fldigi saved since the last call (extra: its reason)
//   fax.skipApt(); fax.skipPhasing(); fax.abort(); fax.setManual(on); fax.manual();
//   fax.setCenter(px); fax.center(); fax.saveNow(); fax.reset();
//   fax.guard();                     // { stopsAdded, startsAdded, blocked, waiting, startLevel,
//                                    //   stopLevel }: what our checks did and hear (fax_core.h)
//   fax.delete();
//
//   const nav = new m.Navtex();
//   nav.configure({ sitorB: false, afc: true, reverse: false, ita2: false,
//                   guard: true });  // guard: our AFC check (navtex_afc.h)
//   nav.setFrequency(1000);          // the centre between mark (+85 Hz) and space (-85 Hz)
//   const bytes = nav.push(float32Samples48k);   // Uint8Array: the characters printed
//   nav.takeMessages();              // [{ origin, subject, number, text }]: messages ended (ZCZC..NNNN)
//   nav.frequency(); nav.state(); nav.metric(); nav.snr(); nav.reset();
//   nav.guard();                     // { locked, signalHz, strength, moves }: what the AFC check hears
//
// Run it in a Web Worker: push() does the DSP synchronously.
#include <emscripten/bind.h>
#include <emscripten/val.h>

#include "fax_core.h"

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

val bytes(const uint8_t *p, size_t n)
{
	val arr = val::global("Uint8Array").new_(n);
	arr.call<void>("set", val(emscripten::typed_memory_view(n, p)));
	return arr;
}

val savedVal(const faxpic::Saved &s)
{
	val o = val::object();
	o.set("extra", s.extra);
	o.set("comments", s.comments);
	o.set("width", s.width);
	o.set("height", s.height);
	o.set("pixels", bytes(s.pixels.data(), s.pixels.size()));
	return o;
}

std::vector<float> floats(const val &samples) { return emscripten::convertJSArrayToNumberVector<float>(samples); }

class Wefax {
public:
	void configure(val o)
	{
		WefaxConfig c = core_.config();
		c.ioc = (int)numOr(o, "ioc", c.ioc);
		c.lpm = (int)numOr(o, "lpm", c.lpm);
		c.filter = (int)numOr(o, "filter", c.filter);
		c.afc = boolOr(o, "afc", c.afc);
		c.autoCenter = boolOr(o, "autoCenter", c.autoCenter);
		c.maxRows = (int)numOr(o, "maxRows", c.maxRows);
		c.slant = numOr(o, "slant", c.slant);
		c.guard = boolOr(o, "guard", c.guard);
		core_.configure(c);
	}
	void setDial(double hz) { core_.setDial(hz); }
	void push(val samples)
	{
		std::vector<float> buf = floats(samples);
		core_.push(buf.data(), buf.size());
	}
	void reset() { core_.reset(); }
	std::string state() const { return core_.state(); }
	double metric() const { return core_.metric(); }
	double snr() const { return core_.snr(); }
	double carrier() const { return core_.carrier(); }
	int width() const { return faxpic::width(); }
	int height() const { return faxpic::height(); }
	int epoch() const { return faxpic::epoch(); }
	int dirtyFrom() const { return faxpic::dirtyFrom(); }
	val rows(int from)
	{
		const int w = faxpic::width(), h = faxpic::height();
		from = std::max(0, std::min(from, h));
		faxpic::clearDirty();
		return bytes(faxpic::data() + (size_t)from * w, (size_t)(h - from) * w);
	}
	val takeSaved()
	{
		val list = val::array();
		for (const faxpic::Saved &s : core_.takeSaved()) list.call<void>("push", savedVal(s));
		return list;
	}
	val saveNow() { return savedVal(core_.saveNow()); }
	void skipApt() { core_.skipApt(); }
	void skipPhasing() { core_.skipPhasing(); }
	void abort() { core_.abort(); }
	void setManual(bool on) { core_.setManual(on); }
	bool manual() const { return core_.manual(); }
	void setCenter(int px) { core_.setCenter(px); }
	int center() const { return core_.center(); }
	val guard() const
	{
		const WefaxGuardInfo &g = core_.guard();
		val o = val::object();
		o.set("stopsAdded", g.stopsAdded);
		o.set("startsAdded", g.startsAdded);
		o.set("blocked", g.blocked);
		o.set("waiting", g.waiting);
		o.set("startLevel", g.startLevel);
		o.set("stopLevel", g.stopLevel);
		return o;
	}
private:
	WefaxCore core_;
};

class Navtex {
public:
	void configure(val o)
	{
		NavtexConfig c = core_.config();
		c.sitorB = boolOr(o, "sitorB", c.sitorB);
		c.afc = boolOr(o, "afc", c.afc);
		c.reverse = boolOr(o, "reverse", c.reverse);
		c.ita2 = boolOr(o, "ita2", c.ita2);
		c.guard = boolOr(o, "guard", c.guard);
		core_.configure(c);
	}
	void setFrequency(double hz) { core_.setFrequency(hz); }
	double frequency() const { return core_.frequency(); }
	val push(val samples)
	{
		std::vector<float> buf = floats(samples);
		std::string text = core_.push(buf.data(), buf.size());
		return bytes((const uint8_t *)text.data(), text.size());
	}
	val takeMessages()
	{
		val list = val::array();
		for (const NavtexMessage &m : core_.takeMessages()) {
			val o = val::object();
			o.set("origin", std::string(1, m.origin));
			o.set("subject", std::string(1, m.subject));
			o.set("number", m.number);
			o.set("text", m.text);
			list.call<void>("push", o);
		}
		return list;
	}
	void reset() { core_.reset(); }
	std::string state() const { return core_.state(); }
	double metric() const { return core_.metric(); }
	double snr() const { return core_.snr(); }
	val guard() const
	{
		const NavtexGuardInfo &g = core_.guard();
		val o = val::object();
		o.set("locked", g.locked);
		o.set("signalHz", g.signalHz);
		o.set("strength", g.strength);
		o.set("moves", g.moves);
		return o;
	}
private:
	NavtexCore core_;
};

}

EMSCRIPTEN_BINDINGS(wefax)
{
	emscripten::class_<Wefax>("Wefax")
		.constructor<>()
		.function("configure", &Wefax::configure)
		.function("setDial", &Wefax::setDial)
		.function("push", &Wefax::push)
		.function("reset", &Wefax::reset)
		.function("state", &Wefax::state)
		.function("metric", &Wefax::metric)
		.function("snr", &Wefax::snr)
		.function("carrier", &Wefax::carrier)
		.function("width", &Wefax::width)
		.function("height", &Wefax::height)
		.function("epoch", &Wefax::epoch)
		.function("dirtyFrom", &Wefax::dirtyFrom)
		.function("rows", &Wefax::rows)
		.function("takeSaved", &Wefax::takeSaved)
		.function("saveNow", &Wefax::saveNow)
		.function("skipApt", &Wefax::skipApt)
		.function("skipPhasing", &Wefax::skipPhasing)
		.function("abort", &Wefax::abort)
		.function("setManual", &Wefax::setManual)
		.function("manual", &Wefax::manual)
		.function("setCenter", &Wefax::setCenter)
		.function("center", &Wefax::center)
		.function("guard", &Wefax::guard);
	emscripten::class_<Navtex>("Navtex")
		.constructor<>()
		.function("configure", &Navtex::configure)
		.function("setFrequency", &Navtex::setFrequency)
		.function("frequency", &Navtex::frequency)
		.function("push", &Navtex::push)
		.function("takeMessages", &Navtex::takeMessages)
		.function("reset", &Navtex::reset)
		.function("state", &Navtex::state)
		.function("metric", &Navtex::metric)
		.function("snr", &Navtex::snr)
		.function("guard", &Navtex::guard);
	emscripten::constant("sampleRate", 48000);
}
