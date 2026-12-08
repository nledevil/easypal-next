// The Hell round trip natively: text encoded by fldigi's transmitter at 48 kHz, white noise added,
// and the receiver's columns printed as a picture (one line of text, the column's two copies one
// above the other), so the eye can read it as on fldigi's raster.
//   CXX=c++ OUT=/tmp/hell bash modem/modes/hell/build.sh
//   /tmp/hell/hell-native-test [mode] [snr dB in 3 kHz] [offset Hz] [text]
// mode: feld, slow, x5, x9, fsk245, fsk105, hell80. Environment: STREAM=1 sends it in pieces.
#include <cstdio>
#include <cstdlib>
#include <random>
#include <string>
#include <vector>

#include "../hell_core.h"

int main(int argc, char **argv)
{
	std::string mode = argc > 1 ? argv[1] : "feld";
	double snr = argc > 2 ? atof(argv[2]) : 10;
	double offset = argc > 3 ? atof(argv[3]) : 0;
	std::string text = argc > 4 ? argv[4] : "CQ K1ABC";
	const double hz = 1500;

	HellCore tx;
	HellConfig c;
	c.mode = mode;
	tx.configure(c);
	std::vector<float> pcm;
	if (getenv("STREAM")) {
		tx.txStart(hz + offset);
		for (size_t i = 0; i < text.size(); i += 3) {
			std::vector<float> p = tx.txAdd(text.substr(i, 3), 48000 / 4, false, nullptr);
			pcm.insert(pcm.end(), p.begin(), p.end());
		}
		std::vector<float> p = tx.txAdd("", 0, true, nullptr);
		pcm.insert(pcm.end(), p.begin(), p.end());
	} else {
		std::vector<long> starts;
		pcm = tx.encode(text, hz + offset, &starts);
		fprintf(stderr, "starts:");
		for (long s : starts) fprintf(stderr, " %ld", s);
		fprintf(stderr, "\n");
	}
	fprintf(stderr, "%s: %.2f s of audio, pixel rate %.3f, bandwidth %.1f, filter %.0f\n", mode.c_str(),
		pcm.size() / 48000.0, tx.pixelRate(), tx.bandwidth(), tx.defaultFilter());

	// Noise: S/N in 3 kHz against the signal's average power.
	double p = 0;
	for (float s : pcm) p += (double)s * s;
	p /= pcm.size();
	double sigma = std::sqrt(p / std::pow(10, snr / 10) * 24000 / 3000);
	std::mt19937 rng(1);
	std::normal_distribution<double> g(0, sigma);
	std::vector<float> in(48000, 0.0f);
	in.insert(in.end(), pcm.begin(), pcm.end());
	in.insert(in.end(), 48000, 0.0f);
	for (float &s : in) s = (float)(0.3 * (s + g(rng)));

	HellCore rx;
	rx.configure(c);
	rx.setFrequency(hz);
	std::vector<uint8_t> cols;
	for (size_t i = 0; i < in.size(); i += 4800) {
		std::vector<uint8_t> c2 = rx.push(&in[i], std::min<size_t>(4800, in.size() - i));
		cols.insert(cols.end(), c2.begin(), c2.end());
	}
	int h = rx.columnHeight();
	size_t n = cols.size() / h;
	fprintf(stderr, "%zu columns of %d, metric %.1f, level %.4f\n", n, h, rx.metric(), rx.level());
	// Print every other column (the width is 2), top row first.
	for (int row = h - 1; row >= 0; row--) {
		for (size_t col = 0; col < n; col += 2) {
			int v = cols[col * h + row];
			putchar(v < 64 ? '#' : v < 128 ? '+' : v < 192 ? '.' : ' ');
		}
		putchar('\n');
	}
	return 0;
}
