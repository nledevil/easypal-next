// A native round trip of RttyCore, for working on the shim without a browser:
//   CXX=c++ OUT=/tmp/rtty bash modem/modes/rtty/build.sh && /tmp/rtty/rtty-native-test
// The same test runs on the wasm build in web/test/rtty.test.mjs.
#include <cstdio>
#include <random>
#include <string>

#include "rtty_core.h"

int main(int argc, char **argv)
{
	double offset = argc > 1 ? atof(argv[1]) : 20;
	double noise = argc > 2 ? atof(argv[2]) : 0.3;
	RttyCore r;
	const std::string text = "CQ CQ DE N0XYZ N0XYZ K\nRST 599 5NN QTH 73 DE W1AW-1/2 TU?\n";
	std::vector<float> pcm = r.encode(text, 1500 + offset);
	std::vector<float> rx(48000 / 2, 0.f);
	rx.insert(rx.end(), pcm.begin(), pcm.end());
	rx.insert(rx.end(), 48000, 0.f);
	std::mt19937 gen(1);
	std::normal_distribution<float> g(0, noise);
	for (float &s : rx) s = 0.5f * s + g(gen);
	if (argc > 3) r.reset();
	r.setFrequency(1500);
	std::string got;
	for (size_t i = 0; i < rx.size(); i += 4800) got += r.push(rx.data() + i, std::min<size_t>(4800, rx.size() - i));
	printf("sent %zu samples (%.1f s); receiver now at %.1f Hz, metric %.0f, s/n %.0f dB\n", pcm.size(), pcm.size() / 48000.0, r.frequency(), r.metric(), r.snr());
	printf("decoded: [");
	for (char c : got) printf(c == '\r' ? "\\r" : c == '\n' ? "\\n" : "%c", c);
	printf("]\n");
	return got.find("DE W1AW-1/2 TU?") == std::string::npos;
}
