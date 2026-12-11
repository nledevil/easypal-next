// JavaScript bindings for the hamdrm modem (Emscripten embind).
//
//   const m = await createHamdrm();
//   const pcm = m.encode(bytes, "photo.jpg", { mode: 1, qam: 1, bandwidth: 1, callsign: "N0CALL" }); // Int16Array @ 48 kHz
//   const rx = new m.Receiver();
//   rx.setCallbacks((file) => {...}, (status) => {...});   // file: { name, callsign, data: Uint8Array }
//   rx.setProgressCallback((p) => {...});   // p: { name, callsign, received, total, partial: Uint8Array }
//   rx.push(float32Samples48k);
//   rx.snr(); rx.frameSync();   // average SNR (dB), and whether a HamDRM signal is locked
//   rx.state();   // { timeSync, frameSync, fac: -1 untried / 0 CRC bad / 1 good, msc: -1 untried / 0 CRC bad / 1 good / 2 repeat }
//   const { pcm, transportId } = m.encodeTx(bytes, name, { ...opts, reedSolomon: 0-4, segments: [..] });
//       segments: only these body segments (a FIX after a BSR); reedSolomon: EasyPal's RS1-RS4
//   m.stampedFileName("photo.jp2")  // "yyMMddHHmmss-photo.jp2", as EasyPal names what it sends
//   rx.setBsrCallback((bsr) => {...});   // { transportId, segments: [..], segmentSize, fileName, callsign, mode (or null) }
//   rx.incompleteFiles();   // [{ transportId, name, callsign, received, total, mode: {mode, qam, ...} }]
//   rx.makeBsr(transportId, easypalFormat);   // bsr.bin bytes (Uint8Array) or null; send as "bsr.bin"
//   const img = m.decodeJp2(bytes);   // JPEG 2000 -> { width, height, data: Uint8ClampedArray RGBA } or null
//   const jp2 = m.encodeJp2(rgba, width, height, maxBytes);   // RGBA -> .jp2 bytes (Uint8Array), or null
// Hybrid mode (the file goes by FTP, the radio sends where to fetch it):
//   const name = m.hybridFileName("N0CALL", 1, "photo.jp2");   // "de_N0CALL-1-photo.jp2": upload under this
//   const { pcm } = m.encodeHybrid(name, { host, user, password, directory }, "N0CALL");
//   m.parseHybridAnnouncement(bytes);   // { host, port, user, password, directory } or null
//   rx.setHybridEnabled(true);
//   rx.setHybridCallback((req) => {...});   // { id, host, port, user, password, directory, remoteName }
//   rx.finishHybridDownload(req.id, bytesOrNull);   // then onFile fires with the downloaded file
//   rx.hybridDownloadFinished(bytesOrNull);   // older form: finishes the oldest download still open
//   m.safeFileName("../x.jpg")   // "x.jpg": what the receiver makes of a name from the air
//
// Run it in a Web Worker: push() does the DSP synchronously.

#include <emscripten/bind.h>
#include <emscripten/val.h>

#include <QAbstractEventDispatcher>
#include <QCoreApplication>
#include <QDir>
#include <QFile>

#include <map>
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

hamdrm::TxParams txParams(const val& opts)
{
    hamdrm::TxParams p;
    p.mode = static_cast<hamdrm::Mode>(intOr(opts, "mode", 1));
    p.qam = static_cast<hamdrm::Qam>(intOr(opts, "qam", 1));
    p.bandwidth = static_cast<hamdrm::Bandwidth>(intOr(opts, "bandwidth", 1));
    p.interleave = static_cast<hamdrm::Interleave>(intOr(opts, "interleave", 1));
    p.protection = static_cast<hamdrm::Protection>(intOr(opts, "protection", 0));
    p.reedSolomon = intOr(opts, "reedSolomon", 0);
    p.segmentSize = intOr(opts, "segmentSize", 0);
    if (!opts["callsign"].isUndefined()) p.callsign = QString::fromStdString(opts["callsign"].as<std::string>());
    return p;
}

template <typename T>
val toTypedArray(const char* type, const T* data, size_t n)
{
    val out = val::global(type).new_(n);
    out.call<void>("set", val(emscripten::typed_memory_view(n, data)));
    return out;
}

