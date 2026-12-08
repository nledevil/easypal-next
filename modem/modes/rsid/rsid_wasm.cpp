// easypal-next: JavaScript bindings for fldigi's RSID (Reed-Solomon mode identifier), with
// Emscripten embind. Built by build.sh into rsid.mjs + rsid.wasm; ../../../web/rsid-worker.js runs
// it in a Web Worker.
//
// fldigi's rsid.cxx (unchanged) is compiled as part of this file, so that the table of codes it
// defines with its RSID_LIST macros (rsid_defs.cxx) can be read here too.
//
//   const m = await createRsid();
//   m.table()            [{ code, name, extended, fldigi }]: every RSID fldigi knows, its code, its
//                        name (fldigi's tag: 'MFSK16', 'OLIVIA_8_250', 'RTTY_45'), whether it is in
//                        the second set (sent after the ESCAPE code) and whether fldigi has the mode
//   const d = new m.Detector();
//   d.push(float32Samples48k)   -> [{ name, hz }]: RSIDs heard, at their frequency (fldigi's: the
//                        middle of the mode's signal); hz NaN for a mode fldigi doesn't implement
//   d.reset()
//   m.encode(name, hz)   -> Float32Array, 48 kHz, peak 1: the RSID as fldigi sends it before an over
//                        (silence, 15 tones, and for the second set ESCAPE, silence and the second
//                        code, then silence), at hz; empty for a name fldigi doesn't send
//   m.encodeCode(code, hz) -> the same for any code of the first set, fldigi's tones built here
//                        from its encoder: for the tests, which send RSIDs fldigi has no mode for
#include <emscripten/bind.h>
#include <emscripten/val.h>
#include <cstring>
#include "../../../third_party/fldigi/src/rsid/rsid.cxx"

using emscripten::val;

namespace {

struct Entry { int code; const char *name; trx_mode mode; bool extended; };

#define ELEM_(code_, tag_, mode_) { code_, #tag_, mode_, false },
#define ELEM2_(code_, tag_, mode_) { code_, #tag_, mode_, true },
const Entry entries[] = { RSID_LIST RSID_LIST2 };
#undef ELEM_
#undef ELEM2_

const Entry *find(const std::string &name) {
	for (const Entry &e : entries)
		if (name == e.name && e.code != RSID_NONE && e.code != RSID_ESCAPE) return &e;
	return nullptr;
}

val table() {
	val out = val::array();
	for (const Entry &e : entries) {
		if (e.code == RSID_NONE || e.code == RSID_ESCAPE) continue;
		val o = val::object();
		o.set("code", e.code);
		o.set("name", std::string(e.name));
		o.set("extended", e.extended);
		o.set("fldigi", e.mode != NUM_MODES);
		out.call<void>("push", o);
	}
	return out;
}

class Detector {
public:
	Detector() { active_modem->samplerate = 48000; }
	val push(val samples) {
		std::vector<float> x = emscripten::convertJSArrayToNumberVector<float>(samples);
		rsid.receive(x.data(), x.size());
		val out = val::array();
		for (const rsid_heard &h : rsid_shim_take()) {
			val o = val::object();
			o.set("name", h.name);
			o.set("hz", h.hz);
			out.call<void>("push", o);
		}
		return out;
	}
	void reset() { rsid.reset(); rsid_shim_take(); }
private:
	cRsId rsid;
};

// fldigi's submode settings that make assigned() pick this RSID: the inverse of setup_mode()'s.
void settingsFor(const std::string &name) {
	int a, b;
	if (name == "RTTY_45") { progdefaults.rtty_baud = 1; progdefaults.rtty_bits = 0; progdefaults.rtty_shift = 3; }
	else if (name == "RTTY_50") { progdefaults.rtty_baud = 2; progdefaults.rtty_bits = 0; progdefaults.rtty_shift = 3; }
	else if (name == "RTTY_75") { progdefaults.rtty_baud = 4; progdefaults.rtty_bits = 0; progdefaults.rtty_shift = 9; }
	else if (name == "RTTY_ASCII_7" || name == "RTTY_ASCII_8") { progdefaults.rtty_baud = 5; progdefaults.rtty_bits = name == "RTTY_ASCII_7" ? 1 : 2; progdefaults.rtty_shift = 9; }
	progdefaults.DOMINOEX_FEC = name.rfind("DOMINOEX_", 0) == 0 && name.size() > 4 && name.compare(name.size() - 4, 4, "_FEC") == 0;
	auto index = [](int v, const int *list, int n) { for (int i = 0; i < n; i++) if (list[i] == v) return i; return -1; };
	static const int tones[] = { 0, 4, 8, 16, 32, 64 }, bws[] = { 125, 250, 500, 1000, 2000 };
	if (sscanf(name.c_str(), "OLIVIA_%d_%d", &a, &b) == 2) { progdefaults.oliviatones = index(a, tones, 6); progdefaults.oliviabw = index(b, bws, 5); }
	if (sscanf(name.c_str(), "CONTESTIA_%d_%d", &a, &b) == 2) { progdefaults.contestiatones = index(a, tones, 6); progdefaults.contestiabw = index(b, bws, 5); }
}

val encode(std::string name, double hz) {
	std::vector<float> out;
	const Entry *e = find(name);
	if (e && e->mode != NUM_MODES) {
		static cRsId *tx = new cRsId;
		settingsFor(name);
		modem saved = *active_modem;
		active_modem->mode = e->mode;
		active_modem->frequency = hz;
		active_modem->samplerate = 48000;
		active_modem->out = &out;
		tx->send(true);
		*active_modem = saved;
	}
	return val::global("Float32Array").new_(emscripten::typed_memory_view(out.size(), out.data())).call<val>("slice");
}

}  // namespace

