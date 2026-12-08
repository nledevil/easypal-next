// The FSQ/IFKP round trip natively, for working on the shim without Emscripten:
//   CXX=c++ OUT=/tmp/fsq bash modem/modes/fsq/build.sh
//   /tmp/fsq/fsq-native-test [fsq|ifkp] [speed: 2, 3, 4.5, 6 | 0, 1, 2] [snr dB in 3000 Hz] [offset Hz]
// Encodes MSG (default "n0xyz hello") from K1ABC at 1500 Hz, adds white noise, decodes it at
// 1500 + offset Hz as N0XYZ, and prints the text, the parser's events and any saved file.
// NOISE=1: the metric on 30 s of noise alone.
#include <cmath>
#include <cstdio>
#include <cstdlib>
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
	std::vector<float> pcm = tx.encode(msg, 1500);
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
		long k = (long)i - 48000;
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
	for (const FsqFile &f : rx.files()) printf("file %s [%s]\n", f.name.c_str(), f.text.c_str());
	return 0;
}
