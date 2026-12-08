// Stand-in for QSSTV's configparams.h: the settings the SSTV modem reads, set by ../sstv_core.cpp
// (sound card clocks at 48 kHz, no VOX tone, FSK ID rather than CW after a picture). See ../build.sh.
#ifndef CONFIGPARAMS_H
#define CONFIGPARAMS_H
#include "QString"
#include "imageviewer.h"
extern double rxClock;
extern double txClock;
extern bool useVOX;
extern bool useCW;
extern QString cwText;
extern QString myCallsign;
extern QColor imageBackGroundColor;
extern bool pttToneOtherChannel;
extern bool swapChannel;
#endif