// rsid.h makes reset_rsid() a friend of cRsId; fldigi's GUI defines it, and this build doesn't use
// it otherwise, so here it is the way in to cRsId's encoder (Encode is private).
struct EncodeRequest { cRsId *rsid; int code; unsigned char symbols[RSID_NSYMBOLS]; };
void reset_rsid(void *who) {
	EncodeRequest *q = static_cast<EncodeRequest *>(who);
	q->rsid->Encode(q->code, q->symbols);
}

namespace {

// As cRsId::send() for one code: 5 symbols of silence, the 15 tones, 5 of silence.
val encodeCode(int code, double hz) {
	static cRsId *tx = new cRsId;
	EncodeRequest q { tx, code, {} };
	reset_rsid(&q);
	const double sr = 48000;
	const size_t symlen = (size_t)floor(RSID_SYMLEN * sr);
	std::vector<float> out(symlen * 5, 0.0f);
	double fr = hz - (RSID_SAMPLE_RATE * 7 / 1024), phase = 0;
	for (int i = 0; i < RSID_NSYMBOLS; i++) {
		double incr = 2.0 * M_PI * (fr + q.symbols[i] * RSID_SAMPLE_RATE / 1024) / sr;
		for (size_t j = 0; j < symlen; j++) {
			phase += incr;
			if (phase > 2.0 * M_PI) phase -= 2.0 * M_PI;
			out.push_back((float)sin(phase));
		}
	}
	out.resize(out.size() + symlen * 5, 0.0f);
	return val::global("Float32Array").new_(emscripten::typed_memory_view(out.size(), out.data())).call<val>("slice");
}

}  // namespace

EMSCRIPTEN_BINDINGS(rsid) {
	emscripten::constant("sampleRate", 48000);
	emscripten::function("table", &table);
	emscripten::function("encode", &encode);
	emscripten::function("encodeCode", &encodeCode);
	emscripten::class_<Detector>("Detector")
		.constructor<>()
		.function("push", &Detector::push)
		.function("reset", &Detector::reset);
}
