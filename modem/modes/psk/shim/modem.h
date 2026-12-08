// easypal-next: replaces fldigi's modem.h (src/include/modem.h, base class of every fldigi modem).
// The members the PSK modem uses are kept with fldigi's names and meanings; sound card, CW ID,
// waterfall ID, scope and the other modems' hooks are left out. ModulateXmtr hands the samples to
// whoever is collecting the transmission (../psk_shim.cpp) instead of the sound card.
// Definitions: ../psk_shim.cpp, following src/trx/modem.cxx.
#pragma once
#include <string>
#include "fldigi_shim.h"
#include "filters.h"

#define OUTBUFSIZE 65536
#define SIGSEARCH 5
#define QUALITYDEPTH 5
#define TWOPI (2.0 * M_PI)

class modem {
public:
	static double frequency;      // receive frequency, Hz (fldigi: shared by every modem)
	static double tx_frequency;   // transmit frequency, Hz
	static bool freqlock;         // TX stays put when RX moves (fldigi's "lock")
protected:
	trx_mode mode;
	bool stopflag;
	int fragmentsize;
	int samplerate;
	bool reverse;
	int sigsearch;
	bool sig_start;
	bool sig_stop;
	int sig_smpl;
	int symlen;
	double bandwidth;
	double freqerr;
	double squelch;
	double metric;
	double outbuf[OUTBUFSIZE];
	double s2n_ncount, s2n_sum, s2n_sum2, s2n_metric;
	bool s2n_valid;
	unsigned cap;
public:
	modem();
	virtual ~modem() {}
	virtual void init();
	virtual void tx_init() = 0;
	virtual void rx_init() = 0;
	virtual void restart() = 0;
	virtual int tx_process();
	virtual int rx_process(const double *, int len) = 0;
	virtual void searchDown() {}
	virtual void searchUp() {}

	trx_mode get_mode() const { return mode; }
	virtual void set_freq(double);
	int get_freq() const { return (int)(frequency + 0.5); }
	void set_freqlock(bool);
	void set_sigsearch(int n) { sigsearch = n; freqerr = 0.0; }
	bool freqlocked() const { return freqlock; }
	double get_txfreq() const;
	double get_txfreq_woffset() const;
	void set_metric(double m) { metric = m; }
	void display_metric(double m) { set_metric(m); }
	double get_metric() const { return metric; }
	double get_bandwidth() const { return bandwidth; }
	int get_samplerate() const { return samplerate; }
	void ModulateXmtr(double *, int);
	void videoText() {}
	void set_stopflag(bool b) { stopflag = b; }
	bool get_stopflag() const { return stopflag; }
	unsigned get_cap() const { return cap; }
	enum { CAP_AFC = 1 << 0, CAP_AFC_SR = 1 << 1, CAP_REV = 1 << 2,
	       CAP_IMG = 1 << 3, CAP_BW = 1 << 4, CAP_RX = 1 << 5, CAP_TX = 1 << 6 };
	virtual void clear_viewer() {}
	virtual void clear_ch(int) {}
	virtual int viewer_get_freq(int) { return 0; }
protected:
	virtual void s2nreport(void) {}
public:
	int numcarriers;
	int symbols;
	int acc_symbols;
	int char_symbols;
	int xmt_symbols;
	int ovhd_symbols;
	int acc_samples;
	int char_samples;
	int xmt_samples;
	int ovhd_samples;
	int update_quality(int value, int mode = 0);
	int get_quality(int mode = 0);
private:
	int quality[QUALITYDEPTH];
};
