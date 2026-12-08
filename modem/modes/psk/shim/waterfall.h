// easypal-next: replaces fldigi's waterfall.h. The PSK modem reads the waterfall's power spectrum
// (1 Hz bins at 8 kHz, as fldigi's) to find a signal near where the operator clicked; this
// waterfall is only that spectrum, kept by ../psk_shim.cpp from the audio the receiver is given.
#pragma once
#include "fldigi_shim.h"

#define WF_FFTLEN 8192
#define IMAGE_WIDTH 4000

class waterfall {
public:
	double Pwr(int i) const;                  // power in the bin at i Hz
	double powerDensity(double f0, double bw); // mean power over f0 +/- bw/2
	int Carrier() const;                      // the frequency the receiver is on
	void feed(const double *buf, int len);    // the 8 kHz audio the receiver is given
	void reset();
};
extern waterfall *wf;
