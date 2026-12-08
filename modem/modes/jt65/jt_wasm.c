/*
 * JT65 and JT9 for EasyPal Next: the C ports of WSJT-X's decoders and encoders (jt65_dec.c,
 * jt9_dec.c, packjt.c) behind four entry points for WebAssembly. api.js (jt65.mjs) has the
 * JavaScript side: decode65(), decode9(), encode65(), encode9(). GPL-3.
 */
#include <emscripten/emscripten.h>
#include "jt65_dec.h"

static int clampi(int v, int lo, int hi) { return v < lo ? lo : v > hi ? hi : v; }

/* dd: npts samples at 12 kHz from the start of the minute (changed: decoded signals are
 * subtracted). Writes up to maxout decodes (jt_decode, 52 bytes each) to out. */
EMSCRIPTEN_KEEPALIVE int jt_decode65(float *dd, int npts, int nfa, int nfb, int nfqso, int ntol, int depth, int shorthand,
                                     int submode, jt_decode *out, int maxout)
{
    /* submode: WSJT-X's nsubmode, 0 A, 1 B, 2 C; mode65 = 2**nsubmode */
    jt65_options o = { nfa, nfb, nfqso, ntol, clampi(depth, 1, 3), 0, shorthand, 1 << clampi(submode, 0, 2) };
    return jt65_decode(dd, npts, &o, out, maxout);
}

EMSCRIPTEN_KEEPALIVE int jt_decode9(float *id2, int npts, int nfa, int nfb, int nfqso, int ntol, int depth,
                                    jt_decode *out, int maxout)
{
    jt65_options o = { nfa, nfb, nfqso, ntol, clampi(depth, 1, 3), 0, 0, 1 };
    return jt9_decode(id2, npts, &o, out, maxout);
}

EMSCRIPTEN_KEEPALIVE int jt_gen65(const char *msg, int *tones, char *sent) { return jt65_gen(msg, tones, sent); }
EMSCRIPTEN_KEEPALIVE int jt_gen9(const char *msg, int *tones, char *sent) { return jt9_gen(msg, tones, sent); }
EMSCRIPTEN_KEEPALIVE int jt_decode_size(void) { return (int)sizeof(jt_decode); }
