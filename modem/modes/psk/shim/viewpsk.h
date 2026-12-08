// easypal-next: replaces fldigi's viewpsk.h. fldigi's PSK browser decodes many channels at once
// for its Signal Browser window; this page decodes one, so the browser does nothing.
#pragma once
#include "fldigi_shim.h"
class pskeval;
class viewpsk {
public:
	viewpsk(pskeval *, trx_mode) {}
	void restart(trx_mode) {}
	void rx_process(const double *, int) {}
	void clear() {}
	void clearch(int) {}
	void get_freq(int) {}
};
