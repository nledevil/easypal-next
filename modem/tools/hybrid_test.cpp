// Hybrid mode, in memory: the announcement round-trips, and a receiver that hears one asks for
// the right file on the right server, then delivers what the app downloaded.
//   hamdrm-hybrid-test <file>
#include <QCoreApplication>
#include <QFile>
#include <QFileInfo>
#include <QTemporaryDir>

#include <cstdio>

#include "hamdrm/modem.h"

namespace {

int failures = 0;
void check(bool ok, const char* what)
{
    std::printf("  %s %s\n", ok ? "ok  " : "FAIL", what);
    if (!ok) ++failures;
}

void play(hamdrm::Receiver& rx, const std::vector<int16_t>& pcm)
{
    std::vector<float> buf(4800);
    for (size_t i = 0; i < pcm.size(); i += buf.size()) {
        const size_t n = std::min(buf.size(), pcm.size() - i);
        for (size_t k = 0; k < n; ++k) buf[k] = pcm[i + k] / 32768.0f;
        rx.push(buf.data(), n);
    }
    std::fill(buf.begin(), buf.end(), 0.0f);
    for (int i = 0; i < 30; ++i) rx.push(buf.data(), buf.size());
}

bool same(const hamdrm::HybridServer& a, const hamdrm::HybridServer& b)
{
    return a.host == b.host && a.user == b.user && a.password == b.password && a.directory == b.directory;
}

}  // namespace

int main(int argc, char** argv)
{
    QCoreApplication app(argc, argv);
    std::setvbuf(stdout, nullptr, _IONBF, 0);
    if (argc < 2) { std::fprintf(stderr, "usage: %s <file>\n", argv[0]); return 2; }
    QFile in(argv[1]);
    if (!in.open(QIODevice::ReadOnly)) { std::fprintf(stderr, "cannot read %s\n", argv[1]); return 2; }
    const QByteArray picture = in.readAll();
    QTemporaryDir dir;

    std::printf("Announcement\n");
    const hamdrm::HybridServer servers[] = {
        {"ftp.example.org", 21, "hybrid", "s3cret", "users/n0call"},
        {"192.168.1.20", 21, "a", "b", ""},
        {"files.example.net", 21, "user.name", "p@ss w0rd!", "x"},
    };
    for (const auto& s : servers) {
        hamdrm::HybridServer back;
        const QByteArray body = hamdrm::hybridAnnouncement(s);
        const bool ok = hamdrm::parseHybridAnnouncement(body, back) && same(s, back);
        std::printf("       %s: %lld bytes\n", qPrintable(s.host), static_cast<long long>(body.size()));
        check(ok, "decodes to the same server, login and directory");
        check(!body.contains(s.host.toLatin1()), "host name is not readable in the body");
    }
    hamdrm::HybridServer junk;
    int accepted = 0;
    for (int seed = 1; seed <= 200; ++seed) {   // random bodies of announcement-like lengths
        QByteArray r;
        quint32 x = seed * 2654435761u;
        for (int i = 0; i < 80 + seed % 100 * 2; ++i) { x = x * 1103515245u + 12345u; r.append(char(x >> 24)); }
        r.append("\r\n");
        accepted += hamdrm::parseHybridAnnouncement(r, junk);
    }
    std::printf("       random data accepted: %d of 200\n", accepted);
    check(accepted == 0, "rejects other data");

    const QString name = hamdrm::hybridFileName("N0CALL", 3, QFileInfo(argv[1]).fileName());
    check(name.startsWith("de_N0CALL-3-") && hamdrm::isHybridFileName(name), "hybrid file name");
    check(!hamdrm::isHybridFileName("150404195354-BBC-Test.jp2"), "ordinary names are not hybrid");

    std::printf("Over the air\n");
    const hamdrm::HybridServer server = servers[0];
    unsigned tid = 0;
    const auto pcm = hamdrm::encodeHybrid(name, server, "N0CALL", &tid);
    std::printf("       announcement: %.1f s on air (mode E, 4-QAM)\n", double(pcm.size()) / hamdrm::kAudioSampleRate);

    for (bool enabled : {false, true}) {
        hamdrm::Receiver rx(dir.path() + (enabled ? "/on" : "/off"));
        rx.setHybridEnabled(enabled);
        std::vector<hamdrm::HybridRequest> requests;
        std::vector<hamdrm::ReceivedFile> files;
        QByteArray got;
        rx.onHybridRequest = [&](const hamdrm::HybridRequest& r) { requests.push_back(r); return true; };
        rx.onFile = [&](const hamdrm::ReceivedFile& f) {
            files.push_back(f);
            QFile file(f.savedPath);
            if (file.open(QIODevice::ReadOnly)) got = file.readAll();
        };
        play(rx, pcm);
        if (!enabled) {
            check(requests.empty() && files.empty(), "hybrid off: announcement ignored");
            continue;
        }
        check(requests.size() == 1, "hybrid on: one download request");
        if (requests.empty()) break;
        const auto& r = requests[0];
        std::printf("       asks for %s from %s:%d in %s as %s\n", qPrintable(r.remoteName), qPrintable(r.host), r.port,
                    qPrintable(r.directory), qPrintable(r.user));
        check(r.host == server.host && r.user == server.user && r.password == server.password, "right server and login");
        check(r.directory == server.directory + "/" + hamdrm::kHybridFilesDirectory, "right directory");
        check(r.remoteName == name, "right file");
        check(files.empty(), "nothing delivered before the download");

        // The app downloads the file, saves it where asked, and reports back.
        QFile out(r.localPath);
        check(out.open(QIODevice::WriteOnly) && out.write(picture) == picture.size(), "save to localPath");
        out.close();
        rx.hybridDownloadFinished(true);
        check(files.size() == 1 && files[0].fileName == name && got == picture, "downloaded file delivered");
        if (!files.empty()) check(files[0].callsign == "N0CALL", "callsign of the sender");

        // A failed download delivers nothing.
        hamdrm::Receiver rx2(dir.path() + "/fail");
        rx2.setHybridEnabled(true);
        int asked = 0, delivered = 0;
        rx2.onHybridRequest = [&](const hamdrm::HybridRequest&) { ++asked; return true; };
        rx2.onFile = [&](const hamdrm::ReceivedFile&) { ++delivered; };
        play(rx2, hamdrm::encodeHybrid(hamdrm::hybridFileName("N0CALL", 4, "x.jp2"), server, "N0CALL"));
        rx2.hybridDownloadFinished(false);
        check(asked == 1 && delivered == 0, "failed download: nothing delivered");
    }

    std::printf(failures ? "%d FAILED\n" : "all passed\n", failures);
    return failures ? 1 : 0;
}
