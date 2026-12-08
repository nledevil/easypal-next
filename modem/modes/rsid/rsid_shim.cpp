// easypal-next: definitions for shim/rsid_shim.h (what fldigi's rsid.cxx needs from the rest of
// fldigi) and shim/samplerate.h (libsamplerate's interface, with a windowed-sinc resampler).
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <vector>
#include "rsid_shim.h"
#include "samplerate.h"

fldigi_defaults progdefaults;
static modem the_modem;
modem *active_modem = &the_modem;
static shim_waterfall the_wf;
shim_waterfall *wf = &the_wf;
static shim_alert the_alert;
shim_alert *audio_alert = &the_alert;
bool mailclient = false, mailserver = false;
int data_io_enabled = DISABLED_IO;

void put_status(const char *, double, status_timeout) {}
void notify_rsid(trx_mode, double) {}
void notify_rsid_eot(trx_mode, double) {}
void note_qrg(bool, const char *, const char *, trx_mode, long long, double) {}
void init_modem(trx_mode, double) {}
void init_modem_squelch(trx_mode, double) {}
void pskmail_notify_rsid(trx_mode) {}
void toggleRSID() {}
void rsid_eot_squelch() {}
void set_rtty_tab_widgets() {}
void set_dominoex_tab_widgets() {}
void set_olivia_tab_widgets() {}
void set_contestia_tab_widgets() {}
void bcast_rsid_kiss_frame(double, int, int, int, int) {}

// ---------------------------------------------------------------- what apply() reports
static std::vector<rsid_heard> heard;

void rsid_shim_log(const char *fmt, ...) {
	char msg[128];
	va_list ap;
	va_start(ap, fmt);
	vsnprintf(msg, sizeof msg, fmt, ap);
	va_end(ap);
	// "RSID: MFSK16 @ 1500.0 Hz" (a mode fldigi has) or "RSID: SSTV unimplemented"
	char name[64];
	double hz;
	if (sscanf(msg, "RSID: %63s @ %lf Hz", name, &hz) == 2) heard.push_back({ name, hz });
	else if (sscanf(msg, "RSID: %63s unimplemented", name) == 1) heard.push_back({ name, NAN });
}

std::vector<rsid_heard> rsid_shim_take() {
	std::vector<rsid_heard> out;
	out.swap(heard);
	return out;
}

// ---------------------------------------------------------------- the resampler
// Each output sample is the input around its time weighted by a Blackman-windowed sinc, ZEROS
// zero crossings each side at the lower of the two rates. The input not yet used up is kept.
namespace {
const int ZEROS = 12;
const double CUTOFF = 0.92;   // of the lower rate's Nyquist frequency
}

struct SRC_STATE_tag {
	double ratio = 1.0;
	std::vector<float> buf;   // input, from HALF samples before the next output's time
	double pos = 0;           // the next output's time, in input samples from buf[0]
	int half = 0;             // input samples each side the kernel reaches
	double fc = 0.5;          // cutoff, cycles per input sample
	void setup(double r) {
		ratio = r;
		double scale = r < 1 ? r : 1.0;
		fc = 0.5 * CUTOFF * scale;
		half = (int)std::ceil(ZEROS / scale);
		buf.assign(half, 0.0f);
		pos = half;
	}
	double kernel(double x) const {
		if (std::fabs(x) >= half) return 0;
		double s = x == 0 ? 2 * fc : std::sin(2 * M_PI * fc * x) / (M_PI * x);
		double w = 0.42 + 0.5 * std::cos(M_PI * x / half) + 0.08 * std::cos(2 * M_PI * x / half);
		return s * w;
	}
};

SRC_STATE *src_new(int, int, int *error) {
	if (error) *error = 0;
	SRC_STATE *s = new SRC_STATE;
	s->setup(1.0);
	return s;
}

SRC_STATE *src_delete(SRC_STATE *s) { delete s; return nullptr; }

int src_reset(SRC_STATE *s) { s->setup(s->ratio); return 0; }

int src_set_ratio(SRC_STATE *s, double r) {
	if (!(r > 0)) return 1;
	if (r != s->ratio) s->setup(r);
	return 0;
}

const char *src_strerror(int error) { return error ? "resampler error" : "no error"; }

int src_process(SRC_STATE *s, SRC_DATA *d) {
	if (d->src_ratio > 0 && d->src_ratio != s->ratio) s->setup(d->src_ratio);
	s->buf.insert(s->buf.end(), d->data_in, d->data_in + d->input_frames);
	d->input_frames_used = d->input_frames;
	long gen = 0;
	const double step = 1.0 / s->ratio;
	while (gen < d->output_frames && s->pos + s->half < (double)s->buf.size()) {
		int c = (int)s->pos;
		double acc = 0;
		for (int i = c - s->half + 1; i <= c + s->half; i++) acc += s->buf[i] * s->kernel(s->pos - i);
		d->data_out[gen++] = (float)acc;   // the kernel's taps sum to 1: unity gain in the passband
		s->pos += step;
	}
	d->output_frames_gen = gen;
	int drop = (int)s->pos - s->half;
	if (drop > 0) {
		s->buf.erase(s->buf.begin(), s->buf.begin() + drop);
		s->pos -= drop;
	}
	return 0;
}
