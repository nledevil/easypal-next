// easypal-next: JavaScript bindings for fldigi's PSK modem (Emscripten embind). Built by build.sh
// into psk.mjs + psk.wasm; ../../../web/modes/psk/psk-worker.js runs it in a Web Worker.
//
//   const m = await createPsk();
//   const rx = new m.Receiver(31);              // 31, 63 or 125: PSK31, PSK63, PSK125 (BPSK)
//   rx.setFrequency(1500, true);                // tune; true: find the signal within 25 Hz (a waterfall click)
//   rx.setAfc(true); rx.setSquelch(true, 5);    // fldigi's AFC, and its squelch (level 0-100)
//   const bytes = rx.push(float32Samples48k);   // Uint8Array: the characters decoded (fldigi sends UTF-8)
//   rx.frequency(); rx.metric(); rx.dcd();      // where AFC has it, signal quality 0-100, squelch open
//   rx.status1(); rx.status2();                 // fldigi's status fields: "S/N 23 dB", "IMD -28 dB"
//   rx.phase();                                 // the last symbol's phase change, radians (a phase scope)
//   const { audio, charStarts } = m.encode(utf8Bytes, 31, 1500);
//       audio: Float32Array 48 kHz, peak about 1, preamble + text + postamble as fldigi sends them;
//       charStarts: Int32Array, the sample where each byte of the text starts going out
//   const tx = new m.TxStream(31, 1500);        // a transmission sent a piece at a time (streaming)
//   const { audio, charStarts } = tx.add(utf8Bytes, minSamples, finish);
//       the text (after the preamble, the first time), then fldigi's idle (phase reversals) up to
//       minSamples at 48 kHz if the text came to less, then with finish the postamble. Each piece
//       follows the last one seamlessly; charStarts are within this piece. tx.delete() after.
//   m.sampleRate                                // 48000
#include <emscripten/bind.h>
#include <emscripten/val.h>
#include "psk_engine.h"

using emscripten::val;

namespace {

val bytesOut(const std::string &s) {
	return val::global("Uint8Array").new_(emscripten::typed_memory_view(s.size(), (const unsigned char *)s.data())).call<val>("slice");
}

class Receiver {
public:
	explicit Receiver(int submode) : rx(submode) {}
	val push(val samples) {
		std::vector<float> x = emscripten::convertJSArrayToNumberVector<float>(samples);
		return bytesOut(rx.push(x.data(), (int)x.size()));
	}
	void setFrequency(double hz, bool search) { rx.setFrequency(hz, search); }
	void setAfc(bool on) { rx.setAfc(on); }
	void setSquelch(bool on, double level) { rx.setSquelch(on, level); }
	void reset() { rx.reset(); }
	double frequency() const { return rx.frequency(); }
	double metric() const { return rx.metric(); }
	bool dcd() const { return rx.dcd(); }
	double phase() const { return rx.phase(); }
	std::string status1() const { return rx.status1(); }
	std::string status2() const { return rx.status2(); }
	int submode() const { return rx.submode(); }
private:
	PskReceiver rx;
};

val txOut(const PskTx &tx) {
	val out = val::object();
	out.set("audio", val::global("Float32Array").new_(emscripten::typed_memory_view(tx.audio.size(), tx.audio.data())).call<val>("slice"));
	out.set("charStarts", val::global("Int32Array").new_(emscripten::typed_memory_view(tx.char_starts.size(), tx.char_starts.data())).call<val>("slice"));
	return out;
}

class TxStream {
public:
	TxStream(int submode, double hz) : tx(submode, hz) {}
	val add(val bytes, int minSamples, bool finish) {
		std::vector<unsigned char> b = emscripten::convertJSArrayToNumberVector<unsigned char>(bytes);
		return txOut(tx.add(std::string(b.begin(), b.end()), minSamples, finish));
	}
	bool finished() const { return tx.finished(); }
private:
	PskTxStream tx;
};

val encode(val bytes, int submode, double hz) {
	std::vector<unsigned char> b = emscripten::convertJSArrayToNumberVector<unsigned char>(bytes);
	PskTx tx = psk_encode(std::string(b.begin(), b.end()), submode, hz);
	val out = val::object();
	out.set("audio", val::global("Float32Array").new_(emscripten::typed_memory_view(tx.audio.size(), tx.audio.data())).call<val>("slice"));
	out.set("charStarts", val::global("Int32Array").new_(emscripten::typed_memory_view(tx.char_starts.size(), tx.char_starts.data())).call<val>("slice"));
	return out;
}

}  // namespace

EMSCRIPTEN_BINDINGS(psk) {
	emscripten::constant("sampleRate", 48000);
	emscripten::function("encode", &encode);
	emscripten::class_<TxStream>("TxStream")
		.constructor<int, double>()
		.function("add", &TxStream::add)
		.function("finished", &TxStream::finished);
	emscripten::class_<Receiver>("Receiver")
		.constructor<int>()
		.function("push", &Receiver::push)
		.function("setFrequency", &Receiver::setFrequency)
		.function("setAfc", &Receiver::setAfc)
		.function("setSquelch", &Receiver::setSquelch)
		.function("reset", &Receiver::reset)
		.function("frequency", &Receiver::frequency)
		.function("metric", &Receiver::metric)
		.function("dcd", &Receiver::dcd)
		.function("phase", &Receiver::phase)
		.function("status1", &Receiver::status1)
		.function("status2", &Receiver::status2)
		.function("submode", &Receiver::submode);
}
