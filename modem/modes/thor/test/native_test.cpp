// The THOR/DominoEX round trip natively, for working on the shim without Emscripten:
//   CXX=c++ OUT=/tmp/thor bash modem/modes/thor/build.sh
//   /tmp/thor/thor-native-test [submode, thor-16] [snr dB in 2500 Hz] [offset Hz]
// Encodes a line at 1500 Hz (or $TXHZ), adds white noise at that S/N, decodes it at that + offset
// Hz, with 3 s (or $TAIL s) of noise after the signal. STREAM=1 sends it in pieces with idle
// between; FEC=1 turns on DominoEX's FEC.
//   /tmp/thor/thor-native-test pic [submode] [snr dB] [grey]: a 59 x 74 picture (fldigi's smallest
//   THOR picture) sent and received, with the mean error a byte
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <algorithm>
#include <random>
#include <string>

#include "../thor_core.h"

static int pictureTest(int argc, char **argv)
{
	ThorConfig c;
	c.mode = argc > 2 ? argv[2] : "thor-16";
	double snr = argc > 3 ? atof(argv[3]) : 99;
	bool color = !(argc > 4 && std::string(argv[4]) == "grey");
	const int W = 59, H = 74;
	ThorCore core;
	core.configure(c);
	std::vector<uint8_t> img((size_t)W * H * 3);
	for (int y = 0; y < H; y++)
		for (int x = 0; x < W; x++) {
			uint8_t *p = &img[((size_t)y * W + x) * 3];
			p[0] = (uint8_t)(255 * x / (W - 1));
			p[1] = (uint8_t)(255 * y / (H - 1));
			p[2] = (uint8_t)((x / 8 + y / 8) % 2 ? 220 : 30);
		}
	size_t n = core.pictureStart(img.data(), 0, color, 1500);
	std::vector<float> pcm;
	for (;;) {
		std::vector<float> piece = core.picturePull(48000);
		if (piece.empty()) break;
		pcm.insert(pcm.end(), piece.begin(), piece.end());
	}
	core.pictureEnd();
	double pw = 0;
	for (float v : pcm) pw += 0.0625 * v * v;
	pw /= pcm.size() ? pcm.size() : 1;
	double sigma = snr >= 99 ? 0 : sqrt(pw / pow(10, snr / 10) * 24000 / 2500);
	std::vector<float> rx(48000, 0.f);
	rx.insert(rx.end(), pcm.begin(), pcm.end());
	rx.insert(rx.end(), 3 * 48000, 0.f);
	std::mt19937 gen(1);
	std::normal_distribution<float> g(0, 1);
	for (float &s : rx) s = 0.25f * s + sigma * g(gen);
	core.setFrequency(1500);
	if (getenv("DUMP")) {   // where the silence before the sync tone is (48 kHz, from the start of rx)
		size_t run = 0;
		for (size_t i = 0; i < pcm.size(); i++) {
			if (fabs(pcm[i]) < 1e-4) run++;
			else { if (run > 20000) printf("silence %zu..%zu\n", 48000 + i - run, 48000 + i); run = 0; }
		}
	}
	std::string got;
	int serial = 0, rows = 0;
	const size_t step = getenv("DUMP") ? 240 : 4800;
	for (size_t i = 0; i < rx.size(); i += step) {
		got += core.push(rx.data() + i, std::min<size_t>(step, rx.size() - i));
		ThorCore::Picture q = core.picture();
		if (getenv("DUMP") && (q.serial != serial || (q.rows != rows && q.rows <= 2))) printf("at %zu: serial %d rows %d\n", i + step, q.serial, q.rows);
		serial = q.serial;
		rows = q.rows;
	}
	ThorCore::Picture pic = core.picture();
	std::string rowsGot = core.pictureRows(0);
	double err = 0;
	for (size_t i = 0; i < img.size() && i < rowsGot.size(); i++) {
		int want = img[i];
		if (!color) {
			const uint8_t *q = &img[i / 3 * 3];
			want = (int)(0.3 * q[0] + 0.6 * q[1] + 0.1 * q[2]);
		}
		err += fabs((double)(uint8_t)rowsGot[i] - want);
	}
	err /= img.size();
	if (getenv("DUMP")) {   // the shift (in bytes as sent) that would fit best
		auto unitOf = [&](const std::string &rgbBytes, const std::vector<uint8_t> &ref, size_t u, bool fromRef) -> int {
			size_t row, ch, col;
			if (color) { row = u / (3 * W); ch = u % (3 * W) / W; col = u % W; }
			else { row = u / W; ch = 0; col = u % W; }
			size_t pos = (row * W + col) * 3 + ch;
			if (!fromRef) return (uint8_t)rgbBytes[pos];
			if (color) return ref[pos];
			const uint8_t *q = &ref[(row * W + col) * 3];
			return (int)(0.3 * q[0] + 0.6 * q[1] + 0.1 * q[2]);
		};
		const long units = (long)W * H * (color ? 3 : 1);
		long best = 0;
		double bestErr = 1e9;
		for (long sh = -1500; sh <= 1500; sh++) {
			double e = 0;
			long cnt = 0;
			for (long u = 0; u < units; u++) {
				long v = u + sh;
				if (v < 0 || v >= units) continue;
				e += fabs(unitOf(rowsGot, img, (size_t)u, false) - unitOf(rowsGot, img, (size_t)v, true));
				cnt++;
			}
			if (cnt > units / 2 && e / cnt < bestErr) { bestErr = e / cnt; best = sh; }
		}
		printf("best shift %ld: mean error %.1f\n", best, bestErr);
	}
	if (getenv("DUMP"))
		for (int y : { 0, 1, 2, 3, 20, 40, 72, 73 }) {
			printf("row %d sent/got R:", y);
			for (int x = 0; x < W; x += 4) printf(" %d/%d", img[((size_t)y * W + x) * 3], (uint8_t)rowsGot[((size_t)y * W + x) * 3]);
			printf("\n");
		}
	printf("%s picture %dx%d %s: over %zu samples (%.1f s, said %zu); received serial %d %dx%d rows %d done %d cut %d colour %d; mean error %.1f a byte\n",
		c.mode.c_str(), W, H, color ? "colour" : "grey", pcm.size(), pcm.size() / 48000.0, n, pic.serial, pic.w, pic.h, pic.rows, pic.done, pic.cut, pic.color, err);
	printf("text: [");
	for (char ch : got) printf(ch == '\r' ? "\\r" : ch == '\n' ? "\\n" : (unsigned char)ch < 32 ? "." : "%c", ch);
	printf("]\n");
	return !(pic.done && pic.w == W && pic.h == H && err < 20);
}

