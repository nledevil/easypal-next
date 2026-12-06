// End-to-end test of EasyPal's reliability features, entirely in memory:
//   1. BSR/FIX: send a file, wipe part of the audio so segments are lost, build a BSR from what
//      arrived, send it, read it back, send a FIX of only the missing segments, and check the
//      file is then complete and byte-identical.
//   2. Reed-Solomon (RS1-RS4): send coded, wipe part of the audio, check the file is rebuilt.
//   hamdrm-bsr-test <file>
#include <QCoreApplication>
#include <QFile>
#include <QFileInfo>
#include <QTemporaryDir>

#include <cmath>
#include <cstdio>
#include <set>

#include "hamdrm/modem.h"

namespace {

int failures = 0;
void check(bool ok, const char* what)
{
    std::printf("  %s %s\n", ok ? "ok  " : "FAIL", what);
    if (!ok) ++failures;
}

// Feeds int16 audio to the receiver, optionally silencing [cutFrom, cutTo) seconds, then 3 s of silence.
void play(hamdrm::Receiver& rx, const std::vector<int16_t>& pcm, double cutFrom = -1, double cutTo = -1)
{
    std::vector<float> buf(4800);
    for (size_t i = 0; i < pcm.size(); i += buf.size()) {
        const size_t n = std::min(buf.size(), pcm.size() - i);
        for (size_t k = 0; k < n; ++k) {
            const double t = double(i + k) / hamdrm::kAudioSampleRate;
            buf[k] = (t >= cutFrom && t < cutTo) ? 0.0f : pcm[i + k] / 32768.0f;
        }
        rx.push(buf.data(), n);
    }
    std::fill(buf.begin(), buf.end(), 0.0f);
    for (int i = 0; i < 30; ++i) rx.push(buf.data(), buf.size());
}

double seconds(const std::vector<int16_t>& pcm) { return double(pcm.size()) / hamdrm::kAudioSampleRate; }

}  // namespace

