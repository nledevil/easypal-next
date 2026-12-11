// Where QSSTV's modem output lands: TX samples and RX events.
#include "sinks.h"

#include <QFileInfo>
#include <cstdio>

#include "dispatcher.h"
#include "drm.h"
#include "synthes.h"

namespace hamdrm::detail {

static std::vector<int16_t> g_tx;
static std::function<void(const ReceivedFile&)> g_onFile;
static std::function<void(const QString&)> g_onStatus;
static std::function<bool(const HybridRequest&)> g_onHybrid;
static std::function<void(const QByteArray&)> g_onBsr;

std::vector<int16_t>& txCapture() { return g_tx; }

void setReceiveCallbacks(std::function<void(const ReceivedFile&)> file,
                         std::function<void(const QString&)> status,
                         std::function<bool(const HybridRequest&)> hybrid,
                         std::function<void(const QByteArray&)> bsr)
{
    g_onFile = std::move(file);
    g_onStatus = std::move(status);
    g_onHybrid = std::move(hybrid);
    g_onBsr = std::move(bsr);
}

bool requestHybridDownload(const HybridRequest& req)
{
    return g_onHybrid && g_onHybrid(req);
}

}  // namespace hamdrm::detail

using namespace hamdrm::detail;

void synthesizer::writeBuffer(quint32* buffer, int len)
{
    // Interleaved stereo int16 frames; both channels carry the same signal. Keep the left one.
    for (int i = 0; i < len; ++i) g_tx.push_back(static_cast<int16_t>(buffer[i] & 0xFFFF));
}

void dispatcher::customEvent(QEvent* e)
{
    auto* ev = static_cast<baseEvent*>(e);
    static const bool trace = qEnvironmentVariableIsSet("HAMDRM_DEBUG");
    if (trace) std::fprintf(stderr, "[event] type=%d %s\n", int(e->type()) - QEvent::User, qPrintable(ev->description));
    switch (static_cast<int>(e->type())) {
    case saveDRMImage: {
        QString path, info;
        static_cast<saveDRMImageEvent*>(ev)->getFilename(path);
        static_cast<saveDRMImageEvent*>(ev)->getInfo(info);
        if (g_onFile) g_onFile({hamdrm::safeFileName(QFileInfo(path).fileName()), path, drmCallsign});
        if (g_onStatus) g_onStatus("Saved " + path + " (" + info + ")");
        break;
    }
    case rxDRMStatus:
        if (g_onStatus) g_onStatus(static_cast<rxDRMStatusEvent*>(ev)->getStr());
        break;
    case displayMBox:
        if (g_onStatus) g_onStatus(static_cast<displayMBoxEvent*>(ev)->getStr());
        break;
    case displayText:
        if (g_onStatus) g_onStatus("Text: " + static_cast<displayTextEvent*>(ev)->getStr());
        break;
    case prepareFix:
        // A received bsr.bin: someone asks for segments they missed (QSSTV would offer a FIX).
        if (g_onStatus) g_onStatus("BSR request received");
        if (g_onBsr) g_onBsr(static_cast<prepareFixEvent*>(ev)->getData());
        break;
    default:
        break;
    }
    ev->setDone();
}
