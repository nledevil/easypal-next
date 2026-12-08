// A native round trip of MfskCore, for working on the shim without a browser:
//   CXX=c++ OUT=/tmp/mfsk bash modem/modes/mfsk/build.sh && /tmp/mfsk/mfsk-native-test [submode] [snr dB] [offset Hz]
//   /tmp/mfsk/mfsk-native-test pic [submode] [snr dB] [grey] [spp]: a 40 x 30 picture sent and
//   received (fldigi's MFSK pictures), with the mean error a byte
// The same runs on the wasm build in web/test/mfsk.test.mjs.
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <random>
#include <string>

#include "mfsk_core.h"

// A test picture: colour bands and a gradient.
static std::vector<uint8_t> testPicture(int w, int h)
{
	std::vector<uint8_t> rgb((size_t)w * h * 3);
	for (int y = 0; y < h; y++)
		for (int x = 0; x < w; x++) {
			uint8_t *p = &rgb[((size_t)y * w + x) * 3];
			p[0] = (uint8_t)(255 * x / (w - 1));
			p[1] = (uint8_t)(255 * y / (h - 1));
			p[2] = (uint8_t)((x / 8 + y / 8) % 2 ? 220 : 30);
		}
	return rgb;
}

static int pictureTest(int argc, char **argv)
{
	std::string sub = argc > 2 ? argv[2] : "MFSK16";
	double snr = argc > 3 ? atof(argv[3]) : 99;
	bool color = !(argc > 4 && std::string(argv[4]) == "grey");
	int spp = argc > 5 ? atoi(argv[5]) : 8;
	const int W = 40, H = 30;
	MfskCore r;
	MfskConfig c;
	c.submode = sub;
	r.configure(c);
	std::vector<uint8_t> img = testPicture(W, H);
	size_t n = r.pictureStart(img.data(), W, H, color, spp, 1500);
	std::vector<float> pcm;
	for (;;) {
		std::vector<float> piece = r.picturePull(48000);
		if (piece.empty()) break;
		pcm.insert(pcm.end(), piece.begin(), piece.end());
	}
	r.pictureEnd();
	double p = 0;
	for (float v : pcm) p += 0.0625 * v * v;
	p /= pcm.size();
	double sigma = snr >= 99 ? 0 : sqrt(p / pow(10, snr / 10) * 24000 / 2500);
	std::vector<float> rx(48000, 0.f);
	rx.insert(rx.end(), pcm.begin(), pcm.end());
	rx.insert(rx.end(), 48000, 0.f);
	std::mt19937 gen(1);
	std::normal_distribution<float> g(0, 1);
	for (float &s : rx) s = 0.25f * s + sigma * g(gen);
	r.setFrequency(1500);
	std::string got;
	for (size_t i = 0; i < rx.size(); i += 4800) got += r.push(rx.data() + i, std::min<size_t>(4800, rx.size() - i));
	MfskCore::Picture pic = r.picture();
	std::string rows = r.pictureRows(0);
	double err = 0;
	for (size_t i = 0; i < img.size() && i < rows.size(); i++) {
		int want = img[i];
		if (!color) {
			const uint8_t *q = &img[i / 3 * 3];
			want = (31 * q[0] + 61 * q[1] + 8 * q[2]) / 100;
		}
		err += fabs((double)(uint8_t)rows[i] - want);
	}
	err /= img.size();
	printf("%s picture %dx%d %s spp %d: over %zu samples (%.1f s, said %zu); received serial %d %dx%d rows %d done %d cut %d colour %d; mean error %.1f a byte\n",
		sub.c_str(), W, H, color ? "colour" : "grey", spp, pcm.size(), pcm.size() / 48000.0, n, pic.serial, pic.w, pic.h, pic.rows, pic.done, pic.cut, pic.color, err);
	printf("text: [");
	for (char ch : got) printf(ch == '\r' ? "\\r" : ch == '\n' ? "\\n" : (unsigned char)ch < 32 ? "." : "%c", ch);
	printf("]\n");
	return !(pic.done && pic.w == W && pic.h == H && err < 20);
}

int main(int argc, char **argv)
{
	if (argc > 1 && std::string(argv[1]) == "pic") return pictureTest(argc, argv);
	std::string sub = argc > 1 ? argv[1] : "MFSK16";
	double snr = argc > 2 ? atof(argv[2]) : 0;
	double offset = argc > 3 ? atof(argv[3]) : 0;
	MfskCore r;
	MfskConfig c;
	c.submode = sub;
	r.configure(c);
	const std::string text = "CQ CQ DE N0XYZ N0XYZ K\nRST 599 QTH 73 DE W1AW-1/2 TU?\n";
	std::vector<long> echo;
	std::vector<float> pcm = r.encode(text, 1500 + offset, &echo);
	double p = 0;
	for (float v : pcm) p += 0.0625 * v * v;
	p /= pcm.size();
	double sigma = sqrt(p / pow(10, snr / 10) * 24000 / 2500);
	std::vector<float> rx(48000, 0.f);
	rx.insert(rx.end(), pcm.begin(), pcm.end());
	rx.insert(rx.end(), 48000, 0.f);
	std::mt19937 gen(1);
	std::normal_distribution<float> g(0, 1);
	for (float &s : rx) s = 0.25f * s + sigma * g(gen);
	r.setFrequency(1500);
	std::string got;
	for (size_t i = 0; i < rx.size(); i += 4800) got += r.push(rx.data() + i, std::min<size_t>(4800, rx.size() - i));
	MfskInfo in = r.info();
	printf("%s: %d tones %.3f Hz apart at %d Hz; sent %zu samples (%.1f s); receiver now at %.2f Hz, metric %.0f, s/n %.0f dB\n",
		sub.c_str(), in.tones, in.spacing, in.samplerate, pcm.size(), pcm.size() / 48000.0, r.frequency(), r.metric(), r.snr());
	printf("decoded: [");
	for (char ch : got) printf(ch == '\r' ? "\\r" : ch == '\n' ? "\\n" : (unsigned char)ch < 32 ? "." : "%c", ch);
	printf("]\nechoes:");
	for (size_t i = 0; i < echo.size() && i < 6; i++) printf(" %ld", echo[i]);
	printf("\n");
	return got.find("DE W1AW-1/2 TU?") == std::string::npos;
}
