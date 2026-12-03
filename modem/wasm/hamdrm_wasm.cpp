// JavaScript bindings for the hamdrm modem (Emscripten embind).
//
//   const m = await createHamdrm();
//   const pcm = m.encode(bytes, "photo.jpg", { mode: 1, qam: 1, bandwidth: 1, callsign: "N0CALL" }); // Int16Array @ 48 kHz
//   const rx = new m.Receiver();
//   rx.setCallbacks((file) => {...}, (status) => {...});   // file: { name, callsign, data: Uint8Array }
//   rx.setProgressCallback((p) => {...});   // p: { name, callsign, received, total, partial: Uint8Array }
//   rx.push(float32Samples48k);
//   const img = m.decodeJp2(bytes);   // JPEG 2000 -> { width, height, data: Uint8ClampedArray RGBA } or null
//   const jp2 = m.encodeJp2(rgba, width, height, maxBytes);   // RGBA -> .jp2 bytes (Uint8Array), or null
//
// Run it in a Web Worker: push() does the DSP synchronously.

#include <emscripten/bind.h>
#include <emscripten/val.h>

#include <QAbstractEventDispatcher>
#include <QCoreApplication>
#include <QDir>
#include <QFile>

#include <memory>

#include "hamdrm/modem.h"
#include "jp2.h"

using emscripten::val;

namespace {

// Qt's WebAssembly event dispatcher schedules wake-ups with window.setTimeout, and a Web
// Worker has no window. The modem never needs timers or sockets: posted events are
// delivered explicitly (Receiver::push calls sendPostedEvents), so a dispatcher that only
// does that is enough, and it runs on the main thread or in a worker alike.
class ManualDispatcher : public QAbstractEventDispatcher {
public:
    bool processEvents(QEventLoop::ProcessEventsFlags) override
    {
        QCoreApplication::sendPostedEvents();
        return false;
    }
    void registerSocketNotifier(QSocketNotifier*) override {}
    void unregisterSocketNotifier(QSocketNotifier*) override {}
    void registerTimer(int, qint64, Qt::TimerType, QObject*) override {}
    bool unregisterTimer(int) override { return false; }
    bool unregisterTimers(QObject*) override { return false; }
    QList<TimerInfo> registeredTimers(QObject*) const override { return {}; }
    int remainingTime(int) override { return -1; }
    void wakeUp() override {}
    void interrupt() override {}
};

// QSSTV's decoder posts Qt events, which need an application object.
void ensureApp()
{
    static int argc = 1;
    static char name[] = "hamdrm";
    static char* argv[] = {name, nullptr};
    if (QCoreApplication::instance()) return;
    QCoreApplication::setEventDispatcher(new ManualDispatcher);
    static QCoreApplication* app = new QCoreApplication(argc, argv);
    (void)app;
}

int intOr(const val& obj, const char* key, int fallback)
{
    val v = obj[key];
    return v.isUndefined() || v.isNull() ? fallback : v.as<int>();
}

val encode(const val& bytes, const std::string& fileName, const val& opts)
{
    ensureApp();
    const std::vector<uint8_t> in = emscripten::convertJSArrayToNumberVector<uint8_t>(bytes);

    hamdrm::TxParams p;
    p.mode = static_cast<hamdrm::Mode>(intOr(opts, "mode", 1));
    p.qam = static_cast<hamdrm::Qam>(intOr(opts, "qam", 1));
    p.bandwidth = static_cast<hamdrm::Bandwidth>(intOr(opts, "bandwidth", 1));
    p.interleave = static_cast<hamdrm::Interleave>(intOr(opts, "interleave", 1));
    p.protection = static_cast<hamdrm::Protection>(intOr(opts, "protection", 0));
    if (!opts["callsign"].isUndefined()) p.callsign = QString::fromStdString(opts["callsign"].as<std::string>());

    const QByteArray data(reinterpret_cast<const char*>(in.data()), static_cast<qsizetype>(in.size()));
    const std::vector<int16_t> pcm = hamdrm::encodeFile(data, QString::fromStdString(fileName), p);

    // Copy out of wasm memory so the result stays valid after this call.
    val out = val::global("Int16Array").new_(pcm.size());
    out.call<void>("set", val(emscripten::typed_memory_view(pcm.size(), pcm.data())));
    return out;
}

val decodeJp2Js(const val& bytes)
{
    const std::vector<uint8_t> in = emscripten::convertJSArrayToNumberVector<uint8_t>(bytes);
    Jp2Image img;
    if (!decodeJp2(in.data(), in.size(), img)) return val::null();
    val out = val::object();
    out.set("width", img.width);
    out.set("height", img.height);
    val rgba = val::global("Uint8ClampedArray").new_(img.rgba.size());
    rgba.call<void>("set", val(emscripten::typed_memory_view(img.rgba.size(), img.rgba.data())));
    out.set("data", rgba);
    return out;
}

val encodeJp2Js(const val& rgba, unsigned width, unsigned height, double maxBytes)
{
    const std::vector<uint8_t> in = emscripten::convertJSArrayToNumberVector<uint8_t>(rgba);
    if (in.size() < static_cast<size_t>(width) * height * 4) return val::null();
    const std::vector<uint8_t> jp2 = encodeJp2(in.data(), width, height, static_cast<size_t>(maxBytes));
    if (jp2.empty()) return val::null();
    val out = val::global("Uint8Array").new_(jp2.size());
    out.call<void>("set", val(emscripten::typed_memory_view(jp2.size(), jp2.data())));
    return out;
}

class Receiver {
public:
    Receiver()
    {
        ensureApp();
        rx_ = std::make_unique<hamdrm::Receiver>(QString::fromLatin1(kRxDir));
        rx_->onFile = [this](const hamdrm::ReceivedFile& f) { deliver(f); };
        rx_->onStatus = [this](const QString& s) {
            if (!onStatus_.isUndefined()) onStatus_(val(s.toStdString()));
        };
        rx_->onProgress = [this](const hamdrm::RxProgress& p) {
            if (onProgress_.isUndefined()) return;
            val obj = val::object();
            obj.set("name", p.fileName.toStdString());
            obj.set("callsign", p.callsign.toStdString());
            obj.set("received", p.received);
            obj.set("total", p.total);
            val partial = val::global("Uint8Array").new_(p.partial.size());
            partial.call<void>("set", val(emscripten::typed_memory_view(
                p.partial.size(), reinterpret_cast<const uint8_t*>(p.partial.constData()))));
            obj.set("partial", partial);
            onProgress_(obj);
        };
    }

