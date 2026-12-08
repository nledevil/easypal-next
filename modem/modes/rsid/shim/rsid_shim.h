// easypal-next: what fldigi's RSID (third_party/fldigi/src/rsid/rsid.cxx, unchanged) uses from the
// rest of fldigi: the settings (progdefaults), the active modem (its sample rate, frequency, mode
// and ModulateXmtr), the waterfall's sideband, the GUI and pskmail/KISS notifications, fldigi's
// log macros and libsamplerate. The headers in this folder that rsid.cxx includes all bring in this
// one. Definitions: ../rsid_shim.cpp.
//
// What rsid.cxx reports is caught here: apply() logs "RSID: <name> @ <hz> Hz" for a mode fldigi
// has, or "RSID: <name> unimplemented" for one it hasn't (with no frequency), through
// LOG_VERBOSE; rsid_shim_take() hands those over to ../rsid_wasm.cpp.
#pragma once
#include <cmath>
#include <string>
#include <vector>
#include "globals.h"

#ifndef unlikely
#define unlikely(x) (x)
#endif

// ---- fldigi's configuration.h (progdefaults): the fields rsid.cxx reads. Set for a detector that
// listens across the whole passband and only reports what it hears: fldigi's "Notify only", with
// the warning (notify_rsid) on and nothing else (no squelch, marker, alert or auto disable).
struct fldigi_defaults {
	int sample_converter = 0;
	int RsID_label_type = 1;            // errors allowed in the 15 symbols: fldigi's default, "medium" (1)
	bool rsidWideSearch = true;         // search the whole passband (fldigi's default: around the cursor)
	int rsid_min_bw = 200;
	mode_set_t rsid_rx_modes;           // fldigi: modes whose RSID is ignored when the bit is clear; all set
	mode_set_t rsid_tx_modes;           // likewise for sending
	bool ENABLE_RSID_MATCH = false;
	std::string RSID_MATCH;
	bool rsid_auto_disable = false;
	bool rsid_eot_squelch = false;
	bool disable_rsid_warning_dialog_box = false;
	bool rsid_notify_only = true;
	bool rsid_mark = false;
	int rsid_squelch = 0;
	bool disable_rsid_freq_change = false;
	bool rsid_post = false;
	// the submode settings assigned() reads to pick the RSID sent (fldigi's indexes)
	int rtty_baud = 1, rtty_bits = 0, rtty_shift = 3;   // 45.45 baud, 5 bits, 170 Hz
	bool DOMINOEX_FEC = false;
	int oliviatones = 2, oliviabw = 1;                  // 8 tones, 250 Hz
	int contestiatones = 1, contestiabw = 1;            // 4 tones, 250 Hz
	fldigi_defaults() { rsid_rx_modes.set(); rsid_tx_modes.set(); }
};
extern fldigi_defaults progdefaults;

// ---- fldigi's modem.h: the active modem, as rsid.cxx asks it
class modem {
public:
	trx_mode mode = MODE_PSK31;
	int samplerate = 48000;
	double frequency = 1500;   // where the modem is (receive) and transmits
	bool reverse = false;
	std::vector<float> *out = nullptr;   // where ModulateXmtr puts the transmission
	trx_mode get_mode() const { return mode; }
	int get_samplerate() const { return samplerate; }
	int get_freq() const { return (int)(frequency + 0.5); }
	double get_txfreq_woffset() const { return frequency; }
	bool get_reverse() const { return reverse; }
	void rx_flush() {}
	void ModulateXmtr(double *buf, int len) { if (out) out->insert(out->end(), buf, buf + len); }
};
extern modem *active_modem;

// ---- the waterfall: upper sideband, not reversed (rsid.cxx searches the spectrum as it comes)
struct shim_waterfall { bool Reverse() const { return false; } bool USB() const { return true; } };
extern shim_waterfall *wf;

// ---- fldigi's GUI, notifications and pskmail/KISS hooks: nothing to do here
enum status_timeout { STATUS_CLEAR, STATUS_DIM };
void put_status(const char *msg, double timeout = 0.0, status_timeout action = STATUS_CLEAR);
void notify_rsid(trx_mode mode, double freq);
void notify_rsid_eot(trx_mode mode, double freq);
void note_qrg(bool check, const char *prefix, const char *suffix, trx_mode mode, long long rfc, double afreq);
void init_modem(trx_mode mode, double freq);
void init_modem_squelch(trx_mode mode, double freq);
void pskmail_notify_rsid(trx_mode mode);
void toggleRSID();
void rsid_eot_squelch();
void set_rtty_tab_widgets();
void set_dominoex_tab_widgets();
void set_olivia_tab_widgets();
void set_contestia_tab_widgets();
extern bool mailclient, mailserver;
enum { DISABLED_IO, ARQ_IO, KISS_IO };
extern int data_io_enabled;
#define RSID_KISS_NOTIFY 1
void bcast_rsid_kiss_frame(double freq, int mode, int txfreq, int curmode, int notify);
struct shim_alert { void alert(const std::string &) {} };
extern shim_alert *audio_alert;

// fldigi's qrunner REQ(f, args...) queues f for the GUI thread; here it is called at once.
#define REQ(f, ...) (f)(__VA_ARGS__)
#define ENSURE_THREAD(x) ((void)0)

// ---- fldigi's debug.h: LOG_VERBOSE carries apply()'s reports; the rest are dropped unevaluated
void rsid_shim_log(const char *fmt, ...);
#define LOG_FILE_SOURCE(x)
#define LOG_VERBOSE(...) rsid_shim_log(__VA_ARGS__)
#define LOG_ERROR(...) ((void)0)
#define LOG_INFO(...) ((void)0)
#define LOG_DEBUG(...) ((void)0)

// What rsid.cxx reported since the last call: the RSID's name (fldigi's tag, "MFSK16"), and its
// frequency, or NaN for one fldigi doesn't implement (it reports no frequency for those).
struct rsid_heard { std::string name; double hz; };
std::vector<rsid_heard> rsid_shim_take();