int main(int argc, char** argv)
{
    QCoreApplication app(argc, argv);
    if (argc < 2) { std::fprintf(stderr, "usage: %s <file>\n", argv[0]); return 2; }
    QFile in(argv[1]);
    if (!in.open(QIODevice::ReadOnly)) { std::fprintf(stderr, "cannot read %s\n", argv[1]); return 2; }
    const QByteArray original = in.readAll();
    const QString name = hamdrm::stampedFileName(QFileInfo(argv[1]).fileName());
    QTemporaryDir dir;

    hamdrm::TxParams params;
    params.callsign = "TEST1";

    // ---------------------------------------------------------------- BSR / FIX
    std::printf("BSR/FIX with %s (%lld bytes)\n", qPrintable(name), static_cast<long long>(original.size()));
    {
        unsigned tid = 0;
        const auto pcm = hamdrm::encodeFile(original, name, params, {}, &tid);
        check(tid != 0, "encodeFile reports a transport ID");

        hamdrm::Receiver rx(dir.path() + "/bsr");
        QByteArray got;
        std::vector<hamdrm::BsrRequest> bsrs;
        rx.onFile = [&](const hamdrm::ReceivedFile& f) {
            QFile file(f.savedPath);
            if (file.open(QIODevice::ReadOnly)) got = file.readAll();
        };
        rx.onBsr = [&](const hamdrm::BsrRequest& r) { bsrs.push_back(r); };

        const double len = seconds(pcm);
        play(rx, pcm, len * 0.40, len * 0.55);   // lose the middle of the file
        check(got.isEmpty(), "damaged transmission does not complete");

        const auto incomplete = rx.incompleteFiles();
        const hamdrm::IncompleteFile* mine = nullptr;
        for (const auto& f : incomplete) if (f.transportId == tid) mine = &f;
        check(mine != nullptr, "incompleteFiles() lists it");
        if (!mine) return 1;
        std::printf("       %s: %d of %d segments, mode %d/%d/%d\n", qPrintable(mine->fileName), mine->received,
                    mine->total, int(mine->mode.mode), int(mine->mode.qam), int(mine->mode.bandwidth));
        check(mine->received < mine->total, "some segments missing");
        check(mine->mode.mode == params.mode && mine->mode.qam == params.qam &&
                  mine->mode.bandwidth == params.bandwidth && mine->mode.interleave == params.interleave,
              "mode recovered from the transmission");

        const QByteArray bsrEasypal = rx.makeBsr(tid, true);
        const QByteArray bsrCompact = rx.makeBsr(tid, false);
        hamdrm::BsrRequest a, b;
        check(hamdrm::parseBsr(bsrEasypal, a) && hamdrm::parseBsr(bsrCompact, b), "both BSR formats parse");
        check(a.transportId == tid && a.segments == b.segments, "both formats give the same transport and segments");
        check(a.fileName == name, "EasyPal format names the file");
        check(a.hasMode && a.mode.mode == params.mode && a.mode.qam == params.qam && a.mode.bandwidth == params.bandwidth &&
                  a.mode.interleave == params.interleave && a.mode.protection == params.protection,
              "EasyPal format gives the mode the file arrived in");
        check(!b.hasMode, "compact format has no mode");
        {
            hamdrm::BsrRequest c;
            const QByteArray base = "123\nH_OK\n400\n5\n-99\nx.jp2\n";
            check(hamdrm::parseBsr(base + "20111", c) && c.hasMode && c.mode.mode == hamdrm::Mode::E &&
                      c.mode.bandwidth == hamdrm::Bandwidth::BW2300 && c.mode.protection == hamdrm::Protection::Normal &&
                      c.mode.qam == hamdrm::Qam::Qam16 && c.mode.interleave == hamdrm::Interleave::Short,
                  "mode code 20111: E, 2.3 kHz, normal protection, 16-QAM, short interleave");
            check(hamdrm::parseBsr(base + "30121", c) && !c.hasMode && c.segments == std::vector<int>{5},
                  "an out-of-range mode code is ignored, the request still read");
        }
        check(int(a.segments.size()) == mine->total - mine->received, "BSR lists exactly the missing segments");
        std::printf("       BSR asks for %zu segments (%lld bytes EasyPal format, %lld compact)\n", a.segments.size(),
                    static_cast<long long>(bsrEasypal.size()), static_cast<long long>(bsrCompact.size()));

        // Send the BSR over the air (bsr.bin) and read it back.
        const auto bsrPcm = hamdrm::encodeFile(bsrEasypal, "bsr.bin", mine->mode);
        if (qEnvironmentVariableIsSet("BSR_TRACE"))
            rx.onStatus = [](const QString& m) { std::printf("       status: %s\n", qPrintable(m)); };
        play(rx, bsrPcm);
        rx.onStatus = nullptr;
        check(bsrs.size() == 1 && bsrs[0].transportId == tid && bsrs[0].segments == a.segments,
              "BSR received over the air matches");
        std::printf("       BSR transmission: %.1f s\n", seconds(bsrPcm));

        // The FIX: the same file and name, only the missing segments.
        const auto fixPcm = hamdrm::encodeFile(original, name, params, a.segments);
        std::printf("       FIX transmission: %.1f s (full file %.1f s)\n", seconds(fixPcm), len);
        check(seconds(fixPcm) < len, "FIX is shorter than the full transmission");
        play(rx, fixPcm);
        check(got == original, "after the FIX the file is complete and byte-identical");
    }

    // A FIX in another mode (EasyPal's "BSR Mode User Select"): the BSR names the original's
    // segment size, and the FIX must cut the file the same way or the numbers mean other bytes.
    for (const bool sameSize : {false, true}) {
        unsigned tid = 0;
        const auto pcm = hamdrm::encodeFile(original, name, params, {}, &tid);
        hamdrm::Receiver rx(dir.path() + (sameSize ? "/xmode1" : "/xmode0"));
        QByteArray got;
        rx.onFile = [&](const hamdrm::ReceivedFile& f) {
            QFile file(f.savedPath);
            if (file.open(QIODevice::ReadOnly)) got = file.readAll();
        };
        const double len = seconds(pcm);
        play(rx, pcm, len * 0.40, len * 0.55);
        hamdrm::BsrRequest req;
        check(hamdrm::parseBsr(rx.makeBsr(tid, true), req) && req.segmentSize > 0, "BSR names the segment size");
        hamdrm::TxParams other;
        other.callsign = "TEST1";
        other.mode = hamdrm::Mode::E;
        other.qam = hamdrm::Qam::Qam4;
        other.bandwidth = hamdrm::Bandwidth::BW2300;
        other.interleave = hamdrm::Interleave::Long;
        other.segmentSize = sameSize ? req.segmentSize : 0;
        const auto fix = hamdrm::encodeFile(original, name, other, req.segments);
        play(rx, fix);
        if (sameSize)
            check(got == original, qPrintable(QString("FIX in E/4-QAM with the BSR's %1-byte segments completes a B/16-QAM file (%2 s)")
                                                  .arg(req.segmentSize).arg(seconds(fix), 0, 'f', 1)));
        else
            check(got != original, "FIX in another mode with its own segment size does not (why the size is needed)");
    }

    // ---------------------------------------------------------------- Reed-Solomon
    for (int rs = 1; rs <= 4; ++rs) {
        // Each level rebuilds the file from any 88%, 75%, 63% or 50% of its segments. The cut is a
        // share of the audio, which costs a larger share of segments (the gap falls in the body, and
        // the receiver needs time to resync after it): 38% of RS4's audio loses 52% of its segments,
        // past the limit. These cuts stay just inside it (measured with RS_CUT=<share>, which also
        // prints the segments received).
        const double lose[] = {0, 0.08, 0.18, 0.28, 0.32};
        params.reedSolomon = rs;
        const auto pcm = hamdrm::encodeFile(original, name, params);
        hamdrm::Receiver rx(dir.path() + QString("/rs%1").arg(rs));
        QByteArray got;
        QString gotName;
        rx.onFile = [&](const hamdrm::ReceivedFile& f) {
            QFile file(f.savedPath);
            if (file.open(QIODevice::ReadOnly)) got = file.readAll();
            gotName = f.fileName;
        };
        int lastRx = 0, lastTotal = 0;
        rx.onProgress = [&](const hamdrm::RxProgress& p) { lastRx = p.received; lastTotal = p.total; };
        const double len = seconds(pcm);
        double cut = qEnvironmentVariableIsSet("RS_NO_CUT") ? 0 : lose[rs];
        if (qEnvironmentVariableIsSet("RS_CUT")) cut = qEnvironmentVariable("RS_CUT").toDouble();
        play(rx, pcm, len * 0.3, len * (0.3 + cut));
        if (qEnvironmentVariableIsSet("RS_CUT")) std::printf("       last progress: %d of %d segments (%.0f%% missing)\n", lastRx, lastTotal, lastTotal ? 100.0 * (lastTotal - lastRx) / lastTotal : 0.0);
        std::printf("RS%d: %.1f s on air, %.0f%% of it silenced -> %s\n", rs, len, lose[rs] * 100,
                    got.isEmpty() ? "nothing" : qPrintable(gotName));
        if (got != original && !got.isEmpty()) {
            int firstDiff = 0;
            while (firstDiff < std::min(got.size(), original.size()) && got[firstDiff] == original[firstDiff]) ++firstDiff;
            std::printf("       got %lld bytes, expected %lld, first difference at byte %d\n",
                        static_cast<long long>(got.size()), static_cast<long long>(original.size()), firstDiff);
        }
        check(got == original, "file rebuilt byte-identical");
        check(gotName.endsWith('.' + QFileInfo(argv[1]).suffix()), "original extension restored");
    }

    // ---------------------------------------------------------------- RS lengths
    // File lengths that leave 0, 1, 5, 6, 7 and data-size-1 bytes in the last block, where the
    // coder's size arithmetic has edge cases. No damage: just check the length comes back exact.
    {
        const int dataSize[] = {0, 224, 192, 160, 128};
        int lengthFailures = 0, tried = 0;
        for (int rs = 1; rs <= 4; ++rs) {
            params.reedSolomon = rs;
            const int d = dataSize[rs];
            for (int rem : {0, 1, 5, 6, 7, d - 7, d - 6, d - 1}) {
                const int len = d * 20 + rem;
                const QByteArray part = original.left(len);
                if (part.size() != len) continue;
                ++tried;
                hamdrm::Receiver rx(dir.path() + QString("/len%1-%2").arg(rs).arg(rem));
                QByteArray got;
                rx.onFile = [&](const hamdrm::ReceivedFile& f) {
                    QFile file(f.savedPath);
                    if (file.open(QIODevice::ReadOnly)) got = file.readAll();
                };
                play(rx, hamdrm::encodeFile(part, name, params));
                if (got != part) {
                    ++lengthFailures;
                    std::printf("       RS%d, %d bytes: got %lld\n", rs, len, static_cast<long long>(got.size()));
                }
            }
        }
        std::printf("RS file lengths: %d tried\n", tried);
        check(lengthFailures == 0, "every length comes back exact");
    }

    std::printf(failures ? "%d FAILED\n" : "all passed\n", failures);
    return failures ? 1 : 0;
}
