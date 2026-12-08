// easypal-next: replaces libsamplerate's samplerate.h for fldigi's RSID, which resamples the
// sound card's audio (48 kHz here) to its 11025 Hz with it. The same calls and structures, with
// one converter behind them: a windowed-sinc interpolator (../rsid_shim.cpp), its cutoff just
// under the lower rate's Nyquist frequency so nothing above 5.5 kHz folds into the passband.
#pragma once

typedef struct SRC_STATE_tag SRC_STATE;

typedef struct {
	const float *data_in;
	float *data_out;
	long input_frames, output_frames;
	long input_frames_used, output_frames_gen;
	int end_of_input;
	double src_ratio;   // output rate / input rate
} SRC_DATA;

enum { SRC_SINC_BEST_QUALITY = 0, SRC_SINC_MEDIUM_QUALITY = 1, SRC_SINC_FASTEST = 2, SRC_ZERO_ORDER_HOLD = 3, SRC_LINEAR = 4 };

SRC_STATE *src_new(int converter_type, int channels, int *error);
SRC_STATE *src_delete(SRC_STATE *state);
int src_process(SRC_STATE *state, SRC_DATA *data);
int src_reset(SRC_STATE *state);
int src_set_ratio(SRC_STATE *state, double new_ratio);
const char *src_strerror(int error);
