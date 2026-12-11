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
    // Reed-Solomon coding, as EasyPal's RS1-RS4: 0 = off. Adds spare data so the file can be
    // rebuilt with segments missing, sent as "<name>.rs1".."rs4" (the receiver restores the
    // real extension). Data per 255-byte block: RS1 224, RS2 192, RS3 160, RS4 128, so the
    // transmission grows by about 14%, 33%, 59% or 99%, and any ~88%, 75%, 63% or 50% of it is enough.
    int reedSolomon = 0;
    // For a FIX in another mode: cut the file into segments of this many bytes, the size the
    // BSR names (the original mode's), so the numbers it asks for are the same segments. 0: the
    // mode's own size.
    int segmentSize = 0;
};

// Encode one file (picture or any binary) into a complete HamDRM transmission.
// Returns 48 kHz mono 16-bit samples ready to play into the radio.
//
// onlySegments: for a FIX (a re-send after a BSR), the body segment numbers to send; empty
// sends everything. Re-send under the same file name and settings: the receiver matches
// segments by transport ID, which is a hash of the name.
// transportId: if given, receives the transmission's transport ID (what a BSR refers to).
std::vector<int16_t> encodeFile(const QByteArray& data, const QString& fileName, const TxParams& params,
                                const std::vector<int>& onlySegments = {}, unsigned* transportId = nullptr);

// EasyPal and QSSTV put a UTC timestamp in front of every name they send ("150404195354-photo.jp2").
// Transport IDs come from the name, so without it two stations sending "photo.jp2" would collide,
// and a receiver would ignore the second as already received. Returns "yyMMddHHmmss-<fileName>".
QString stampedFileName(const QString& fileName);

// A BSR ("bad segment report") asks the sender to re-send missing segments. It travels as a
// small file named bsr.bin; send it with encodeFile(bsr, "bsr.bin", params).
struct BsrRequest {
    unsigned transportId = 0;      // transmission it refers to
    std::vector<int> segments;     // body segments wanted
    int segmentSize = 0;           // the file's body segment size in bytes, as received
    QString fileName;              // EasyPal-format BSRs name the file (may be empty)
    QString callsign;              // who sent the BSR, if decoded
    // EasyPal-format BSRs end with the mode the file was received in, 5 digits: mode (A0 B1 E2),
    // bandwidth (2.3 kHz 0, 2.5 kHz 1), protection (high 0, normal 1), QAM (4 0, 16 1, 64 2),
    // interleave (long 0, short 1). EasyPal's "BSR Mode Automatic" sends the FIX in this mode.
    bool hasMode = false;
    TxParams mode;                 // valid when hasMode (callsign and reedSolomon unset)
};
// Parses a received bsr.bin. Returns false if it isn't one, or if it names segments outside the
// protocol's range (0-32767) or more than kMaxBsrSegments of them: it comes off the air.
bool parseBsr(const QByteArray& bsr, BsrRequest& out);
inline constexpr int kMaxBsrSegment = 32767;    // MOT segment numbers are 15 bits
inline constexpr int kMaxBsrSegments = 32768;

// A file name received over the air, reduced to a plain name that is safe to put in a
// directory: only the part after the last / or \, no control characters, no ':', not "." or
// "..", at most 200 characters (the extension kept). The receiver saves files under this name.
QString safeFileName(const QString& name);

// Hybrid mode (EasyPal's): the picture goes to an FTP server, and the radio sends only a short
// announcement, a file named "de_<call>-<n>-<name>" whose body is the server's details,
// scrambled with EasyPal's fixed key (it hides them from casual view; it is not security).
// Receivers decode the announcement, fetch "<name as sent>" from <directory>/HybridFiles1 on
// that server, and show it. Any EasyPal, QSSTV or EasyPal Next station can fetch it.
struct HybridServer {
    QString host;
    int port = 21;         // EasyPal and QSSTV always use 21; the port is not sent
    QString user;
    QString password;
    QString directory;     // under the login's home; files go in <directory>/HybridFiles1
};
inline const char* kHybridFilesDirectory = "HybridFiles1";
// "de_<callsign>-<count>-<fileName>": the name to upload under and to announce.
QString hybridFileName(const QString& callsign, int count, const QString& fileName);
bool isHybridFileName(const QString& fileName);
QByteArray hybridAnnouncement(const HybridServer& server);
bool parseHybridAnnouncement(const QByteArray& body, HybridServer& out);
// Hybrid announcements always go out in mode E, 4-QAM, long interleave, high protection.
TxParams hybridTxParams(const QString& callsign);
// The over-the-air part of a hybrid send: upload the file as hybridName first.
std::vector<int16_t> encodeHybrid(const QString& hybridName, const HybridServer& server, const QString& callsign,
                                  unsigned* transportId = nullptr);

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
    unsigned id = 0;       // pass to hybridDownloadFinished(id, ok): downloads may overlap
};

// A file this receiver has only part of: something to send a BSR for.
struct IncompleteFile {
    unsigned transportId = 0;
    QString fileName;
    QString callsign;
    int received = 0;      // segments
    int total = 0;
    TxParams mode;         // how it was sent; a BSR should go back the same way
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
    // The receiver's lock stages, as QSSTV's DRM status panel (and EasyPal's lamps) show them.
    struct State {
        bool timeSync = false;    // a HamDRM symbol timing and mode found
        bool frameSync = false;   // frame start found
        int fac = -1;             // last FAC block: -1 not tried yet, 0 CRC failed, 1 good
        int msc = -1;             // last MSC packet: -1 none since time sync, 0 CRC failed, 1 good, 2 good but a repeat
    };
    State state() const;

    std::function<void(const ReceivedFile&)> onFile;
    std::function<void(const QString&)> onStatus;
    std::function<void(const RxProgress&)> onProgress;   // optional
    // A BSR addressed to whoever sent the file it names (check transportId against what you sent).
    std::function<void(const BsrRequest&)> onBsr;

    // Files received in part, newest last.
    std::vector<IncompleteFile> incompleteFiles();
    // The bsr.bin asking for the missing segments of one of them. easypalFormat adds the file
    // name and mode, as EasyPal does; false gives QSSTV's older compact list. Empty if nothing
    // is missing or the transport is unknown.
    QByteArray makeBsr(unsigned transportId, bool easypalFormat = true);

    // Hybrid mode. Return true if the download was started, then call
    // hybridDownloadFinished(request.id, ok) once it has been saved to request.localPath (or
    // failed). A second announcement can arrive before the first download ends, so each request
    // is finished by its id. With no handler, hybrid files are ignored.
    std::function<bool(const HybridRequest&)> onHybridRequest;
    void hybridDownloadFinished(unsigned id, bool ok);
    void hybridDownloadFinished(bool ok);   // finishes the oldest download still open
    // Hybrid is off by default, as in QSSTV/EasyPal.
    void setHybridEnabled(bool on);

private:
    void reportProgress();
    struct Impl;
    Impl* d;
};

}  // namespace hamdrm
