// The FSQ/IFKP round trip natively, for working on the shim without Emscripten:
//   CXX=c++ OUT=/tmp/fsq bash modem/modes/fsq/build.sh
//   /tmp/fsq/fsq-native-test [fsq|ifkp] [speed: 2, 3, 4.5, 6 | 0, 1, 2] [snr dB in 3000 Hz] [offset Hz]
// Encodes MSG (default "n0xyz hello") from K1ABC at 1500 Hz, adds white noise, decodes it at
// 1500 + offset Hz as N0XYZ, and prints the text, the parser's events and any saved file.
// NOISE=1: the metric on 30 s of noise alone.
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <algorithm>
#include <random>
#include <string>
#include <unistd.h>

#include "../fsq_core.h"

int main(int argc, char **argv)
{
	FsqConfig c;
	c.mode = argc > 1 ? argv[1] : "fsq";
	double speed = argc > 2 ? atof(argv[2]) : (c.mode == "fsq" ? 4.5 : 1);
	if (c.mode == "fsq") c.fsqBaud = speed; else c.ifkpBaud = (int)speed;
	double snr = argc > 3 ? atof(argv[3]) : 10;
	double off = argc > 4 ? atof(argv[4]) : 0;
	if (getenv("SQL")) c.squelchLevel = atof(getenv("SQL"));
	char dir[] = "/tmp/fsq-native.XXXXXX";
	mkdtemp(dir);
	FsqCore tx(std::string(dir) + "/tx");
	c.myCall = "k1abc";
	tx.configure(c);
	const std::string msg = getenv("MSG") ? getenv("MSG") : "n0xyz hello";
	// PIC=WxH (colour) or WxHg (grey): a picture over for N0XYZ instead (AVATAR=1: IFKP's avatar)
	int pw = 0, ph = 0;
	bool pcolor = true;
	std::vector<uint8_t> img;
	std::vector<float> pcm;
	if (getenv("PIC") || getenv("AVATAR")) {
		if (getenv("AVATAR")) { pw = 59; ph = 74; }
		else { sscanf(getenv("PIC"), "%dx%d", &pw, &ph); pcolor = !strchr(getenv("PIC"), 'g'); }
		img.resize((size_t)pw * ph * 3);
		for (int y = 0; y < ph; y++)
			for (int x = 0; x < pw; x++) {
				uint8_t *q = &img[3 * ((size_t)y * pw + x)];
				q[0] = (uint8_t)(255 * x / (pw - 1)); q[1] = (uint8_t)(255 * y / (ph - 1)); q[2] = (uint8_t)(60 + (x + y) % 140);
				if (!pcolor) q[0] = q[1] = q[2] = (uint8_t)(0.3 * q[0] + 0.6 * q[1] + 0.1 * q[2]);
			}
		size_t n = getenv("AVATAR") ? tx.avatarStart(img.data(), 1500) : tx.pictureStart(img.data(), pw, ph, pcolor, 1500, "n0xyz");
		for (std::vector<float> p; !(p = tx.picturePull(48000)).empty();) pcm.insert(pcm.end(), p.begin(), p.end());
		printf("picture over: %zu samples (said %zu)\n", pcm.size(), n);
	} else pcm = tx.encode(msg, 1500);
	FsqCore rx(std::string(dir) + "/rx");
	c.myCall = "n0xyz";
	c.myQth = "FN42";
	rx.configure(c);
	rx.setFrequency(1500 + off);
	double p = 0;
	for (float v : pcm) p += (double)v * v;
	p /= pcm.size();
	double sigma = sqrt(p / pow(10, snr / 10) * 24000.0 / 3000.0);
	std::mt19937 rng(1);
	std::normal_distribution<double> g(0, sigma);
	if (getenv("NOISE")) {
		std::vector<float> x(4800);
		double mx = 0, sum = 0;
		int n = 0;
		std::string all;
		for (int b = 0; b < 300; b++) {
			for (float &v : x) v = (float)g(rng);
			all += rx.push(x.data(), x.size());
			if (b > 30) { mx = std::max(mx, rx.metric()); sum += rx.metric(); n++; }
		}
		printf("noise: metric mean %.1f max %.1f, printed %zu chars\n", sum / n, mx, all.size());
		return 0;
	}
	std::vector<float> x(pcm.size() + 48000 * 4);
	for (size_t i = 0; i < x.size(); i++) {
		long k = (long)i - 48000 - (getenv("DELAY") ? atol(getenv("DELAY")) : 0);
		x[i] = (float)((k >= 0 && k < (long)pcm.size() ? pcm[k] : 0) + g(rng));
	}
	std::string text;
	double mx = 0;
	for (size_t i = 0; i < x.size(); i += 4800) {
		{ std::string t = rx.push(x.data() + i, std::min<size_t>(4800, x.size() - i)); if (getenv("DEBUG") && !t.empty()) printf("%.1f s m=%.0f [%s]\n", i / 48000.0, rx.metric(), t.c_str()); text += t; }
		mx = std::max(mx, rx.metric());
	}
	printf("%.1f s, metric max %.0f, snr %.1f\ntext: [%s]\n", pcm.size() / 48000.0, mx, rx.snr(), text.c_str());
	for (const shim::Event &e : rx.events()) printf("event %s [%s] [%s]\n", e.kind.c_str(), e.a.c_str(), e.b.c_str());
	if (pw) {
		FsqCore::Picture p = rx.picture();
		std::string got = rx.pictureRows(0);
		double se = 0;
		for (size_t i = 0; i < img.size() && i < got.size(); i++) se += pow((double)img[i] - (uint8_t)got[i], 2);
		double mse = se / img.size();
		printf("picture %dx%d %s%s serial %d done %d cut %d rows %d: PSNR %.1f dB\n", p.w, p.h, p.color ? "colour" : "grey",
			p.avatar ? " avatar" : "", p.serial, p.done, p.cut, p.rows, got.size() == img.size() ? 10 * log10(255.0 * 255 / mse) : -1.0);
		// the best shift, for finding the alignment
		if (getenv("SHIFT")) {
			// the picture's bytes in the order sent, against what was received in that order
			int lo = atoi(getenv("SHIFT")), best = 0;
			double bestP = 0;
			std::vector<uint8_t> sent, recv;
			auto order = [&](const uint8_t *px, std::vector<uint8_t> &out) {
				out.clear();
				for (int y = 0; y < ph; y++)
					for (int c = 0; c < (pcolor ? 3 : 1); c++)
						for (int x = 0; x < pw; x++) out.push_back(px[3 * (y * pw + x) + (pcolor ? (p.avatar || getenv("IFKP_ORDER") ? c : 2 - c) : 0)]);
			};
			order(img.data(), sent);
			order((const uint8_t *)got.data(), recv);
			for (int sh = lo; sh <= lo + 60; sh++) {
				double e = 0; size_t k = 0;
				for (size_t i = 10; i < 3000 && i + sh < recv.size(); i++) { e += pow((double)sent[i] - recv[i + sh], 2); k++; }
				double ps = 10 * log10(255.0 * 255 / (e / k));
				if (ps > bestP) { bestP = ps; best = sh; }
			}
			printf("  best shift %d: %.1f dB\n", best, bestP);
		}
	}
	for (const FsqFile &f : rx.files()) printf("file %s [%s]\n", f.name.c_str(), f.text.c_str());
	return 0;
}