val modeObject(const hamdrm::TxParams& p)
{
    val mode = val::object();
    mode.set("mode", static_cast<int>(p.mode));
    mode.set("qam", static_cast<int>(p.qam));
    mode.set("bandwidth", static_cast<int>(p.bandwidth));
    mode.set("interleave", static_cast<int>(p.interleave));
    mode.set("protection", static_cast<int>(p.protection));
    return mode;
}

val encodeTx(const val& bytes, const std::string& fileName, const val& opts)
{
    ensureApp();
    const std::vector<uint8_t> in = emscripten::convertJSArrayToNumberVector<uint8_t>(bytes);
    std::vector<int> segments;
    if (!opts["segments"].isUndefined() && !opts["segments"].isNull())
        segments = emscripten::convertJSArrayToNumberVector<int>(opts["segments"]);
    const QByteArray data(reinterpret_cast<const char*>(in.data()), static_cast<qsizetype>(in.size()));
    unsigned transportId = 0;
    const std::vector<int16_t> pcm =
        hamdrm::encodeFile(data, QString::fromStdString(fileName), txParams(opts), segments, &transportId);
    val out = val::object();
    out.set("pcm", toTypedArray("Int16Array", pcm.data(), pcm.size()));  // copied out of wasm memory
    out.set("transportId", transportId);
    return out;
}

val encode(const val& bytes, const std::string& fileName, const val& opts)
{
    return encodeTx(bytes, fileName, opts)["pcm"];
}

std::string stampedFileName(const std::string& name)
{
    return hamdrm::stampedFileName(QString::fromStdString(name)).toStdString();
}

QString str(const val& obj, const char* key)
{
    val v = obj[key];
    return v.isUndefined() || v.isNull() ? QString() : QString::fromStdString(v.as<std::string>());
}

std::string safeFileName(const std::string& name)
{
    return hamdrm::safeFileName(QString::fromStdString(name)).toStdString();
}

std::string hybridFileName(const std::string& callsign, int count, const std::string& name)
{
    return hamdrm::hybridFileName(QString::fromStdString(callsign), count, QString::fromStdString(name)).toStdString();
}

val encodeHybrid(const std::string& name, const val& server, const std::string& callsign)
{
    ensureApp();
    hamdrm::HybridServer s{str(server, "host"), 21, str(server, "user"), str(server, "password"), str(server, "directory")};
    unsigned transportId = 0;
    const std::vector<int16_t> pcm =
        hamdrm::encodeHybrid(QString::fromStdString(name), s, QString::fromStdString(callsign), &transportId);
    val out = val::object();
    out.set("pcm", toTypedArray("Int16Array", pcm.data(), pcm.size()));
    out.set("transportId", transportId);
    return out;
}

val serverObject(const QString& host, int port, const QString& user, const QString& password, const QString& dir)
{
    val o = val::object();
    o.set("host", host.toStdString());
    o.set("port", port);
    o.set("user", user.toStdString());
    o.set("password", password.toStdString());
    o.set("directory", dir.toStdString());
    return o;
}

