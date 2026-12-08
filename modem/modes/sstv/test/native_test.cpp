// Native round trip of the SSTV modem (build.sh with CXX=c++): each mode's picture encoded,
// noise added at an SNR (in 2500 Hz), decoded back, and compared.
//   sstv-native-test [snrDb] [rateIn] [mode...]
#include "../sstv_core.h"
#include <cstdio>
#include <cstdlib>
#include <cmath>
#include <random>
#include <string>
#include <algorithm>

int main(int argc, char **argv)
{
  double snr = argc > 1 ? atof(argv[1]) : 30;
  double rateIn = argc > 2 ? atof(argv[2]) : 48000;
  std::vector<int> want;
  for (int i = 3; i < argc; i++) want.push_back(atoi(argv[i]));
  auto modes = SstvCore::modes();
  SstvCore core;
  std::mt19937 rng(1);
  std::normal_distribution<double> g(0, 1);
  for (auto &m : modes) {
    if (!want.empty() && std::find(want.begin(), want.end(), m.index) == want.end()) continue;
    std::vector<uint8_t> img((size_t)m.width * m.height * 4);
    for (int y = 0; y < m.height; y++)
      for (int x = 0; x < m.width; x++) {
        uint8_t *p = &img[((size_t)y * m.width + x) * 4];
        p[0] = (uint8_t)(x * 255 / m.width); p[1] = (uint8_t)(y * 255 / m.height); p[2] = (uint8_t)(((x / 40) + (y / 40)) % 2 ? 220 : 30); p[3] = 255;
      }
    std::vector<float> pcm = core.encode(m.index, img.data(), m.width, m.height, "N0XYZ", 0.5);
    if (pcm.empty()) { printf("%-8s not sendable\n", m.shortName.c_str()); continue; }
    // resample (the receiver's clock off): linear interpolation
    std::vector<float> sig;
    double step = 48000.0 / rateIn;
    for (double t = 0; t < pcm.size() - 1; t += step) { size_t i = (size_t)t; double f = t - i; sig.push_back((float)(pcm[i] * (1 - f) + pcm[i + 1] * f)); }
    double sp = 0.5 * 0.5 / 2;  // sine power
    double np = sp / std::pow(10, snr / 10) * (24000.0 / 2500);
    double ns = std::sqrt(np);
    std::vector<float> in(48000, 0);
    in.insert(in.end(), sig.begin(), sig.end());
    in.resize(in.size() + 48000 * 3, 0);
    for (auto &s : in) s += (float)(ns * g(rng));
    core.reset();
    std::vector<SstvPicture> got;
    std::string call; int lastVis = -1;
    for (size_t i = 0; i < in.size(); i += 4800) {
      size_t n = std::min<size_t>(4800, in.size() - i);
      SstvRxResult r = core.push(&in[i], n);
      for (auto &p : r.done) got.push_back(std::move(p));
      if (!r.call.empty()) call = r.call;
      if (r.vis >= 0) lastVis = r.vis;
    }
    if (got.empty()) { printf("%-8s nothing (vis %d)\n", m.shortName.c_str(), lastVis); continue; }
    auto &p = got.back();
    double err = 0; long cnt = 0;
    for (int y = 0; y < std::min(p.height, m.height); y++)
      for (int x = 0; x < std::min(p.width, m.width); x++) {
        const uint8_t *a = &img[((size_t)y * m.width + x) * 4];
        const uint8_t *b = (const uint8_t *)&p.pixels[(size_t)y * p.width + x];
        for (int c = 0; c < 3; c++) { err += std::abs((int)a[c] - (int)b[c]); cnt++; }
      }
    printf("%-8s got %-8s %dx%d lines %d  mean err %.1f  call '%s' vis %d  pictures %zu\n", m.shortName.c_str(),
      modes[p.mode].shortName.c_str(), p.width, p.height, p.lines, err / cnt, call.c_str(), lastVis, got.size());
  }
}
