// The MT63 round trip natively, for working on the shim without Emscripten:
//   CXX=c++ OUT=/tmp/mt63 bash modem/modes/mt63/build.sh
//   /tmp/mt63/mt63-native-test [bandwidth] [S|L] [snr dB in 2500 Hz] [offset Hz]
// Encodes a line at 1500 Hz (or $TXHZ), adds white noise at that S/N, decodes it at that + offset
// Hz, with 8 s (or $TAIL s) of noise after the signal. STREAM=1 sends it in pieces with idle between.
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <random>
#include <string>

#include "../mt63_core.h"

int main(int argc, char **argv)
{
	MT63Config c;
	c.bandwidth = argc > 1 ? atoi(argv[1]) : 1000;
	c.longInterleave = !(argc > 2 && !strcmp(argv[2], "S"));
	double snr = argc > 3 ? atof(argv[3]) : 10;
	double off = argc > 4 ? atof(argv[4]) : 0;
	MT63Core core;
	core.configure(c);
	const std::string msg = "CQ CQ DE N0XYZ N0XYZ K\n";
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
	double tail = getenv("TAIL") ? atof(getenv("TAIL")) : 8;
	std::vector<float> x(pcm.size() + (size_t)(48000 * (1 + tail)));
	for (size_t i = 0; i < x.size(); i++) {
		long k = (long)i - 48000;
		x[i] = (k >= 0 && k < (long)pcm.size() ? pcm[k] : 0) + g(rng);
	}
	core.setFrequency(txHz + off);
	std::string got;
	for (size_t i = 0; i < x.size(); i += 4800) got += core.push(x.data() + i, std::min<size_t>(4800, x.size() - i));
	printf("MT63-%d%s, %.2f s of signal (peak %.3f, rms %.3f), s/n %.0f dB, offset %.0f Hz\n", c.bandwidth, c.longInterleave ? "L" : "S",
		pcm.size() / 48000.0, peak, sqrt(p), snr, off);
	printf("got: \"%s\"\nmetric %.1f, s/n %.1f, f/o %.1f\n", got.c_str(), core.metric(), core.snr(), core.offset());
	return got.find("N0XYZ N0XYZ K") != std::string::npos ? 0 : 1;
}
