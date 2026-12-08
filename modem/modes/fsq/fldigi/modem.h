// fldigi's modem base class (src/include/modem.h), cut down to what fsq.cxx and ifkp.cxx use.
// fldigi's own pulls in the sound card, Morse, the CW ID, waterfall ID and the GUI; this one keeps
// the members and methods with the same names and meanings (FSQ's virtuals among them), and sends
// the transmitted audio to the shim (ModulateXmtr) instead of a sound card. One difference:
// frequency and tx_frequency are each modem's own here (fldigi's are static, shared by its one
// modem at a time), so a transmitter can be made without moving the receiver. Code in
// ../fldigi_shim.cpp.
#ifndef _MODEM_H
#define _MODEM_H

#include "../fldigi_shim.h"
#include "misc.h"
#include "gfft.h"

#define TWOPI (2.0 * M_PI)
#define OUTBUFSIZE 16384   // fldigi's is 65536, for slow CW; FSQ's and IFKP's longest symbol is 8192 samples

class modem {
public:
	double	frequency;
	double	tx_frequency;
protected:
	trx_mode mode;

	bool	stopflag;
	int		fragmentsize;
	int		samplerate;
	bool	reverse;

	double	bandwidth;
	double	metric;

	unsigned cap;

	double outbuf[OUTBUFSIZE];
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

	trx_mode	get_mode() const { return mode; }
	virtual void	set_freq(double);
	int		get_freq() const { return (int)( frequency + 0.5 ); }
	double		get_txfreq() const { return tx_frequency; }
	void		set_metric(double m) { metric = m; }
	void		display_metric(double);
	double		get_metric() const { return metric; }
	double		get_bandwidth() const { return bandwidth; }
	void		set_bandwidth(double bw) { bandwidth = bw; }
	int			get_samplerate() const { return samplerate; }

	void		ModulateXmtr(double *, int);
	void		videoText() {}

	void		set_stopflag(bool b) { stopflag = b; }
	bool		get_stopflag() const { return stopflag; }

	unsigned	get_cap(void) const { return cap; }
	enum { CAP_AFC = 1 << 0, CAP_AFC_SR = 1 << 1, CAP_REV = 1 << 2,
	       CAP_IMG = 1 << 3, CAP_BW = 1 << 4, CAP_RX = 1 << 5,
	       CAP_TX = 1 << 6
	};

// ifkp mode
	virtual void		ifkp_send_image(std::string s = "", bool grey = false) {}
	virtual void		ifkp_send_avatar() {}
	virtual void		m_ifkp_send_avatar() {}

// fsq mode
	bool    fsq_tx_image;
	virtual double		fsq_xmtdelay() { return 0; }
	virtual void		send_ack(std::string relay) {}
	virtual void		fsq_send_image(std::string s) {}
	virtual std::string fsq_mycall() { return ""; }
	virtual bool		fsq_squelch_open() { return false; }
	virtual void		fsq_transmit(void *) {}
	virtual bool		fsq_is_rx() { return false; }
};

#endif
