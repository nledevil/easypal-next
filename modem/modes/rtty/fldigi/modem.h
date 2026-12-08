// fldigi's modem base class (src/include/modem.h), cut down to what rtty.cxx uses. fldigi's own
// pulls in the sound card, Morse, the CW ID, waterfall ID and the GUI; this one keeps the members
// and methods with the same names and meanings, and sends the transmitted audio to the shim
// (ModulateXmtr) instead of a sound card. Code in ../fldigi_shim.cpp.
#ifndef _MODEM_H
#define _MODEM_H

#include "../fldigi_shim.h"
#include "filters.h"

#define	OUTBUFSIZE	65536
#define SIGSEARCH 5
#define QUALITYDEPTH 5
#define TWOPI (2.0 * M_PI)

class modem {
public:
	static double	frequency;
	static double	tx_frequency;
	static bool	freqlock;
protected:
	trx_mode mode;

	bool	stopflag;
	int		fragmentsize;
	int		samplerate;
	bool	reverse;
	int		sigsearch;

	bool	sig_start;
	bool	sig_stop;

	double	bandwidth;
	double	freqerr;

	double 	squelch;
	double	metric;

	double outbuf[OUTBUFSIZE];

	unsigned cap;
public:
	modem();
	virtual ~modem() {}

	virtual void init();
	virtual void tx_init () = 0;
	virtual void rx_init () = 0;
	virtual void restart () = 0;
	virtual void rx_flush() {}
	virtual int  tx_process ();
	virtual int  rx_process (const double *, int len) = 0;

	virtual void searchDown() {}
	virtual void searchUp() {}

	trx_mode	get_mode() const { return mode; }
	virtual void	set_freq(double);
	int		get_freq() const { return (int)( frequency + 0.5 ); }
	double		get_txfreq() const;
	double		get_txfreq_woffset() const;
	void		set_metric(double m) { metric = m; }
	void		display_metric(double);
	double		get_metric() const { return metric; }
	void		set_reverse(bool on);
	bool		get_reverse() const { return reverse; }
	double		get_bandwidth() const { return bandwidth; }
	void		set_bandwidth(double bw) { bandwidth = bw; }
	int			get_samplerate() const { return samplerate; }

	void		ModulateXmtr(double *, int);
	void		ModulateStereo(double *, double *, int, bool sample_flag = true);
	void		videoText() {}

	void		set_stopflag(bool b) { stopflag = b; }
	bool		get_stopflag() const { return stopflag; }

	unsigned	get_cap(void) const { return cap; }
	enum { CAP_AFC = 1 << 0, CAP_AFC_SR = 1 << 1, CAP_REV = 1 << 2,
	       CAP_IMG = 1 << 3, CAP_BW = 1 << 4, CAP_RX = 1 << 5,
	       CAP_TX = 1 << 6
	};

	virtual void clear_viewer() {}
	virtual void clear_ch(int) {}
	virtual int  viewer_get_freq(int) { return 0; }

	int  symbols;
	int  acc_symbols;
	int  char_symbols;
	int  xmt_symbols;
	int  ovhd_symbols;
	int  acc_samples;
	int  char_samples;
	int  xmt_samples;
	int  ovhd_samples;
};

#endif
