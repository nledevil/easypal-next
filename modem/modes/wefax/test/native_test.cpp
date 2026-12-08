// A quick native check of the weather fax receiver (CXX=c++ bash ../build.sh): a fax as the
// standard sends it (APT start at 300 Hz, phasing, 120 rows of a test picture, APT stop at 450 Hz,
// black) at 48 kHz, through the core; it prints the states it goes through and the picture saved.
// NAVTEX gets noise, to see it runs. The full tests are web/test/wefax.test.mjs.
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <random>
#include <vector>

#include "../fax_core.h"

int main()
{
	const double SR = 48000, spl = SR * 60 / 120;   // samples a line at 120 LPM
	std::vector<float> pcm;
	double phase = 0;
	auto tone = [&](double level) {   // level 0 black (1500 Hz) .. 1 white (2300 Hz)
		phase += 2 * M_PI * (1500 + 800 * level) / SR;
		if (phase > 2 * M_PI) phase -= 2 * M_PI;
		pcm.push_back((float)(0.5 * sin(phase)));
	};
	for (int i = 0; i < SR; i++) tone(0.5);
	for (int i = 0; i < 5 * SR; i++) tone(fmod(i * 300.0 / SR, 1.0) < 0.5 ? 1 : 0);
	for (int i = 0; i < 20 * spl; i++) { double p = fmod(i / spl, 1.0); tone(p < 0.025 || p >= 0.975 ? 1 : 0); }
	for (int i = 0; i < spl; i++) tone(1);
	const int W = 1809;
	for (int r = 0; r < 120; r++)
		for (int i = 0; i < (int)spl; i++) {
			int c = (int)(i * W / spl);
			tone(0.3 + 0.6 * (0.5 + 0.5 * sin(c / 90.0 + r / 30.0)));
		}
	for (int i = 0; i < 5 * SR; i++) tone(fmod(i * 450.0 / SR, 1.0) < 0.5 ? 1 : 0);
	for (int i = 0; i < 3 * SR; i++) tone(0);

	if (getenv("PCM_FILE")) {   // 48 kHz float32 samples from a file instead
		FILE *f = fopen(getenv("PCM_FILE"), "rb");
		if (!f) return 1;
		pcm.clear();
		float b[4096];
		size_t got;
		while ((got = fread(b, sizeof(float), 4096, f)) > 0) pcm.insert(pcm.end(), b, b + got);
		fclose(f);
	}
	if (getenv("ADD_NOISE")) {   // the fax through noise
		std::mt19937 rng(5);
		std::normal_distribution<float> g(0, (float)atof(getenv("ADD_NOISE")));
		for (float &v : pcm) v += g(rng);
	}
	if (getenv("NOISE_ONLY")) {   // noise alone: what the receiver makes of it
		std::mt19937 rng(3);
		std::normal_distribution<float> g(0, (float)atof(getenv("NOISE_ONLY")));
		for (float &v : pcm) v = g(rng);
	}
	WefaxCore fax;
	std::string last;
	for (size_t i = 0; i < pcm.size(); i += 4800) {
		fax.push(pcm.data() + i, std::min<size_t>(4800, pcm.size() - i));
		if (fax.state() != last) {
			last = fax.state();
			printf("%6.1f s  %s  rows %d  metric %.0f  s/n %.0f\n", i / SR, last.c_str(), faxpic::height(), fax.metric(), fax.snr());
		}
		for (const faxpic::Saved &s : fax.takeSaved())
			printf("saved %s: %d x %d\n%s", s.extra.c_str(), s.width, s.height, s.comments.c_str());
	}

	NavtexCore nav;
	std::mt19937 rng(1);
	std::normal_distribution<float> g(0, 0.1f);
	std::vector<float> noise(48000 * 5);
	for (float &v : noise) v = g(rng);
	if (getenv("NAV_PCM")) {   // 48 kHz float32 samples from a file instead of noise
		FILE *f = fopen(getenv("NAV_PCM"), "rb");
		if (!f) return 1;
		noise.clear();
		float b[4096];
		size_t got;
		while ((got = fread(b, sizeof(float), 4096, f)) > 0) noise.insert(noise.end(), b, b + got);
		fclose(f);
	}
	std::string text = nav.push(noise.data(), noise.size());
	if (getenv("NAV_PCM")) printf("%s\n", text.c_str());
	printf("NAVTEX on noise: state %s, metric %.1f, %zu characters\n", nav.state().c_str(), nav.metric(), text.size());
	return 0;
}
