// Stand-in for fldigi's modem base class (src/include/modem.h, src/trx/modem.cxx): only what
// cw.cxx uses. Transmit audio (ModulateXmtr) is appended to a buffer the owner reads, instead of
// going to the sound card; the signal metric is kept instead of being drawn.
#pragma once

#include <cmath>
#include <string>
#include <vector>

#include "fldigi_gui.h"
#include "morse.h"
#include "filters.h"

#define OUTBUFSIZE 65536
#define TWOPI (2.0 * M_PI)

typedef int trx_mode;
enum { MODE_CW = 1 };

class modem {
public:
	static double frequency;
	static double tx_frequency;
	static bool   freqlock;
protected:
	cMorse   *morse;
	trx_mode mode;
	bool     stopflag;
	int      fragmentsize;
	int      samplerate;
	bool     reverse;
	double   bandwidth;
	bool     cwTrack;
	double   metric;
	double   outbuf[OUTBUFSIZE];
	unsigned cap;
public:
	std::vector<double> *txout = nullptr;   // where ModulateXmtr puts the transmit audio
	double   shown_metric = 0;              // the last display_metric()

	modem();
	virtual ~modem() { delete morse; }

	virtual void init() {}
	virtual void tx_init() = 0;
	virtual void rx_init() = 0;
	virtual void restart() = 0;
	virtual int  tx_process() { return -1; }
	virtual int  rx_process(const double *, int len) = 0;

	virtual void set_freq(double f) { frequency = f; }
	int    get_freq() const { return (int)(frequency + 0.5); }
	double get_txfreq_woffset() const { return tx_frequency; }
	void   display_metric(double m) { shown_metric = m; }
	double get_metric() const { return metric; }
	double get_bandwidth() const { return bandwidth; }
	int    get_samplerate() const { return samplerate; }

	void   ModulateXmtr(double *buf, int len);
	void   ModulateStereo(double *left, double *, int len, bool = true) { ModulateXmtr(left, len); }
	void   pretone() {}

	void   set_stopflag(bool b) { stopflag = b; }
	bool   get_stopflag() const { return stopflag; }

	enum { CAP_AFC = 1 << 0, CAP_AFC_SR = 1 << 1, CAP_REV = 1 << 2, CAP_IMG = 1 << 3,
	       CAP_BW = 1 << 4, CAP_RX = 1 << 5, CAP_TX = 1 << 6 };

	bool   get_cwTrack() { return cwTrack; }
	void   set_cwTrack(bool b) { cwTrack = b; }
	double calWPM() { return 20; }
	void   calWPM(double) {}

	int symbols = 0, acc_symbols = 0, ovhd_symbols = 0, char_samples = 0;
};

extern modem *active_modem;
