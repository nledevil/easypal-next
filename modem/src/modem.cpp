// Glue between the public hamdrm API and QSSTV's DRM code.
#include "hamdrm/modem.h"

#include <QCoreApplication>
#include <QRegularExpression>
#include <QDateTime>
#include <QDir>
#include <QFileInfo>
#include <algorithm>
#include <cstdio>

#include "dispatcher.h"

#include "appdefs.h"
#include "configparams.h"
#include "demodulator.h"
#include "drm.h"
#include "drmparams.h"
#include "drmtransmitter.h"
#include "downsamplefilter.h"
#include "filters.h"
#include "ftpfunctions.h"
#include "hybridcrypt.h"
#include "reedsolomoncoder.h"
#include "rxpath.h"
#include "sinks.h"
#include "sourcedecoder.h"

namespace hamdrm {

std::vector<int16_t> encodeFile(const QByteArray& data, const QString& fileName, const TxParams& p,
                                const std::vector<int>& onlySegments, unsigned* transportId)
{
    drmTxParams params;
    params.robMode = static_cast<int>(p.mode);
    params.qam = static_cast<int>(p.qam);
    params.bandwith = static_cast<int>(p.bandwidth);
    params.interleaver = static_cast<int>(p.interleave);
    params.protection = static_cast<int>(p.protection);
    params.callsign = p.callsign;
    params.reedSolomon = (p.reedSolomon >= RST1 && p.reedSolomon <= RST4) ? p.reedSolomon : RSTNONE;

    QFileInfo fi(fileName);
    QByteArray payload = data;  // QSSTV's encoder takes a non-const pointer
    QString base = fi.completeBaseName();
    QString format = fi.suffix();
    if (params.reedSolomon != RSTNONE) {
        // As QSSTV's drmTx::initDRMImage: the real extension goes inside the coded data,
        // and the file is sent as <name>.rsN.
        reedSolomonCoder rs;
        rs.encode(payload, format, static_cast<eRSType>(params.reedSolomon));
        format = rsTypeStr[params.reedSolomon];
    }

    // QSSTV's MOT encoder sends only the segments in fixBlockList (all if it is empty).
    fixSegmentSize = std::max(0, p.segmentSize);
    fixBlockList.clear();
    for (int seg : onlySegments)
        if (seg >= 0 && seg < 65536) fixBlockList.append(static_cast<unsigned short>(seg));

    detail::txCapture().clear();
    drmTransmitter tx;
    tx.init(&payload, base, format, params);
    tx.start(true);  // runs synchronously until the whole transmission is generated
    fixBlockList.clear();
    fixSegmentSize = 0;
    if (transportId) *transportId = txTransportID;
    return std::move(detail::txCapture());
}

QString stampedFileName(const QString& fileName)
{
    return QDateTime::currentDateTimeUtc().toString(QStringLiteral("yyMMddHHmmss")) + '-' + fileName;
}

QString hybridFileName(const QString& callsign, int count, const QString& fileName)
{
    // As QSSTV's drmTx::getTxFileName with hybrid on.
    return QStringLiteral("de_%1-%2-%3").arg(callsign).arg(count).arg(fileName);
}

bool isHybridFileName(const QString& fileName)
{
    // QSSTV's sourceDecoder::saveImage test.
    return fileName.startsWith(QLatin1String("de_")) || fileName.startsWith(QLatin1String(".de"));
}

QByteArray hybridAnnouncement(const HybridServer& server)
{
    // hybridCrypt reads the FTP details from QSSTV's settings globals.
    const QString host = hybridFtpRemoteHost, user = hybridFtpLogin, pass = hybridFtpPassword,
                  dir = hybridFtpRemoteDirectory;
    hybridFtpRemoteHost = server.host;
    hybridFtpLogin = server.user;
    hybridFtpPassword = server.password;
    hybridFtpRemoteDirectory = server.directory;
    QByteArray body;
    hybridCrypt().enCrypt(&body);
    hybridFtpRemoteHost = host; hybridFtpLogin = user; hybridFtpPassword = pass; hybridFtpRemoteDirectory = dir;
    return body;
}

bool parseHybridAnnouncement(const QByteArray& body, HybridServer& out)
{
    QByteArray b = body;
    hybridCrypt hc;
    if (!body.endsWith("\r\n") || !hc.deCrypt(&b)) return false;
    // Anything decrypts to something; only accept a host name and printable fields.
    static const QRegularExpression hostRe(QStringLiteral("^[A-Za-z0-9][A-Za-z0-9.-]*$"));
    const auto printable = [](const QString& t) {
        return std::all_of(t.begin(), t.end(), [](QChar c) { return c.unicode() >= 0x20 && c.unicode() < 0x7f; });
    };
    if (!hostRe.match(hc.host()).hasMatch() || !printable(hc.user()) || !printable(hc.passwd()) || !printable(hc.dir()))
        return false;
    out.host = hc.host();
    out.port = hc.port();
    out.user = hc.user();
    out.password = hc.passwd();
    out.directory = hc.dir();
    return true;
}

TxParams hybridTxParams(const QString& callsign)
{
    // QSSTV's drmTx::initDRMImage, hybrid branch.
    TxParams p;
    p.mode = Mode::E;
    p.qam = Qam::Qam4;
    p.bandwidth = Bandwidth::BW2500;
    p.interleave = Interleave::Long;
    p.protection = Protection::High;
    p.callsign = callsign;
    return p;
}

std::vector<int16_t> encodeHybrid(const QString& hybridName, const HybridServer& server, const QString& callsign,
                                  unsigned* transportId)
{
    return encodeFile(hybridAnnouncement(server), hybridName, hybridTxParams(callsign), {}, transportId);
}

QString safeFileName(const QString& name)
{
    QString base = name.mid(std::max(name.lastIndexOf(QLatin1Char('/')), name.lastIndexOf(QLatin1Char('\\'))) + 1);
    QString out;
    out.reserve(base.size());
    for (const QChar c : base) {
        const char16_t u = c.unicode();
        if (u < 0x20 || u == 0x7f || (u >= 0x80 && u < 0xa0)) continue;   // control characters
        out += u == ':' ? QChar('_') : c;                                  // a Windows drive or stream
    }
    out = out.trimmed();
    if (std::all_of(out.begin(), out.end(), [](QChar c) { return c == '.' || c == ' '; })) return QStringLiteral("unnamed");
    constexpr int kMax = 200;
    if (out.size() > kMax) {
        const int dot = out.lastIndexOf('.');
        const QString ext = dot > 0 && out.size() - dot <= 16 ? out.mid(dot) : QString();
        out = out.left(kMax - ext.size()) + ext;
    }
    return out;
}

namespace detail {
// QSSTV joins the received name to the receive directory as rxDRMImagesPath + "/" + name;
// shim/rxpath.h routes those joins here (see there), so a name from the air stays inside it.
QString operator+(RxDirSep dir, const QString& name)
{
    return rxDRMImagesPath + QLatin1String(dir.sep) + safeFileName(name);
}
}  // namespace detail

bool parseBsr(const QByteArray& bsr, BsrRequest& out)
{
    // Same format QSSTV's drmTx::processFIX reads: transport ID, "H_OK", segment size, then the
    // missing segments one per line, where -1 means "and every segment up to the next number",
    // ended by -99. EasyPal's format then has the file name and a 5-digit mode code.
    QString text = QString::fromLatin1(bsr);
    text.remove('\r');
    const QStringList lines = text.split('\n', Qt::SkipEmptyParts);
    if (lines.size() < 4 || lines.at(1).trimmed() != QLatin1String("H_OK")) return false;
    bool ok = false;
    out = BsrRequest();
    out.transportId = lines.at(0).trimmed().toUInt(&ok);
    if (!ok) return false;
    // The segment size travels in 13 bits.
    out.segmentSize = std::clamp(lines.at(2).trimmed().toInt(), 0, 8191);
    // It comes off the air: only segment numbers the protocol can carry, each at most once and in
    // order (a range is expanded only upwards), so the list can't grow past kMaxBsrSegments.
    const auto inRange = [](int v) { return v >= 0 && v <= kMaxBsrSegment; };
    int next = lines.at(3).trimmed().toInt(&ok);
    if (!ok || !inRange(next)) return false;
    out.segments.push_back(next++);
    bool series = false;
    int i = 4;
    for (; i < lines.size(); ++i) {
        const int v = lines.at(i).trimmed().toInt(&ok);
        if (!ok) return false;
        if (v == -99) { ++i; break; }
        if (v == -1) { series = true; continue; }
        if (!inRange(v) || v < next) return false;
        if (series) {
            for (int j = next; j < v; ++j) out.segments.push_back(j);
            series = false;
        }
        out.segments.push_back(v);
        next = v + 1;
        if (static_cast<int>(out.segments.size()) > kMaxBsrSegments) return false;
    }
    if (i < lines.size()) out.fileName = safeFileName(lines.at(i++).trimmed());
    if (i < lines.size()) {
        const QString code = lines.at(i).trimmed();
        static const int limits[5] = {2, 1, 1, 2, 1};
        bool valid = code.size() == 5;
        int d[5] = {};
        for (int k = 0; valid && k < 5; ++k) {
            d[k] = code.at(k).digitValue();
            valid = d[k] >= 0 && d[k] <= limits[k];
        }
        if (valid) {
            out.hasMode = true;
            out.mode.mode = static_cast<Mode>(d[0]);
            out.mode.bandwidth = static_cast<Bandwidth>(d[1]);
            out.mode.protection = static_cast<Protection>(d[2]);
            out.mode.qam = static_cast<Qam>(d[3]);
            out.mode.interleave = static_cast<Interleave>(d[4]);
        }
    }
    return true;
}

static TxParams fromDrmParams(const drmTxParams& d)
{
    TxParams t;
    t.mode = static_cast<Mode>(std::clamp(d.robMode, 0, 2));
    t.qam = static_cast<Qam>(std::clamp(d.qam, 0, 2));
    t.bandwidth = static_cast<Bandwidth>(std::clamp(d.bandwith, 0, 1));
    t.interleave = static_cast<Interleave>(std::clamp(d.interleaver, 0, 1));
    t.protection = static_cast<Protection>(std::clamp(d.protection, 0, 1));
    return t;
}

// ---------------------------------------------------------------------------

struct Receiver::Impl {
    drmHilbertFilter iqFilter{RXSTRIPE};
    downsampleFilter decimator{DOWNSAMPLESIZE, true};   // same 48 -> 12 kHz filter QSSTV's sound input uses
    std::vector<short> block;                          // 48 kHz samples waiting for a full block
    // An MSC packet has been decoded (checksum good or not) since time sync was found. QSSTV's
    // msc_valid reads INVALID both before the first packet and after a failed one; this tells
    // state() which, so the MSC lamp doesn't show a failure while it is only waiting.
    bool mscTried = false;
    float resampled[2 * DRMBUFSIZE];
    // Last progress reported, so onProgress fires only when something changed.
    unsigned int lastTransport = ~0u;
    int lastReceived = -1;
    int lastTotal = -1;
    QString lastName;
    QByteArray lastBsr;          // last BSR passed on, to drop a duplicate
    qint64 lastBsrAt = 0;
};

static Receiver* activeReceiver = nullptr;
static const bool debugTrace = qEnvironmentVariableIsSet("HAMDRM_DEBUG");

Receiver::Receiver(const QString& saveDir) : d(new Impl)
{
    Q_ASSERT_X(!activeReceiver, "hamdrm::Receiver", "QSSTV's receiver uses global state: only one Receiver at a time");
    activeReceiver = this;
    QDir().mkpath(saveDir);
    rxDRMImagesPath = saveDir;

    detail::setReceiveCallbacks(
        [this](const ReceivedFile& f) { if (onFile) onFile(f); },
        [this](const QString& s) { if (onStatus) onStatus(s); },
        [this](const HybridRequest& r) { return onHybridRequest && onHybridRequest(r); },
        [this](const QByteArray& bsr) {
            // QSSTV can complete bsr.bin twice from one transmission (it drops bsr.bin transport
            // records, then rebuilds one from the repeats): pass on each distinct request once.
            const qint64 now = QDateTime::currentMSecsSinceEpoch();
            if (bsr == d->lastBsr && now - d->lastBsrAt < 60000) return;
            d->lastBsr = bsr;
            d->lastBsrAt = now;
            BsrRequest req;
            if (!parseBsr(bsr, req)) {
                if (onStatus) onStatus("Received a BSR that could not be read");
                return;
            }
            req.callsign = callsignValid ? drmCallsign : QString();
            if (onBsr) onBsr(req);
        });

    // Same start-up sequence as QSSTV's drmRx::init().
    srcDecoder = new sourceDecoder;
    demodulatorPtr = new demodulator;
    avgSNR = 0;
    avgSNRAvailable = false;
    demodulatorPtr->init();
    initGetmode(DRMBUFSIZE / 4);
    samplerate_offset_estimation = 0.0;
    runstate = RUN_STATE_POWER_ON;
    channel_decoding();
    runstate = RUN_STATE_INIT;
    channel_decoding();
    runstate = RUN_STATE_NORMAL;
    srcDecoder->init();
}

Receiver::~Receiver()
{
    detail::setReceiveCallbacks(nullptr, nullptr, nullptr, nullptr);
    delete srcDecoder;
    srcDecoder = nullptr;
    delete demodulatorPtr;
    demodulatorPtr = nullptr;
    activeReceiver = nullptr;
    delete d;
}

void Receiver::push(const float* samples, size_t count)
{
    for (size_t i = 0; i < count; ++i) {
        const float v = std::clamp(samples[i], -1.0f, 1.0f);
        d->block.push_back(static_cast<short>(v * 32767.0f));
        if (d->block.size() < DOWNSAMPLESIZE) continue;

        // Same steps as QSSTV's soundBase capture + drmRx::run(), minus the GUI events.
        d->decimator.downSample4(d->block.data());
        d->block.clear();
        float snrNow = WMERFAC < 0 ? 0 : WMERFAC;
        if (avgSNRAvailable) avgSNR = 0.95f * avgSNR + 0.05f * snrNow;
        if (input_samples_buffer_request == 0) demodulatorPtr->demodulate(d->resampled, 0);
        d->iqFilter.process(d->decimator.filteredDataPtr(), d->resampled, RXSTRIPE);
        demodulatorPtr->demodulate(d->resampled, RXSTRIPE);
        // channel_decoding() sets this to 1 when it hands an MSC packet to the source decoder,
        // and clears it at the start of its next run.
        if (!demodulatorPtr->isTimeSync()) d->mscTried = false;
        else if (channel_decoded_data_buffer_data_valid == 1) d->mscTried = true;
        if (debugTrace) {
            static int n = 0;
            if (++n % 12 == 0)  // about once a second
                std::fprintf(stderr, "[rx %5.1fs] mode=%d occ=%d facAvail=%d fac_valid=%d WMER=%.1f req=%d\n",
                             n * DOWNSAMPLESIZE / 48000.0, robustness_mode, spectrum_occupancy, (int)FACAvailable,
                             fac_valid, WMERFAC, input_samples_buffer_request);
        }
    }
    // Deliver the events QSSTV's decoder posted (status, saved files).
    QCoreApplication::sendPostedEvents(dispatcherPtr);
    if (onProgress) reportProgress();
}

void Receiver::reportProgress()
{
    sourceDecoder::rxProgress p;
    if (!srcDecoder->currentProgress(p, false) || p.done) return;
    if (p.transportID == d->lastTransport && p.received == d->lastReceived && p.total == d->lastTotal &&
        p.fileName == d->lastName)
        return;
    d->lastTransport = p.transportID;
    d->lastReceived = p.received;
    d->lastTotal = p.total;
    d->lastName = p.fileName;

    static const QRegularExpression coded(QStringLiteral("\\.rs[1-4]$|^bsr\\.bin$|^de_|^\\.de"),
                                          QRegularExpression::CaseInsensitiveOption);
    // Before the header arrives the name is unknown: pass the bytes on, the app can sniff them.
    const bool usable = !coded.match(p.fileName).hasMatch();
    if (usable) srcDecoder->currentProgress(p, true);
    RxProgress out;
    out.fileName = p.fileName.isEmpty() ? QString() : safeFileName(p.fileName);
    out.callsign = p.callsign;
    out.received = p.received;
    out.total = p.total;
    if (usable) out.partial = p.prefix;
    onProgress(out);
}

std::vector<IncompleteFile> Receiver::incompleteFiles()
{
    std::vector<IncompleteFile> out;
    for (const bsrBlock& b : *srcDecoder->getBSR()) {
        const transportBlock* tb = b.tbPtr;
        IncompleteFile f;
        f.transportId = tb->transportID;
        f.fileName = tb->fileName.isEmpty() ? QString() : safeFileName(tb->fileName);
        f.callsign = tb->callsign;
        f.received = tb->segmentsReceived;
        f.total = tb->totalSegments;
        f.mode = fromDrmParams(modeToParams(tb->modeCode));
        // modeToParams leaves the interleaver out; it is the code's last digit (0 long, 1 short).
        f.mode.interleave = static_cast<Interleave>(std::clamp(static_cast<int>(tb->modeCode % 10), 0, 1));
        out.push_back(f);
    }
    return out;
}

QByteArray Receiver::makeBsr(unsigned transportId, bool easypalFormat)
{
    for (const bsrBlock& b : *srcDecoder->getBSR()) {
        if (b.tbPtr->transportID != transportId) continue;
        if (!srcDecoder->storeBSR(b.tbPtr, !easypalFormat)) return {};
        return b.tbPtr->baBSR;
    }
    return {};
}

void Receiver::hybridDownloadFinished(unsigned id, bool ok)
{
    ftpFunctions::finishPendingDownload(id, ok);
    QCoreApplication::sendPostedEvents(dispatcherPtr);
}

void Receiver::hybridDownloadFinished(bool ok)
{
    hybridDownloadFinished(ftpFunctions::oldestPendingDownload(), ok);
}

void Receiver::setHybridEnabled(bool on) { enableHybridRx = on; }

double Receiver::snr() const { return avgSNRAvailable ? avgSNR : 0.0; }
bool Receiver::frameSync() const { return FACAvailable; }

// Read-only: QSSTV's demodulator flags and its fac_valid / msc_valid globals, which its status
// panel (drmstatusframe.cpp) polls the same way.
Receiver::State Receiver::state() const
{
    State s;
    s.timeSync = demodulatorPtr->isTimeSync();
    s.frameSync = demodulatorPtr->isFrameSync();
    s.fac = fac_valid;
    s.msc = d->mscTried ? static_cast<int>(msc_valid) : -1;   // INVALID 0, VALID 1, ALREADYRECEIVED 2
    return s;
}

}  // namespace hamdrm
