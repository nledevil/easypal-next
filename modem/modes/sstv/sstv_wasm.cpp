// JavaScript bindings for the SSTV modem (Emscripten embind): QSSTV's analog SSTV receiver and
// transmitter at 48 kHz (sstv_core.h).
//
//   const m = await createSstv();
//   const s = new m.Sstv();
//   m.modes()                 // [{ index, name, shortName, seconds, width, height, vis, narrow }]
//   s.configure({ sensitivity: 1, autoSlant: true, minCompletion: 25, mode: -1 });
//   const r = s.push(float32Samples48k);
//     r: { busy, mode, width, height, lines, started, rowsFrom, rowsTo, rows: Uint8Array (RGBA of
//          rows rowsFrom..rowsTo, or null), done: [{ mode, width, height, lines, rgba }], aborted,
//          call, vis, quality, level }
//   s.reset();                // forget what was heard (after our own transmission)
//   const pcm = s.encode(mode, rgbaUint8Array, width, height, 'N0XYZ', 0.9);   // Float32Array 48 kHz
//   m.airtime(mode, 'N0XYZ')  // seconds
//   s.delete();
//
// QSSTV's receiver keeps global state: one Sstv at a time. Run it in a Web Worker.
#include <emscripten/bind.h>
#include <emscripten/val.h>

#include "sstv_core.h"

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
val rgbaArray(const std::vector<uint32_t> &px)
{
  size_t bytes = px.size() * 4;
  val arr = val::global("Uint8Array").new_(bytes);
  arr.call<void>("set", val(emscripten::typed_memory_view(bytes, (const uint8_t *)px.data())));
  return arr;
}

val modeList()
{
  val list = val::array();
  for (const auto &m : SstvCore::modes()) {
    val o = val::object();
    o.set("index", m.index);
    o.set("name", m.name);
    o.set("shortName", m.shortName);
    o.set("seconds", m.seconds);
    o.set("width", m.width);
    o.set("height", m.height);
    o.set("vis", m.vis);
    o.set("narrow", m.narrow);
    list.call<void>("push", o);
  }
  return list;
}

double airtime(int mode, std::string call) { return SstvCore::airtime(mode, call); }

class Sstv {
public:
  void configure(val o)
  {
    core_.configure((int)numOr(o, "sensitivity", 1), boolOr(o, "autoSlant", true), (int)numOr(o, "minCompletion", 25),
      (int)numOr(o, "mode", -1));
  }
  void reset() { core_.reset(); }

  val push(val samples)
  {
    std::vector<float> buf = emscripten::convertJSArrayToNumberVector<float>(samples);
    SstvRxResult r = core_.push(buf.data(), buf.size());
    val o = val::object();
    o.set("busy", r.busy);
    o.set("mode", r.mode);
    o.set("width", r.width);
    o.set("height", r.height);
    o.set("lines", r.lines);
    o.set("started", r.started);
    o.set("rowsFrom", r.rowsFrom);
    o.set("rowsTo", r.rowsTo);
    o.set("rows", r.rows.empty() ? val::null() : rgbaArray(r.rows));
    val done = val::array();
    for (const auto &p : r.done) {
      val d = val::object();
      d.set("mode", p.mode);
      d.set("width", p.width);
      d.set("height", p.height);
      d.set("lines", p.lines);
      d.set("rgba", rgbaArray(p.pixels));
      done.call<void>("push", d);
    }
    o.set("done", done);
    o.set("aborted", r.aborted);
    o.set("call", r.call);
    o.set("vis", r.vis);
    o.set("quality", r.quality);
    o.set("level", r.level);
    return o;
  }

  val encode(int mode, val rgba, int width, int height, std::string call, double peak)
  {
    std::vector<uint8_t> px = emscripten::convertJSArrayToNumberVector<uint8_t>(rgba);
    if (px.size() < (size_t)width * height * 4) width = height = 0;
    std::vector<float> pcm = core_.encode(mode, px.data(), width, height, call, peak);
    val arr = val::global("Float32Array").new_(pcm.size());
    arr.call<void>("set", val(emscripten::typed_memory_view(pcm.size(), pcm.data())));
    return arr;
  }

private:
  SstvCore core_;
};

}  // namespace

EMSCRIPTEN_BINDINGS(sstv)
{
  emscripten::function("modes", &modeList);
  emscripten::function("airtime", &airtime);
  emscripten::class_<Sstv>("Sstv")
    .constructor<>()
    .function("configure", &Sstv::configure)
    .function("reset", &Sstv::reset)
    .function("push", &Sstv::push)
    .function("encode", &Sstv::encode);
  emscripten::constant("sampleRate", 48000);
}
