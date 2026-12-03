// HamDRM modem: EasyPal-compatible digital SSTV / file transfer.
// Built from QSSTV's DRM code (GPL-3). This header is the only API the apps use,
// so the same core can serve the desktop app and a WebAssembly build.
#pragma once

#include <QByteArray>
#include <QString>
#include <cstdint>
#include <functional>
#include <vector>

namespace hamdrm {

constexpr int kAudioSampleRate = 48000;   // TX output and RX input rate (mono)

enum class Mode { A = 0, B = 1, E = 2 };
enum class Qam { Qam4 = 0, Qam16 = 1, Qam64 = 2 };
enum class Bandwidth { BW2300 = 0, BW2500 = 1 };     // DRM spectrum occupancy SO_0 / SO_1 (QSSTV labels 2.3 / 2.5 kHz)
enum class Interleave { Long = 0, Short = 1 };
enum class Protection { High = 0, Normal = 1 };

struct TxParams {
    Mode mode = Mode::B;
    Qam qam = Qam::Qam16;
    Bandwidth bandwidth = Bandwidth::BW2500;
    Interleave interleave = Interleave::Short;
    Protection protection = Protection::High;
    QString callsign = "N0CALL";
};

// Encode one file (picture or any binary) into a complete HamDRM transmission.
// Returns 48 kHz mono 16-bit samples ready to play into the radio.
std::vector<int16_t> encodeFile(const QByteArray& data, const QString& fileName, const TxParams& params);

struct ReceivedFile {
    QString fileName;      // name as sent
    QString savedPath;     // where the decoder wrote it
    QString callsign;      // sender, if decoded
};

// The file being received, reported each time more of it arrives.
struct RxProgress {
    QString fileName;      // empty until the header has been received
    QString callsign;      // sender, if decoded
    int received = 0;      // segments received
    int total = 0;         // segments in the file; 0 while unknown
    // The file's first bytes: every segment up to the first one still missing. Empty for
    // Reed-Solomon coded files (.rs1-.rs4), whose bytes are only usable once decoded; while
    // the name is still unknown that can't be told, so check the bytes (e.g. a JPEG 2000
    // signature) before using them. A JPEG 2000 picture can be shown from this at reduced quality.
    QByteArray partial;
};

// A hybrid-mode transmission carries encrypted FTP details instead of the file.
// The decoder decrypts them and asks the app to fetch the file (directly over FTP
// on desktop, or through the relay server in a browser).
struct HybridRequest {
    QString host;
    int port = 21;
    QString user;
    QString password;
    QString directory;     // remote directory, already including HybridFiles1
    QString remoteName;    // file to fetch
    QString localPath;     // where the decoder expects it to be saved
};

// Streaming receiver: push 48 kHz mono audio in, get completed files out.
class Receiver {
public:
    // Only one Receiver may exist at a time: QSSTV's receiver keeps global state.
    explicit Receiver(const QString& saveDir);
    ~Receiver();
    Receiver(const Receiver&) = delete;
    Receiver& operator=(const Receiver&) = delete;

    void push(const float* samples, size_t count);   // samples in -1..1
    double snr() const;
    bool frameSync() const;

    std::function<void(const ReceivedFile&)> onFile;
    std::function<void(const QString&)> onStatus;
    std::function<void(const RxProgress&)> onProgress;   // optional

    // Hybrid mode. Return true if the download was started, then call
    // hybridDownloadFinished() once it has been saved to request.localPath (or failed).
    // With no handler, hybrid files are ignored.
    std::function<bool(const HybridRequest&)> onHybridRequest;
    void hybridDownloadFinished(bool ok);
    // Hybrid is off by default, as in QSSTV/EasyPal.
    void setHybridEnabled(bool on);

private:
    void reportProgress();
    struct Impl;
    Impl* d;
};

}  // namespace hamdrm
