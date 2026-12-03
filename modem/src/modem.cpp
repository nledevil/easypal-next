// Glue between the public hamdrm API and QSSTV's DRM code.
#include "hamdrm/modem.h"

#include <QCoreApplication>
#include <QRegularExpression>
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
#include "sinks.h"
#include "sourcedecoder.h"

namespace hamdrm {

std::vector<int16_t> encodeFile(const QByteArray& data, const QString& fileName, const TxParams& p)
{
    drmTxParams params;
    params.robMode = static_cast<int>(p.mode);
    params.qam = static_cast<int>(p.qam);
    params.bandwith = static_cast<int>(p.bandwidth);
    params.interleaver = static_cast<int>(p.interleave);
    params.protection = static_cast<int>(p.protection);
    params.callsign = p.callsign;
    params.reedSolomon = 0;

    QFileInfo fi(fileName);
    QByteArray payload = data;  // QSSTV's encoder takes a non-const pointer

    detail::txCapture().clear();
    drmTransmitter tx;
    tx.init(&payload, fi.completeBaseName(), fi.suffix(), params);
    tx.start(true);  // runs synchronously until the whole transmission is generated
    return std::move(detail::txCapture());
}

// ---------------------------------------------------------------------------

struct Receiver::Impl {
    drmHilbertFilter iqFilter{RXSTRIPE};
    downsampleFilter decimator{DOWNSAMPLESIZE, true};   // same 48 -> 12 kHz filter QSSTV's sound input uses
    std::vector<short> block;                          // 48 kHz samples waiting for a full block
    float resampled[2 * DRMBUFSIZE];
    // Last progress reported, so onProgress fires only when something changed.
    unsigned int lastTransport = ~0u;
    int lastReceived = -1;
    int lastTotal = -1;
    QString lastName;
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
        [this](const HybridRequest& r) { return onHybridRequest && onHybridRequest(r); });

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
    detail::setReceiveCallbacks(nullptr, nullptr, nullptr);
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

    static const QRegularExpression coded(QStringLiteral("\\.rs[1-4]$|^bsr\\.bin$"),
                                          QRegularExpression::CaseInsensitiveOption);
    // Before the header arrives the name is unknown: pass the bytes on, the app can sniff them.
    const bool usable = !coded.match(p.fileName).hasMatch();
    if (usable) srcDecoder->currentProgress(p, true);
    RxProgress out;
    out.fileName = p.fileName;
    out.callsign = p.callsign;
    out.received = p.received;
    out.total = p.total;
    if (usable) out.partial = p.prefix;
    onProgress(out);
}

void Receiver::hybridDownloadFinished(bool ok)
{
    ftpFunctions::finishPendingDownload(ok, QString());
    QCoreApplication::sendPostedEvents(dispatcherPtr);
}

void Receiver::setHybridEnabled(bool on) { enableHybridRx = on; }

double Receiver::snr() const { return avgSNRAvailable ? avgSNR : 0.0; }
bool Receiver::frameSync() const { return FACAvailable; }

}  // namespace hamdrm
