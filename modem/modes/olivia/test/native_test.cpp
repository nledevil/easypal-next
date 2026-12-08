// The Olivia/Contestia round trip natively, for working on the shim without Emscripten:
//   CXX=c++ OUT=/tmp/olivia bash modem/modes/olivia/build.sh
//   /tmp/olivia/olivia-native-test [olivia|contestia] [tones] [bandwidth] [snr dB in 2500 Hz] [offset Hz]
// Encodes a line at 1500 Hz (or $TXHZ), adds white noise at that S/N, decodes it at that + offset
// Hz, with 8 s (or $TAIL s) of noise after the signal.
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <random>
#include <string>

#include "../olivia_core.h"

int main(int argc, char **argv)
{
	OliviaConfig c;
	c.contestia = argc > 1 && !strcmp(argv[1], "contestia");
	c.tones = argc > 2 ? atoi(argv[2]) : 8;
	c.bandwidth = argc > 3 ? atoi(argv[3]) : 250;
	double snr = argc > 4 ? atof(argv[4]) : 10;
	double off = argc > 5 ? atof(argv[5]) : 0;
	OliviaCore core;
	core.configure(c);
	const std::string msg = "CQ CQ DE N0XYZ N0XYZ K\n";
	double txHz = getenv("TXHZ") ? atof(getenv("TXHZ")) : 1500;
	std::vector<float> pcm;
	if (getenv("STREAM")) {   // streamed: the text in pieces, idle between, then the end
		core.txStart(txHz);
		std::vector<long> st;
		for (const std::string &piece : {std::string("CQ CQ "), std::string(""), std::string("DE N0XYZ N0XYZ K\n")}) {
			std::vector<float> p = core.txAdd(piece, piece.empty() ? 48000 : 0, false, &st);
			pcm.insert(pcm.end(), p.begin(), p.end());
		}
		std::vector<float> p = core.txAdd("", 0, true, &st);
		pcm.insert(pcm.end(), p.begin(), p.end());
		float peak = 0;
		for (float v : pcm) peak = std::max(peak, std::fabs(v));
		printf("streamed, peak %.3f\n", peak);
	} else {
		pcm = core.encode(msg, txHz);
	}
	// power of the signal, then noise for the S/N in 2500 Hz (white at 48 kHz: 24 kHz wide)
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
	printf("%s %d/%d, %.1f s of signal, s/n %.0f dB, offset %.0f Hz\n", c.contestia ? "Contestia" : "Olivia", c.tones, c.bandwidth,
		pcm.size() / 48000.0, snr, off);
	printf("got: \"%s\"\nmetric %.0f, s/n %.1f, f/o %.1f\n", got.c_str(), core.metric(), core.snr(), core.offset());
	return got.find("N0XYZ N0XYZ K") != std::string::npos ? 0 : 1;
}