int main(int argc, char **argv)
{
	if (argc > 1 && std::string(argv[1]) == "pic") return pictureTest(argc, argv);
	ThorConfig c;
	c.mode = argc > 1 ? argv[1] : "thor-16";
	c.fec = getenv("FEC") != nullptr;
	if (getenv("SQL")) c.squelchLevel = atof(getenv("SQL"));
	double snr = argc > 2 ? atof(argv[2]) : 10;
	double off = argc > 3 ? atof(argv[3]) : 0;
	ThorCore core;
	if (!core.known(c.mode)) { fprintf(stderr, "no submode %s\n", c.mode.c_str()); return 2; }
	core.configure(c);
	const std::string msg = getenv("MSG") ? getenv("MSG") : "CQ CQ DE N0XYZ N0XYZ K\n";
	double txHz = getenv("TXHZ") ? atof(getenv("TXHZ")) : 1500;
	std::vector<float> pcm;
	if (getenv("STREAM")) {
		core.txStart(txHz);
		std::vector<long> st;
		for (const std::string &piece : {std::string("CQ CQ "), std::string(""), std::string("DE N0XYZ N0XYZ K\n")}) {
			std::vector<float> p = core.txAdd(piece, piece.empty() ? 48000 : 0, false, &st);
			pcm.insert(pcm.end(), p.begin(), p.end());
		}
		std::vector<float> p = core.txAdd("", 0, true, &st);
		pcm.insert(pcm.end(), p.begin(), p.end());
	} else {
		pcm = core.encode(msg, txHz);
	}
	float peak = 0;
	for (float v : pcm) peak = std::max(peak, std::fabs(v));
	double p = 0;
	for (float v : pcm) p += (double)v * v;
	p /= pcm.size();
	double sigma = sqrt(p / pow(10, snr / 10) * 24000.0 / 2500.0);
	std::mt19937 rng(1);
	std::normal_distribution<double> g(0, sigma);
	double tail = getenv("TAIL") ? atof(getenv("TAIL")) : 3;
	double lead = getenv("LEAD") ? atof(getenv("LEAD")) : 1;   // seconds of noise before the signal
	std::vector<float> x(pcm.size() + (size_t)(48000 * (lead + tail)));
	for (size_t i = 0; i < x.size(); i++) {
		long k = (long)i - (long)(48000 * lead);
		x[i] = (k >= 0 && k < (long)pcm.size() ? pcm[k] : 0) + g(rng);
	}
	core.setFrequency(txHz + off);
	if (getenv("NOISE")) {   // the metric on noise alone, 60 s of it, and what prints
		std::vector<double> ms;
		std::string junk;
		for (int i = 0; i < 600; i++) {
			std::vector<float> nb(4800);
			for (float &v : nb) v = 0.1 * g(rng) / sigma;
			junk += core.push(nb.data(), nb.size());
			ms.push_back(core.metric());
		}
		std::sort(ms.begin(), ms.end());
		printf("%s noise: metric median %.1f, 90%% %.1f, 99%% %.1f, max %.1f; %zu bytes printed\n", c.mode.c_str(),
			ms[300], ms[540], ms[594], ms[599], junk.size());
		return 0;
	}
	std::string got;
	for (size_t i = 0; i < x.size(); i += 4800) {
		std::string t = core.push(x.data() + i, std::min<size_t>(4800, x.size() - i));
		got += t;
		if (getenv("TRACE")) printf("%5.1f s metric %5.1f %s\n", i / 48000.0, core.metric(), t.c_str());
	}
	printf("%s (%d Hz, %d samples a symbol, %.1f Hz wide), %.1f s of signal (peak %.3f), s/n %.0f dB, offset %.0f Hz\n",
		c.mode.c_str(), core.sampleRate(), core.symbolLength(), core.bandwidth(), pcm.size() / 48000.0, peak, snr, off);
	std::string shown;
	for (char ch : got) shown += (unsigned char)ch < 32 ? '.' : ch;
	printf("got: \"%s\"\nmetric %.0f, s/n %.1f, err %d, idle text \"%s\"\n", shown.c_str(), core.metric(), core.snr(), core.err(), core.secondary().c_str());
	return got.find(getenv("CHECK") ? getenv("CHECK") : getenv("MSG") ? msg.c_str() : "N0XYZ N0XYZ K") != std::string::npos ? 0 : 1;
}
