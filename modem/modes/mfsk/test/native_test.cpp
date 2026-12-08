// A native round trip of MfskCore, for working on the shim without a browser:
//   CXX=c++ OUT=/tmp/mfsk bash modem/modes/mfsk/build.sh && /tmp/mfsk/mfsk-native-test [submode] [snr dB] [offset Hz]
// The same runs on the wasm build in web/test/mfsk.test.mjs.
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <random>
#include <string>

#include "mfsk_core.h"

int main(int argc, char **argv)
{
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
