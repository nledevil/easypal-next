// easypal-next: what fldigi's PSK modem (third_party/fldigi/src/psk/psk.cxx) uses from the rest of
// fldigi: the settings (progdefaults, progStatus), the GUI calls (put_rx_char, put_Status1, ...),
// the waterfall it reads signal power from, and the PSK channel browser. The headers in this folder
// that psk.cxx includes (main.h, fl_digi.h, trx.h, ...) all bring in this one. The definitions are in
// ../psk_shim.cpp. Only what PSK31/63/125 use does anything; the rest are no-ops.
#pragma once
#include <cmath>
#include <string>
#include "globals.h"

#ifndef CLAMP
#define CLAMP(x, low, high) (((x)>(high))?(high):(((x)<(low))?(low):(x)))
#endif
#ifndef unlikely
#define unlikely(x) (x)
#endif
#define EOT 0x04

// ---- fldigi's configuration.h (progdefaults): fldigi's defaults for the fields PSK reads
struct fldigi_defaults {
	bool PSKmailSweetSpot = false;
	double PSKsweetspot = 1500;
	bool StartAtSweetSpot = false;   // fldigi's default is true; here the page sets the frequency
	bool Pskmails2nreport = false;
	int SearchRange = 50;            // Hz searched around a waterfall click for the signal
	double ACQsn = 9.0;              // dB a signal must stand above the noise to be found
	double ServerACQsn = 9.0;
	int ServerOffset = 50, ServerCarrier = 1500, ServerAFCrange = 25;
	bool StatusDim = true;
	double StatusTimeout = 15.0;
	double pilot_power = -30.0;
	bool pskpilot = false;
	bool report_when_visible = false;
	bool softPSK = false;
	int LowFreqCutoff = 0;
	int HighFreqCutoff = 3000;
	double TxOffset = 0;
};
extern fldigi_defaults progdefaults;

// ---- fldigi's status.h (progStatus): the squelch and AFC switches the operator sets
struct fldigi_status {
	bool afconoff = true;
	bool sqlonoff = true;
	double sldrSquelchValue = 5.0;   // fldigi's default squelch level, 0-100
	int carrier = 0;
	bool psk8DCDShortFlag = false;
	bool show_channels = false;
	bool tx_lock = false;
};
extern fldigi_status progStatus;

// ---- fldigi's fl_digi.h, main.h, trx.h, data_io.h
namespace FTextBase { enum { RECV, XMIT }; }
namespace Digiscope { enum scope_mode { PHASE }; }
enum status_timeout { STATUS_CLEAR, STATUS_DIM };
#define GET_TX_CHAR_NODATA -1
#define GET_TX_CHAR_ETX -3
extern bool mailserver, mailclient, bHistory;
void put_rx_char(unsigned int data, int style = FTextBase::RECV);
void put_echo_char(unsigned int data, int style = FTextBase::XMIT);
int get_tx_char();
void put_status(const char *msg, double timeout = 0.0, status_timeout action = STATUS_CLEAR);
void put_Status1(const char *msg, double timeout = 0.0, status_timeout action = STATUS_CLEAR);
void put_Status2(const char *msg, double timeout = 0.0, status_timeout action = STATUS_CLEAR);
void put_MODEstatus(trx_mode mode);
void set_scope_mode(Digiscope::scope_mode md);
void set_phase(double phase, double quality, bool highlight);

// GUI widgets psk.cxx asks about: the channel browser window and fldigi's test-signal window.
struct shim_widget { bool visible() const { return false; } double value() const { return 0; } };
extern shim_widget *dlgViewer, *test_signal_window, *btn_imd_on, *xmtimd;
