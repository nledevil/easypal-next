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
// More of our own, for the modes QSSTV has but did not send or find (QSSTV's files stay unchanged;
// see sstv_core.cpp):
// - MR175 gets its own VIS code (QSSTV's table gives it MR140's), so it is sent and found as itself.
// - AVT is sent by our own code (sendAvt): QSSTV's AVT receiver waits for AVT's digital header
//   after the VIS, which its transmitter doesn't send, and its transmitter misplaces the colours.
// - The narrow modes' VIS code (24 bits of 1900/2100 Hz after 100 ms of 2100 Hz) follows the
//   leader's 1900 Hz with no gap, and QSSTV's narrow VIS decoder needs a 1900 Hz tone of 200 to
//   400 ms, so it never finds it. VisFinder looks for the code in the audio itself; a VIS of an
//   MP-N mode then holds the receiver to that mode until its picture starts, as a wide VIS does.
// - AVT's VIS codes are outside the range of modes QSSTV's Auto looks for (syncProcessor's
//   idxStart..idxEnd ends at FAX480), so it only received AVT with the mode set by hand, and an
//   AVT picture (no line syncs) is only found by its VIS. VisFinder finds AVT's VIS too; the
//   receiver is then set to that mode and told of the VIS, and finds AVT's header after it.
//
// QSSTV's receiver keeps global state (one receiver per program), so make one SstvCore.
#ifndef SSTV_CORE_H
#define SSTV_CORE_H
#include <complex>
#include <cstdint>
#include <string>
#include <vector>
#include "sstv_shim.h"

// Finds VIS codes QSSTV's receiver misses in 48 kHz audio: the narrow modes', and AVT's (QSSTV
// reads AVT's wide 8-bit code, but its quick frequency average loses it in noise, and an AVT
// picture has no line syncs to be found by instead). It keeps the power at 1100, 1200, 1300, 1900
// and 2100 Hz in each millisecond for a second, and at each millisecond checks for a code that
// ends there:
// - narrow: 1900 Hz, 100 ms of 2100 Hz, a 1900 Hz start bit, 24 bits of 22 ms (1900 Hz a 1), with
//   QSSTV's checks (the low 12 bits 0x56D, the mode's 6 bits and their copy XOR 0x15);
// - AVT: 1900 Hz, a 1200 Hz start bit, 8 bits of 30 ms (1100 Hz a 1, 1300 Hz a 0), a 1200 Hz stop
//   bit, and one of the three AVT codes.
struct VisFinder {
  static const int MS = 48, RING = 1024, TONES = 5;   // 1100 1200 1300 1900 2100
  std::complex<double> lo[TONES], step[TONES], acc[TONES];
  std::complex<double> ring[TONES][RING];
  int n = 0;
  long long ms = 0, holdUntil = 0;
  VisFinder();
  void reset();
  // One sample; -> the esstvMode whose VIS ended with this millisecond, or -1.
  int push(double x);
private:
  double power(int tone, long long end, int len) const;
  bool louder(int a, int b, long long end, int len, double ratio) const { return power(a, end, len) > ratio * power(b, end, len); }
  int narrow(long long t);
  int avt(long long t);
};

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
  void replay(size_t blocks, int avtVis = -1);
  void lockTo(int mode, size_t blocks);
  void unlock();
  void watchAvt();
  long long avtAt_ = -1;             // the block an AVT VIS was found in, while its header is read
  int avtMode_ = -1;
  int avtAborted_ = 0;               // sstvShim.aborted before the AVT VIS
  VisFinder vis_;
  int userMode_ = 0;                 // sstvModeIndexRx as configured (0 auto, else mode + 1)
  bool locked_ = false;              // sstvModeIndexRx held to the mode of a VIS VisFinder found
  bool replaying_ = false;
  std::vector<int16_t> pending_;
  std::vector<std::vector<int16_t>> history_;   // the blocks fed lately (48 kHz), for a replay
  long long fed_ = 0;                // blocks fed since the start
  long long visAt_ = -1;             // the block a VIS code was heard in, while waiting for its picture
  int visMode_ = -1;
  double agcRms_ = 0, gain_ = 1, levelRms_ = 0;
  bool agcSet_ = false;
};
#endif
