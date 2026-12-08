// The THOR/DominoEX round trip natively, for working on the shim without Emscripten:
//   CXX=c++ OUT=/tmp/thor bash modem/modes/thor/build.sh
//   /tmp/thor/thor-native-test [submode, thor-16] [snr dB in 2500 Hz] [offset Hz]
// Encodes a line at 1500 Hz (or $TXHZ), adds white noise at that S/N, decodes it at that + offset
// Hz, with 3 s (or $TAIL s) of noise after the signal. STREAM=1 sends it in pieces with idle
// between; FEC=1 turns on DominoEX's FEC.
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <algorithm>
#include <random>
#include <string>

#include "../thor_core.h"

int main(int argc, char **argv)
{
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