    void setCallbacks(val onFile, val onStatus)
    {
        onFile_ = std::move(onFile);
        onStatus_ = std::move(onStatus);
    }

    void push(const val& samples)
    {
        const std::vector<float> s = emscripten::convertJSArrayToNumberVector<float>(samples);
        rx_->push(s.data(), s.size());
    }

    void setProgressCallback(val onProgress) { onProgress_ = std::move(onProgress); }

    double snr() const { return rx_->snr(); }
    bool frameSync() const { return rx_->frameSync(); }

private:
    static constexpr const char* kRxDir = "/rx";

    void deliver(const hamdrm::ReceivedFile& f)
    {
        QFile file(f.savedPath);
        if (!file.open(QIODevice::ReadOnly)) return;
        const QByteArray bytes = file.readAll();
        file.close();
        file.remove();  // the app owns it now; keep the in-memory file system small

        val obj = val::object();
        obj.set("name", f.fileName.toStdString());
        obj.set("callsign", f.callsign.toStdString());
        val data = val::global("Uint8Array").new_(bytes.size());
        data.call<void>("set", val(emscripten::typed_memory_view(bytes.size(),
                                                                  reinterpret_cast<const uint8_t*>(bytes.constData()))));
        obj.set("data", data);
        if (!onFile_.isUndefined()) onFile_(obj);
    }

    std::unique_ptr<hamdrm::Receiver> rx_;
    val onFile_ = val::undefined();
    val onStatus_ = val::undefined();
    val onProgress_ = val::undefined();
};

}  // namespace

EMSCRIPTEN_BINDINGS(hamdrm)
{
    emscripten::function("encode", &encode);
    emscripten::function("decodeJp2", &decodeJp2Js);
    emscripten::function("encodeJp2", &encodeJp2Js);
    emscripten::constant("sampleRate", hamdrm::kAudioSampleRate);
    emscripten::class_<Receiver>("Receiver")
        .constructor<>()
        .function("setCallbacks", &Receiver::setCallbacks)
        .function("setProgressCallback", &Receiver::setProgressCallback)
        .function("push", &Receiver::push)
        .function("snr", &Receiver::snr)
        .function("frameSync", &Receiver::frameSync);
}
