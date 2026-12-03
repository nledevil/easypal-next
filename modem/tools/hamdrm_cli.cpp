// hamdrm-cli: encode a file to a HamDRM WAV, or decode a WAV back into files.
//
//   hamdrm-cli encode <input-file> <out.wav> [--mode A|B|E] [--qam 4|16|64]
//                     [--bw 2300|2500] [--interleave long|short] [--call CALLSIGN]
//   hamdrm-cli decode <in.wav> <output-dir>

#include <QCoreApplication>
#include <QFile>
#include <QFileInfo>
#include <cstdio>
#include <cstring>

#include "hamdrm/modem.h"

namespace {

bool writeWav(const QString& path, const std::vector<int16_t>& s, int rate)
{
    QFile f(path);
    if (!f.open(QIODevice::WriteOnly)) return false;
    auto u32 = [&](uint32_t v) { f.write(reinterpret_cast<const char*>(&v), 4); };
    auto u16 = [&](uint16_t v) { f.write(reinterpret_cast<const char*>(&v), 2); };
    const uint32_t bytes = static_cast<uint32_t>(s.size() * 2);
    f.write("RIFF"); u32(36 + bytes); f.write("WAVEfmt ");
    u32(16); u16(1); u16(1); u32(rate); u32(rate * 2); u16(2); u16(16);
    f.write("data"); u32(bytes);
    f.write(reinterpret_cast<const char*>(s.data()), bytes);
    return true;
}

// Reads 16-bit PCM WAV (mono or stereo, left channel used). Returns samples in -1..1.
bool readWav(const QString& path, std::vector<float>& out, int& rate)
{
    QFile f(path);
    if (!f.open(QIODevice::ReadOnly)) return false;
    QByteArray b = f.readAll();
    if (b.size() < 44 || std::memcmp(b.constData(), "RIFF", 4) || std::memcmp(b.constData() + 8, "WAVE", 4)) return false;
    int pos = 12, channels = 1, bits = 16;
    while (pos + 8 <= b.size()) {
        const char* c = b.constData() + pos;
        uint32_t len; std::memcpy(&len, c + 4, 4);
        if (!std::memcmp(c, "fmt ", 4)) {
            uint16_t fmt, ch, bps; uint32_t sr;
            std::memcpy(&fmt, c + 8, 2); std::memcpy(&ch, c + 10, 2);
            std::memcpy(&sr, c + 12, 4); std::memcpy(&bps, c + 22, 2);
            if (fmt != 1) return false;
            channels = ch; rate = static_cast<int>(sr); bits = bps;
        } else if (!std::memcmp(c, "data", 4)) {
            if (bits != 16) return false;
            const int16_t* p = reinterpret_cast<const int16_t*>(c + 8);
            size_t frames = std::min<size_t>(len, b.size() - pos - 8) / (2 * channels);
            out.resize(frames);
            for (size_t i = 0; i < frames; ++i) out[i] = p[i * channels] / 32768.0f;
            return true;
        }
        pos += 8 + len + (len & 1);
    }
    return false;
}

int usage()
{
    std::fprintf(stderr,
        "usage:\n"
        "  hamdrm-cli encode <input-file> <out.wav> [--mode A|B|E] [--qam 4|16|64]\n"
        "                    [--bw 2300|2500] [--interleave long|short] [--call CALLSIGN]\n"
        "  hamdrm-cli decode <in.wav> <output-dir>\n");
    return 2;
}

}  // namespace

int main(int argc, char** argv)
{
    QCoreApplication app(argc, argv);
    const QStringList a = app.arguments();
    if (a.size() < 4) return usage();

    if (a[1] == "encode") {
        hamdrm::TxParams p;
        for (int i = 4; i + 1 < a.size(); i += 2) {
            const QString k = a[i], v = a[i + 1];
            if (k == "--mode") p.mode = v == "A" ? hamdrm::Mode::A : v == "E" ? hamdrm::Mode::E : hamdrm::Mode::B;
            else if (k == "--qam") p.qam = v == "4" ? hamdrm::Qam::Qam4 : v == "64" ? hamdrm::Qam::Qam64 : hamdrm::Qam::Qam16;
            else if (k == "--bw") p.bandwidth = v == "2300" ? hamdrm::Bandwidth::BW2300 : hamdrm::Bandwidth::BW2500;
            else if (k == "--interleave") p.interleave = v == "long" ? hamdrm::Interleave::Long : hamdrm::Interleave::Short;
            else if (k == "--call") p.callsign = v;
            else return usage();
        }
        QFile in(a[2]);
        if (!in.open(QIODevice::ReadOnly)) { std::fprintf(stderr, "cannot read %s\n", qPrintable(a[2])); return 1; }
        auto samples = hamdrm::encodeFile(in.readAll(), QFileInfo(a[2]).fileName(), p);
        if (samples.empty()) { std::fprintf(stderr, "encoder produced no audio\n"); return 1; }
        if (!writeWav(a[3], samples, hamdrm::kAudioSampleRate)) { std::fprintf(stderr, "cannot write %s\n", qPrintable(a[3])); return 1; }
        std::printf("wrote %s: %.1f s of audio\n", qPrintable(a[3]), samples.size() / double(hamdrm::kAudioSampleRate));
        return 0;
    }

    if (a[1] == "decode") {
        std::vector<float> s; int rate = 0;
        if (!readWav(a[2], s, rate)) { std::fprintf(stderr, "cannot read 16-bit PCM WAV %s\n", qPrintable(a[2])); return 1; }
        if (rate != hamdrm::kAudioSampleRate) { std::fprintf(stderr, "need %d Hz audio, got %d\n", hamdrm::kAudioSampleRate, rate); return 1; }
        int files = 0;
        hamdrm::Receiver rx(a[3]);
        rx.onStatus = [](const QString& m) { std::printf("  %s\n", qPrintable(m)); };
        int lastDecile = -1;
        rx.onProgress = [&](const hamdrm::RxProgress& p) {
            const int decile = p.total ? p.received * 10 / p.total : -1;   // print every 10%
            if (decile == lastDecile) return;
            lastDecile = decile;
            std::printf("  progress: %s %d/%d segments, %lld bytes usable so far\n",
                        p.fileName.isEmpty() ? "(name not yet received)" : qPrintable(p.fileName),
                        p.received, p.total, static_cast<long long>(p.partial.size()));
        };
        rx.onFile = [&](const hamdrm::ReceivedFile& f) {
            ++files;
            std::printf("RECEIVED %s from %s -> %s\n", qPrintable(f.fileName), qPrintable(f.callsign), qPrintable(f.savedPath));
        };
        // Feed in ~0.1 s chunks like a sound card would, plus 3 s of silence to flush the decoder.
        const size_t chunk = 4800;
        for (size_t i = 0; i < s.size(); i += chunk) rx.push(s.data() + i, std::min(chunk, s.size() - i));
        std::vector<float> silence(hamdrm::kAudioSampleRate * 3, 0.0f);
        rx.push(silence.data(), silence.size());
        std::printf("done: %d file(s), SNR %.1f dB\n", files, rx.snr());
        return files > 0 ? 0 : 1;
    }
    return usage();
}
