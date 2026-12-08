// fldigi's modem base class (src/include/modem.h), cut down to what mfsk.cxx uses. fldigi's own
// pulls in the sound card, Morse, the CW ID, waterfall ID and the GUI; this one keeps the members
// and methods with the same names and meanings, and sends the transmitted audio to the shim
// (ModulateXmtr, with fldigi's soft start and stop) instead of a sound card. Code in
// ../fldigi_shim.cpp.
#ifndef _MODEM_H
#define _MODEM_H

#include "../fldigi_shim.h"
#include "misc.h"

#define TWOPI (2.0 * M_PI)
// fldigi's is 65536, for slow CW; MFSK's longest write is a symbol of MFSK4, 2048 samples.
#define OUTBUFSIZE 8192
#define SIGSEARCH 5

class modem {
public:
	static double	frequency;
	static double	tx_frequency;
	static bool	freqlock;
	bool	XMLRPC_CPS_TEST = false;   // fldigi's characters-a-second test, off
protected:
	trx_mode mode;

	bool	stopflag;
	int		fragmentsize;
	int		samplerate;
	bool	reverse;
	int		sigsearch;

	bool	sig_start;
	bool	sig_stop;
	int		sig_smpl;
	int		symlen;

	double	bandwidth;
	double	freqerr;
	double	metric;

	double	outbuf[OUTBUFSIZE];

	// extended s/n reporting (PSKmail's, off)
	double s2n_ncount, s2n_sum, s2n_sum2, s2n_metric;
	bool s2n_valid;

	unsigned cap;
public:
	modem();
	virtual ~modem();

	virtual void init();
	virtual void tx_init () = 0;
	virtual void rx_init () = 0;
	virtual void restart () = 0;
	virtual void rx_flush() {}
	virtual int  tx_process ();
	virtual int  rx_process (const double *, int len) = 0;
	virtual void s2nreport(void) {}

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
	void		set_sigsearch(int n) { sigsearch = n; freqerr = 0.0; }

	void		ModulateXmtr(double *, int);
	void		videoText() {}

	void		set_stopflag(bool b) { stopflag = b; }
	bool		get_stopflag() const { return stopflag; }

	unsigned	get_cap(void) const { return cap; }
	enum { CAP_AFC = 1 << 0, CAP_AFC_SR = 1 << 1, CAP_REV = 1 << 2,
	       CAP_IMG = 1 << 3, CAP_BW = 1 << 4, CAP_RX = 1 << 5,
	       CAP_TX = 1 << 6
	};
};

extern modem *active_modem;

#endif