val parseHybridAnnouncement(const val& bytes)
{
    const std::vector<uint8_t> in = emscripten::convertJSArrayToNumberVector<uint8_t>(bytes);
    hamdrm::HybridServer s;
    if (!hamdrm::parseHybridAnnouncement(QByteArray(reinterpret_cast<const char*>(in.data()), in.size()), s))
        return val::null();
    return serverObject(s.host, s.port, s.user, s.password, s.directory);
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
        rx_->onBsr = [this](const hamdrm::BsrRequest& r) {
            if (onBsr_.isUndefined()) return;
            val o = val::object();
            o.set("transportId", r.transportId);
            o.set("segments", toTypedArray("Int32Array", r.segments.data(), r.segments.size()));
            o.set("fileName", r.fileName.toStdString());
            o.set("segmentSize", r.segmentSize);
            o.set("callsign", r.callsign.toStdString());
            o.set("mode", r.hasMode ? modeObject(r.mode) : val::null());
            onBsr_(o);
        };
        rx_->onHybridRequest = [this](const hamdrm::HybridRequest& r) {
            if (onHybrid_.isUndefined()) return false;
            hybridPaths_[r.id] = r.localPath;
            val o = serverObject(r.host, r.port, r.user, r.password, r.directory);
            o.set("id", r.id);
            o.set("remoteName", r.remoteName.toStdString());
            onHybrid_(o);   // the app downloads, then calls hybridDownloadFinished
            return true;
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
    void setBsrCallback(val onBsr) { onBsr_ = std::move(onBsr); }
    void setHybridCallback(val onHybrid) { onHybrid_ = std::move(onHybrid); }
    void setHybridEnabled(bool on) { rx_->setHybridEnabled(on); }

    // Download id (from the hybrid callback) is done. bytes: the file, or null if it failed.
    // Downloads can overlap, so each is saved under its own request's path.
    void finishHybridDownload(unsigned id, const val& bytes)
    {
        const auto it = hybridPaths_.find(id);
        if (it == hybridPaths_.end()) return;   // unknown or already finished
        const QString path = it->second;
        hybridPaths_.erase(it);
        bool ok = false;
        if (!bytes.isNull() && !bytes.isUndefined() && !path.isEmpty()) {
            const std::vector<uint8_t> in = emscripten::convertJSArrayToNumberVector<uint8_t>(bytes);
            QFile f(path);
            ok = f.open(QIODevice::WriteOnly) &&
                 f.write(reinterpret_cast<const char*>(in.data()), in.size()) == static_cast<qint64>(in.size());
        }
        rx_->hybridDownloadFinished(id, ok);
    }

    // The older form: finishes the oldest download still open.
    void hybridDownloadFinished(const val& bytes)
    {
        if (!hybridPaths_.empty()) finishHybridDownload(hybridPaths_.begin()->first, bytes);
    }

    val incompleteFiles()
    {
        val list = val::array();
        for (const hamdrm::IncompleteFile& f : rx_->incompleteFiles()) {
            val o = val::object();
            o.set("transportId", f.transportId);
            o.set("name", f.fileName.toStdString());
            o.set("callsign", f.callsign.toStdString());
            o.set("received", f.received);
            o.set("total", f.total);
            o.set("mode", modeObject(f.mode));
            list.call<void>("push", o);
        }
        return list;
    }

    val makeBsr(unsigned transportId, bool easypalFormat)
    {
        const QByteArray bsr = rx_->makeBsr(transportId, easypalFormat);
        if (bsr.isEmpty()) return val::null();
        return toTypedArray("Uint8Array", reinterpret_cast<const uint8_t*>(bsr.constData()), bsr.size());
    }

    double snr() const { return rx_->snr(); }
    bool frameSync() const { return rx_->frameSync(); }
    // {timeSync, frameSync, fac, msc}: the lock stages behind the page's IO/Time/Frame/FAC/MSC lamps.
    val state() const
    {
        const hamdrm::Receiver::State s = rx_->state();
        val o = val::object();
        o.set("timeSync", s.timeSync);
        o.set("frameSync", s.frameSync);
        o.set("fac", s.fac);
        o.set("msc", s.msc);
        return o;
    }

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
    val onBsr_ = val::undefined();
    val onHybrid_ = val::undefined();
    std::map<unsigned, QString> hybridPaths_;   // open hybrid downloads: id -> where to save
};

}  // namespace

EMSCRIPTEN_BINDINGS(hamdrm)
{
    emscripten::function("encode", &encode);
    emscripten::function("encodeTx", &encodeTx);
    emscripten::function("stampedFileName", &stampedFileName);
    emscripten::function("hybridFileName", &hybridFileName);
    emscripten::function("safeFileName", &safeFileName);
    emscripten::function("encodeHybrid", &encodeHybrid);
    emscripten::function("parseHybridAnnouncement", &parseHybridAnnouncement);
    emscripten::function("decodeJp2", &decodeJp2Js);
    emscripten::function("encodeJp2", &encodeJp2Js);
    emscripten::constant("sampleRate", hamdrm::kAudioSampleRate);
    emscripten::class_<Receiver>("Receiver")
        .constructor<>()
        .function("setCallbacks", &Receiver::setCallbacks)
        .function("setProgressCallback", &Receiver::setProgressCallback)
        .function("setBsrCallback", &Receiver::setBsrCallback)
        .function("setHybridCallback", &Receiver::setHybridCallback)
        .function("setHybridEnabled", &Receiver::setHybridEnabled)
        .function("hybridDownloadFinished", &Receiver::hybridDownloadFinished)
        .function("finishHybridDownload", &Receiver::finishHybridDownload)
        .function("incompleteFiles", &Receiver::incompleteFiles)
        .function("makeBsr", &Receiver::makeBsr)
        .function("push", &Receiver::push)
        .function("snr", &Receiver::snr)
        .function("frameSync", &Receiver::frameSync)
        .function("state", &Receiver::state);
}
