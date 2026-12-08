// What the stand-ins for QSSTV's GUI collect while its SSTV receiver runs, for sstv_core.cpp to
// pass on: QSSTV posts these as events to its dispatcher (sstv_shim.cpp receives them instead).
#ifndef SSTV_SHIM_H
#define SSTV_SHIM_H
#include <string>
#include <vector>
#include <cstdint>

struct SstvPicture {
  int mode = -1;           // esstvMode
  int width = 0, height = 0, lines = 0;
  std::vector<uint32_t> pixels;   // QRgb
};

struct SstvShimState {
  bool started = false;           // a picture began (startImageRXEvent)
  int startedMode = -1;
  int lines = 0;                  // lines shown so far (lineDisplayEvent)
  std::vector<SstvPicture> done;  // pictures that ended with enough lines (endImageSSTVRXEvent)
  int aborted = 0;                // pictures that ended with too few lines to keep
  std::string call;               // an FSK ID decoded (syncProcessor::callReceived)
  bool callReset = false;         // a picture starts: forget the FSK ID (sstvRx::resetCall)
  int syncQuality = 0;
  std::string status;
  int visMode = -1;               // a VIS code heard (the mode it names)
  bool ignoreVis = false;         // don't pass VIS codes to the receiver (sstv_core.cpp's replay)
};
extern SstvShimState sstvShim;

// The transmitter's output: QSSTV's synthesizer writes here (sstv_shim.cpp), unscaled (its sine
// table peaks at 8000).
extern std::vector<float> sstvTxOut;
#endif
