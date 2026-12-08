// EasyPal Next's SSTV modem: QSSTV's analog SSTV receiver and transmitter (vendored unchanged in
// ../../../third_party/qsstv/src/sstv, with the stand-ins in this folder), at 48 kHz.
//
// RX: push() takes the sound card's audio (float, 48 kHz). As QSSTV, it brings it to 16-bit
// samples (with a slow AGC, as the browser has no input level control QSSTV's users set by hand),
// filters it down to 12 kHz, and runs QSSTV's receiver: VIS and sync detection pick the mode,
// lines are matched to it, and slant (a sound card clock off its rate) is corrected by regression
// on the sync pulses (QSSTV's "Auto Slant"). A picture fills in a line at a time; it ends when all
// its lines are in, the sync is lost, or a new picture or the FSK ID starts.
// TX: encode() sends a picture as QSSTV does: its leader tones, the VIS code, the picture, then
// the FSK ID (the callsign, DL3YAP's format, as QSSTV sends it).
//
// One addition to QSSTV's receiver: a VIS code restricts it to the mode the code names, and it
// stays so until a picture in that mode ends, so a VIS read wrong (two bits flipped by noise, which
// its parity doesn't catch: PD160's 0xE2 read as B/W 8's 0x82) loses the picture that follows, and
// any after it. If no picture has started some lines after a VIS, the receiver is started again on
// the audio since the VIS, with VIS codes ignored, and finds the mode from the line syncs.
//
// QSSTV's receiver keeps global state (one receiver per program), so make one SstvCore.
#ifndef SSTV_CORE_H
#define SSTV_CORE_H
#include <cstdint>
#include <string>
#include <vector>
#include "sstv_shim.h"

struct SstvModeInfo {
  int index;                 // esstvMode
  std::string name, shortName;
  double seconds;            // the picture, without leader, VIS and FSK ID
  int width, height;
  unsigned vis;
  bool narrow;
};

struct SstvRxResult {
  bool busy = false;         // receiving a picture
  int mode = -1;             // the picture being received (esstvMode), -1 none
  int width = 0, height = 0, lines = 0;
  bool started = false;      // a new picture started in this push
  int rowsFrom = -1, rowsTo = -1;    // rows written since the last push (inclusive), -1: none
  std::vector<uint32_t> rows;        // their pixels, RGBA bytes packed little-endian (R first)
  std::vector<SstvPicture> done;     // pictures finished in this push (pixels as RGBA too)
  int aborted = 0;           // pictures given up (too few lines)
  std::string call;          // an FSK ID decoded in this push
  int vis = -1;              // a VIS code heard in this push: its mode
  int quality = 0;           // QSSTV's sync quality 0..10
  double level = 0;          // input level before the AGC, dBFS
};

class SstvCore {
public:
  SstvCore();
  ~SstvCore();
  static std::vector<SstvModeInfo> modes();

  // Receiver settings, as QSSTV's: sensitivity 0 Low, 1 Normal, 2 High, 3 DX; auto slant; the
  // share of lines (%) a picture needs to be kept; mode -1 auto, else only that esstvMode.
  void configure(int sensitivity, bool autoSlant, int minCompletion, int mode);
  SstvRxResult push(const float *samples, size_t n);
  void reset();              // forget what was heard (after our own transmission)

  // rgba: width*height RGBA bytes of the mode's size (others are scaled to it).
  // -> 48 kHz float audio, peak `peak`.
  std::vector<float> encode(int mode, const uint8_t *rgba, int width, int height, const std::string &call, double peak);
  static double airtime(int mode, const std::string &call);

private:
  void feed(const int16_t *block);
  void watchVis();
  std::vector<int16_t> pending_;
  std::vector<std::vector<int16_t>> history_;   // the blocks fed lately (48 kHz), for a replay
  long long fed_ = 0;                // blocks fed since the start
  long long visAt_ = -1;             // the block a VIS code was heard in, while waiting for its picture
  int visMode_ = -1;
  double agcRms_ = 0, gain_ = 1, levelRms_ = 0;
  bool agcSet_ = false;
};
#endif
