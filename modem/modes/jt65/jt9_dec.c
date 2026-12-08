/*
 * The JT9 decoder (JT9-1): a C port of WSJT-X's Fortran (commit b4f9a43, GPL-3), vendored
 * unchanged in third_party/wsjtx/lib as the reference:
 *
 *   symspec.f90, nuttal_window.f90   the half-symbol spectra ss() WSJT-X keeps as audio comes in
 *   jt9_decode.f90 (decode)           candidates at the RX frequency, then over the band
 *   sync9.f90, jt9sync.f90            sync strength and the red curve
 *   softsym.f90, downsam9.f90, peakdt9.f90, getlags.f90, afc9.f90, fchisq.f90, twkfreq.f90,
 *   symspec2.f90, chkss2.f90, interleave9.f90   soft symbols
 *   jt9fano.f90                       the metric table; its fano232.f90 is a Fortran translation of
 *                                     Phil Karn's Fano decoder, used here in its C original, the
 *                                     fano.c WSJT-X ships with wsprd (same K=32 r=1/2 code)
 *
 * Here ss() is computed in one go from the period's audio instead of half-symbol by half-symbol.
 * WSJT-X's JT9 submodes (JT9 B-H, decode9w) are not ported: JT9-1 is the HF one.
 */
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <complex.h>
#include "jt_fft.h"
#include "jt65_dec.h"
#include "packjt.h"
#include "fano.h"

extern int igray_(int *n0, int *idir);

#define NSMAX 6827
#define NHSYM 184
#define NFFT3 16384
#define NFFT1 653184
#define NZ2 1512
#define NZ3 1360

static const int ii[16] = { 1,2,5,10,16,23,33,35,51,52,55,60,66,73,83,85 };
static const int ii2[16] = { 1,3,9,19,31,45,65,69,101,103,109,119,131,145,165,169 };
const int jt9_isync[85] = {
    1,1,0,0,1,0,0,0,0,1,0,0,0,0,0,1,0,0,0,0, 0,0,1,0,0,0,0,0,0,0,0,0,1,0,1,0,0,0,0,0,
    0,0,0,0,0,0,0,0,0,0,1,1,0,0,1,0,0,0,0,1, 0,0,0,0,0,1,0,0,0,0,0,0,1,0,0,0,0,0,0,0,
    0,0,1,0,1 };

static float *ss9;   /* ss(184,NSMAX) */
#define SS9(j, i) ss9[(size_t)((i) - 1) * NHSYM + ((j) - 1)]

/* ---------------------------------------------------------------- symspec (the ss part) */
static void symspec_ss(const float *id2, int npts, int nzhsym)
{
    static float w3[NFFT3], xc[NFFT3];
    static float complex cx[NFFT3 / 2 + 1];
    static int first = 1;
    if (first) {   /* nuttal_window.f90 */
        float pi = 4.0f * atanf(1.0f);
        for (int i = 1; i <= NFFT3; i++)
            w3[i - 1] = 0.3635819f - 0.4891775f * cosf(2 * pi * (i - 1) / NFFT3) + 0.1365995f * cosf(4 * pi * (i - 1) / NFFT3)
                        - 0.0106411f * cosf(6 * pi * (i - 1) / NFFT3);
        first = 0;
    }
    const int jstep = 6912 / 2;
    const float fac0 = 0.1f, df3 = 12000.0f / NFFT3, fac = (1.0f / NFFT3) * (1.0f / NFFT3);
    int iz = (int)lroundf(5000.0f / df3);
    if (iz > NSMAX) iz = NSMAX;
    memset(ss9, 0, sizeof(float) * (size_t)NHSYM * NSMAX);
    for (int ihsym = 1; ihsym <= nzhsym; ihsym++) {
        int ja = ihsym * jstep;
        for (int i = 0; i <= NFFT3 - 1; i++) {
            int j = ja + i - (NFFT3 - 1);
            xc[i] = (j >= 1 && j <= npts) ? fac0 * id2[j - 1] : 0.0f;
            xc[i] *= w3[i];   /* bLowSidelobes, WSJT-X's default */
        }
        jt_r2c(xc, cx, NFFT3);
        for (int i = 1; i <= iz; i++) {
            float complex c = cx[i - 1];
            SS9(ihsym, i) = fac * (crealf(c) * crealf(c) + cimagf(c) * cimagf(c));
        }
    }
}

/* ---------------------------------------------------------------- sync9 */
static void sync9(int nzhsym, int lag1, int lag2, int ia, int ib, float *ccfred, float *red2)
{
    static float ss1[NHSYM + 1], savg[NSMAX + 1], savg2[NSMAX + 1], sq[NSMAX + 1];
    float smo[31];   /* smo(-5:25) */
    memset(ccfred, 0, sizeof(float) * (NSMAX + 1));
    for (int i = ia; i <= ib; i++) {
        for (int j = 1; j <= nzhsym; j++) ss1[j] = SS9(j, i);
        float xmed = jt_pctile(&ss1[1], nzhsym, 40);
        for (int j = 1; j <= NHSYM; j++) ss1[j] = (j <= nzhsym ? SS9(j, i) : 0.0f) / xmed - 1.0f;
        for (int j = 1; j <= nzhsym; j++) if (ss1[j] > 3.0f) ss1[j] = 3.0f;
        float sbase = jt_pctile(&ss1[1], nzhsym, 45);
        for (int j = 1; j <= NHSYM; j++) ss1[j] -= sbase;
        float smax = 0;
        for (int lag = lag1; lag <= lag2; lag++) {
            float sum1 = 0;
            for (int j = 1; j <= 16; j++) {
                int k = ii2[j - 1] + lag;
                if (k >= 1 && k <= nzhsym) sum1 += ss1[k];
            }
            if (sum1 > smax) smax = sum1;
        }
        ccfred[i] = smax;
    }
    float xmed = jt_pctile(&ccfred[ia], ib - ia + 1, 50);
    if (xmed <= 0.0f) xmed = 1.0f;
    for (int i = 1; i <= NSMAX; i++) ccfred[i] = 2.0f * ccfred[i] / xmed;
    memset(savg, 0, sizeof savg);
    for (int j = 1; j <= nzhsym; j++) for (int i = ia; i <= ib; i++) savg[i] += SS9(j, i);
    for (int i = ia; i <= ib; i++) savg[i] /= nzhsym;
    for (int j = 0; j <= 20; j++) smo[j + 5] = 1.0f / 21.0f;
    for (int j = -5; j <= -1; j++) smo[j + 5] = -(1.0f / 21.0f) * (21.0f / 10.0f);
    for (int j = 21; j <= 25; j++) smo[j + 5] = smo[0];
    for (int i = ia; i <= ib; i++) {
        float sm = 0;
        for (int j = -5; j <= 25; j++) if (i + j >= 1 && i + j < NSMAX) sm += smo[j + 5] * savg[i + j];
        savg2[i] = sm;
        sq[i] = sm * sm;
    }
    float sq0 = jt_pctile(&sq[ia], ib - ia + 1, 20);
    float rms = sqrtf(sq0);
    for (int i = ia; i <= ib; i++) savg2[i] /= 5.0f * rms;
    memset(red2, 0, sizeof(float) * (NSMAX + 1));
    for (int i = ia + 11; i <= ib - 10; i++) {
        float ref = fmaxf(savg2[i - 10], savg2[i + 10]);
        red2[i] = savg2[i] - ref;
        if (red2[i] < -99.0f) red2[i] = -99.0f;
        if (red2[i] > 99.0f) red2[i] = 99.0f;
    }
}

/* ---------------------------------------------------------------- downsam9, peakdt9 */
static float complex *c1_9;   /* c1(0:NFFT1/2) */
static float s9[5001];

static void downsam9(const float *id2, int npts8, int nsps8, int *newdat, int nspsd, float fpk, float complex *c2)
{
    const float df1 = 12000.0f / NFFT1;
    int npts = 8 * npts8;
    if (npts > NFFT1) npts = NFFT1;
    if (!c1_9) c1_9 = malloc(sizeof(float complex) * (NFFT1 / 2 + 1));
    if (*newdat) {
        float *x1 = calloc(NFFT1, sizeof(float));
        memcpy(x1, id2, sizeof(float) * npts);
        jt_r2c(x1, c1_9, NFFT1);
        free(x1);
        int nadd = (int)(1.0f / df1);
        for (int i = 1; i <= 5000; i++) {
            int j = (int)((i - 1) / df1);
            s9[i] = 0;
            for (int n = 1; n <= nadd; n++) {
                j++;
                s9[i] += crealf(c1_9[j]) * crealf(c1_9[j]) + cimagf(c1_9[j]) * cimagf(c1_9[j]);
            }
        }
        *newdat = 0;
    }
    (void)nsps8; (void)nspsd;
    int nh2 = NZ2 / 2, nf = (int)lroundf(fpk), i0 = (int)(fpk / df1), nw = 100;
    int ia = nf - nw < 1 ? 1 : nf - nw, ib = nf + nw > 5000 ? 5000 : nf + nw;
    float avenoise = jt_pctile(&s9[ia], ib - ia + 1, 40);
    float fac = sqrtf(1.0f / avenoise);
    for (int i = 0; i <= NZ2 - 1; i++) {
        int j = i0 + i;
        if (i > nh2) j -= NZ2;
        c2[i] = (j >= 0 && j <= NFFT1 / 2) ? fac * c1_9[j] : 0.0f;
    }
    jt_c2c(c2, NZ2, +1);
}

static void peakdt9(const float complex *c2, int nsps8, int nspsd, float complex *c3, float *xdt)
{
    static float p[3301];
    memset(p, 0, sizeof p);
    int i0 = 5 * nspsd;
    for (int i = 0; i <= NZ2 - 1; i++) {
        float complex z = 0;
        for (int k = (i - (nspsd - 1) > 0 ? i - (nspsd - 1) : 0); k <= i; k++) z += c2[k];
        z *= 1.e-3f;
        p[i0 + i] = crealf(z) * crealf(z) + cimagf(z) * cimagf(z);
    }
    const int lag0 = 123, lag1 = 39, lag2 = 291;   /* getlags.f90, nsps8 = 864 */
    (void)nsps8;
    float tsymbol = 864 / 1500.0f, dtlag = tsymbol / nspsd, smax = 0;
    int lagpk = 0;
    for (int lag = lag1; lag <= lag2; lag++) {
        float sum0 = 0, sum1 = 0;
        int j = -nspsd;
        for (int i = 1; i <= 85; i++) {
            j += nspsd;
            if (jt9_isync[i - 1] == 1) sum1 += p[j + lag]; else sum0 += p[j + lag];
        }
        float ssv = (sum1 / 16.0f) / (sum0 / 69.0f) - 1.0f;
        if (ssv > smax) { smax = ssv; lagpk = lag; }
    }
    *xdt = (lagpk - lag0) * dtlag;
    for (int i = 0; i <= NZ3 - 1; i++) {
        int j = i + lagpk - i0 - nspsd + 1;
        c3[i] = (j >= 0 && j < NZ2) ? c2[j] : 0.0f;
    }
}

/* ---------------------------------------------------------------- twkfreq, fchisq, afc9 */
static void twkfreq(const float complex *c3, float complex *c4, int npts, float fsample, const float *a)
{
    const float twopi = 6.283185307f;
    float complex w = 1.0f;
    float x0 = 0.5f * (npts + 1), s = 2.0f / npts;
    for (int i = 1; i <= npts; i++) {
        float x = s * (i - x0), p2 = 1.5f * x * x - 0.5f;
        float dphi = (a[1] + x * a[2] + p2 * a[3]) * (twopi / fsample);
        float complex wstep = cosf(dphi) + I * sinf(dphi);
        w = w * wstep;
        c4[i - 1] = w * c3[i - 1];
    }
}

static float fq_a1 = 99, fq_a2 = 99, fq_a3 = 99;
static float fchisq(const float complex *c3, int npts, float fsample, const float *a)
{
    static float complex c4[85 * 16];
    if (a[1] != fq_a1 || a[2] != fq_a2 || a[3] != fq_a3) {
        fq_a1 = a[1]; fq_a2 = a[2]; fq_a3 = a[3];
        twkfreq(c3, c4, npts, fsample, a);
    }
    float sum1 = 0, sum0 = 0;
    int k = -1;
    for (int i = 1; i <= 85; i++) {
        float complex z = 0;
        for (int j = 1; j <= 16; j++) { k++; z += c4[k]; }
        float pp = crealf(z) * crealf(z) + cimagf(z) * cimagf(z);
        if (jt9_isync[i - 1] == 1) sum1 += pp; else sum0 += pp;
    }
    return -(sum1 / 10000.0f);
}

/* c3a(0:1359) */
static void shft(const float complex *c3a, float a3a, float *a3, float complex *c3)
{
    *a3 = a3a;
    int n = (int)lroundf(*a3);
    for (int i = 0; i < NZ3; i++) c3[i] = c3a[(((i + n) % NZ3) + NZ3) % NZ3];
    if (n > 0) for (int i = NZ3 - n; i < NZ3; i++) c3[i] = 0;
    /* n < 0: shft in afc9.f90 zeroes c3(:n-1), which is empty, so nothing (kept as WSJT-X). */
}

static void afc9(float complex *c3a, int npts, float fsample, float *a, float *syncpk)
{
    static float complex c3[NZ2];
    float deltaa[4] = { 0, 1.736f, 1.736f, 1.0f };
    a[1] = 0; a[2] = 0; a[3] = 0;
    fq_a1 = fq_a2 = fq_a3 = 99;   /* a new candidate: fchisq's saved spectrum is another signal's */
    const int nterms = 3;
    float chisqr = 0, chisqr0 = 1.e6f;
    memcpy(c3, c3a, sizeof(float complex) * NZ3);
    float a3 = a[3];
    for (int iter = 1; iter <= 4; iter++) {
        for (int j = 1; j <= nterms; j++) {
            if (a[3] != a3) shft(c3a, a[3], &a3, c3);
            float chisq1 = fchisq(c3, npts, fsample, a), chisq2, chisq3;
            float fn = 0, delta = deltaa[j];
            do {
                a[j] += delta;
                if (a[3] != a3) shft(c3a, a[3], &a3, c3);
                chisq2 = fchisq(c3, npts, fsample, a);
            } while (chisq2 == chisq1);
            if (chisq2 > chisq1) {
                delta = -delta;
                a[j] += delta;
                float tmp = chisq1; chisq1 = chisq2; chisq2 = tmp;
            }
            for (;;) {
                fn += 1.0f;
                a[j] += delta;
                if (a[3] != a3) shft(c3a, a[3], &a3, c3);
                chisq3 = fchisq(c3, npts, fsample, a);
                if (chisq3 < chisq2) { chisq1 = chisq2; chisq2 = chisq3; } else break;
            }
            delta = delta * (1.0f / (1.0f + (chisq1 - chisq2) / (chisq3 - chisq2)) + 0.5f);
            a[j] -= delta;
            if (j < 3) deltaa[j] = deltaa[j] * fn / 3.0f;
        }
        if (a[3] != a3) shft(c3a, a[3], &a3, c3);
        chisqr = fchisq(c3, npts, fsample, a);
        if (chisqr / chisqr0 > 0.99f) break;
        chisqr0 = chisqr;
    }
    *syncpk = -chisqr;
    memcpy(c3a, c3, sizeof(float complex) * NZ3);
}

/* ---------------------------------------------------------------- symspec2, interleave9, softsym */
static float ss2[9 * 85];   /* ss2(0:8,85): the last candidate's symbol spectra, kept for jt9_snr */
static void symspec2(float complex *c5, int nz3, int nsps8, int nspsd, float fsample, float *snrdb, float *schk,
                     signed char *soft)
{
    static float ss3[8 * 69];   /* ss3(0:7,69) */
#define SS2(i, j) ss2[((j) - 1) * 9 + (i)]
#define SS3(i, j) ss3[((j) - 1) * 8 + (i)]
    float aa[4] = { 0, -1500.0f / nsps8, 0, 0 };
    const float scale = 10.0f;
    for (int i = 0; i <= 8; i++) {
        if (i >= 1) twkfreq(c5, c5, nz3, fsample, aa);
        int m = 0, k = -1;
        for (int j = 1; j <= 85; j++) {
            float complex z = 0;
            for (int n = 1; n <= nspsd; n++) { k++; z += c5[k]; }
            SS2(i, j) = crealf(z) * crealf(z) + cimagf(z) * cimagf(z);
            if (i >= 1 && jt9_isync[j - 1] == 0) { m++; SS3(i - 1, m) = SS2(i, j); }
        }
    }
    /* chkss2 */
    float ave = 0;
    for (int i = 0; i < 9 * 85; i++) ave += ss2[i];
    ave /= 9 * 85;
    float s1 = 0;
    for (int i = 1; i <= 16; i++) { int j = ii[i - 1]; if (j <= 85) s1 += SS2(0, j) / ave - 1.0f; }
    *schk = s1 / 16.0f;

    float ssum = 0, sig = 0;
    for (int j = 1; j <= 69; j++) {
        float smax = 0;
        for (int i = 0; i <= 7; i++) { smax = fmaxf(smax, SS3(i, j)); ssum += SS3(i, j); }
        sig += smax;
        ssum -= smax;
    }
    float ave3 = ssum / (69 * 7);
    for (int i = 0; i < 8 * 69; i++) ss3[i] /= ave3;
    sig /= 69.0f;
    float t = fmaxf(1.0f, sig - 1.0f);
    *snrdb = jt_db(t) - 61.3f;
    int k = 0;
    for (int j = 1; j <= 69; j++) {
        for (int m = 2; m >= 0; m--) {
            float r1, r0;
            if (m == 2) {
                r1 = fmaxf(fmaxf(SS3(4, j), SS3(5, j)), fmaxf(SS3(6, j), SS3(7, j)));
                r0 = fmaxf(fmaxf(SS3(0, j), SS3(1, j)), fmaxf(SS3(2, j), SS3(3, j)));
            } else if (m == 1) {
                r1 = fmaxf(fmaxf(SS3(2, j), SS3(3, j)), fmaxf(SS3(4, j), SS3(5, j)));
                r0 = fmaxf(fmaxf(SS3(0, j), SS3(1, j)), fmaxf(SS3(6, j), SS3(7, j)));
            } else {
                r1 = fmaxf(fmaxf(SS3(1, j), SS3(2, j)), fmaxf(SS3(4, j), SS3(7, j)));
                r0 = fmaxf(fmaxf(SS3(0, j), SS3(3, j)), fmaxf(SS3(5, j), SS3(6, j)));
            }
            int i4 = (int)lroundf(scale * (r1 - r0));
            if (i4 < -127) i4 = -127;
            if (i4 > 127) i4 = 127;
            soft[k++] = (signed char)i4;
        }
    }
#undef SS2
#undef SS3
}

static int j0_9[206];
static void interleave9_init(void)
{
    int k = -1;
    for (int i = 0; i <= 255; i++) {
        int m = i, n = m & 1;
        n = 2 * n + ((m / 2) & 1); n = 2 * n + ((m / 4) & 1); n = 2 * n + ((m / 8) & 1);
        n = 2 * n + ((m / 16) & 1); n = 2 * n + ((m / 32) & 1); n = 2 * n + ((m / 64) & 1);
        n = 2 * n + ((m / 128) & 1);
        if (n <= 205) j0_9[++k] = n;
    }
}
static void interleave9(const signed char *ia, int ndir, signed char *ib)
{
    if (ndir > 0) for (int i = 0; i <= 205; i++) ib[j0_9[i]] = ia[i];
    else for (int i = 0; i <= 205; i++) ib[i] = ia[j0_9[i]];
}

static void softsym(const float *id2, int npts8, int nsps8, int *newdat, float fpk, float *syncpk, float *snrdb,
                    float *xdt, float *freq, float *drift, float *schk, signed char *soft)
{
    static float complex c2[NZ2], c3[NZ2], c5[NZ2];
    signed char scrambled[207];
    float a[4];
    const int nspsd = 16, ndown = nsps8 / nspsd;
    downsam9(id2, npts8, nsps8, newdat, nspsd, fpk, c2);
    peakdt9(c2, nsps8, nspsd, c3, xdt);
    float fsample = 1500.0f / ndown;
    afc9(c3, NZ3, fsample, a, syncpk);
    *freq = fpk - a[1];
    *drift = -2.0f * a[2];
    a[3] = 0;
    twkfreq(c3, c5, NZ3, fsample, a);
    symspec2(c5, NZ3, nsps8, nspsd, fsample, snrdb, schk, scrambled);
    interleave9(scrambled, -1, soft);
}

/* ---------------------------------------------------------------- the S/N report (ours, not WSJT-X's)
 * symspec2's snrdb, db(sig - 1) - 61.3 with sig the average of each data symbol's strongest tone,
 * reads 2-4 dB below the true S/N, and so does WSJT-X's, which is the same arithmetic. downsam9
 * scales the audio so that the noise in a 1 Hz slice is 1, which makes a bin of ss2 (a symbol's
 * power at one tone) hold N = 16 * 1512 / 54 / q * NFFT1 / npts of noise (q = 0.96, the 40th
 * percentile downsam9 takes for the mean), 495 for 52 s of audio. sig is not divided by that (the
 * "- 1" assumes it is), so it carries the noise in the strongest of 8 bins, about 2.7 N, which sets
 * a floor near -30 dB under the readings; and a tone of S/N x in 2500 Hz adds 1440 x N to it
 * (Es/N0 = 2500 Ts x, Ts = 0.576 s), i.e. db 58.4 + x for 52 s, not 61.3 + x: 2.9 dB low on top.
 * So once a message has decoded, its S/N is measured the way WSJT-X's FT8 decoder measures its
 * own, from the decoded tones: S/N = (P - N) / N / 1440, P the average power at the sent tones.
 * softsym runs again at the decoded frequency first: the candidate that decoded can be a few Hz
 * off (the search starts below the signal), and then peakdt9's timing is off too, which smears the
 * tones into each other. N is the average of the 8 tones not sent, or, if that is more, the N
 * above: 1-3% of a strong signal still leaks into the other tones (the 27.8 Hz band c2 keeps
 * ends at the top tone), which made -10 dB read about -12 and 0 dB about -7. The measured N stays for
 * audio with less noise than downsam9 assumes (a minute that started in silence). The decode
 * itself is WSJT-X's: only the report changes. */
static float jt9_snr(const float *id2, int npts8, int nsps8, int *newdat, float freq, const char *msg)
{
    static signed char soft[207];
    float syncpk, snrdb, xdt, f, drift, schk;
    softsym(id2, npts8, nsps8, newdat, freq, &syncpk, &snrdb, &xdt, &f, &drift, &schk, soft);
    int itone[85];
    char sent[28];
    jt9_gen(msg, itone, sent);
    float sig = 0, noise = 0;
    for (int j = 0; j < 85; j++)
        for (int i = 0; i <= 8; i++) {
            if (i == itone[j]) sig += ss2[j * 9 + i]; else noise += ss2[j * 9 + i];
        }
    sig /= 85.0f;
    noise /= 85.0f * 8.0f;
    int npts = 8 * npts8 < NFFT1 ? 8 * npts8 : NFFT1;
    float n0 = 472.6f * NFFT1 / npts;   /* measured on noise alone: 494.7 for npts = 624000 */
    if (noise > n0) noise = n0;
    float esn0 = noise > 0 ? (sig - noise) / noise : 0;
    /* + 0.5 dB: what the symbol sums miss of the signal (timing on a 1/16-symbol grid, the leftover
     * frequency error), the average shortfall measured from 0 to -26 dB */
    float db = jt_db(esn0 > 1e-3f ? esn0 : 1e-3f) - jt_db(1440.0f) + 0.5f;
    return db < -30.0f ? -30.0f : db;
}

/* ---------------------------------------------------------------- jt9fano */
static const float xx0[256] = {
    1.000f, 1.000f, 1.000f, 1.000f, 1.000f, 1.000f, 1.000f, 1.000f,
    1.000f, 1.000f, 1.000f, 1.000f, 1.000f, 1.000f, 1.000f, 1.000f,
    1.000f, 1.000f, 1.000f, 1.000f, 1.000f, 1.000f, 1.000f, 1.000f,
    1.000f, 1.000f, 1.000f, 1.000f, 1.000f, 1.000f, 1.000f, 1.000f,
    1.000f, 1.000f, 1.000f, 1.000f, 1.000f, 1.000f, 1.000f, 1.000f,
    1.000f, 1.000f, 1.000f, 1.000f, 1.000f, 1.000f, 1.000f, 1.000f,
    0.988f, 1.000f, 0.991f, 0.993f, 1.000f, 0.995f, 1.000f, 0.991f,
    1.000f, 0.991f, 0.992f, 0.991f, 0.990f, 0.990f, 0.992f, 0.996f,
    0.990f, 0.994f, 0.993f, 0.991f, 0.992f, 0.989f, 0.991f, 0.987f,
    0.985f, 0.989f, 0.984f, 0.983f, 0.979f, 0.977f, 0.971f, 0.975f,
    0.974f, 0.970f, 0.970f, 0.970f, 0.967f, 0.962f, 0.960f, 0.957f,
    0.956f, 0.953f, 0.942f, 0.946f, 0.937f, 0.933f, 0.929f, 0.920f,
    0.917f, 0.911f, 0.903f, 0.895f, 0.884f, 0.877f, 0.869f, 0.858f,
    0.846f, 0.834f, 0.821f, 0.806f, 0.790f, 0.775f, 0.755f, 0.737f,
    0.713f, 0.691f, 0.667f, 0.640f, 0.612f, 0.581f, 0.548f, 0.510f,
    0.472f, 0.425f, 0.378f, 0.328f, 0.274f, 0.212f, 0.146f, 0.075f,
    0.000f, -0.079f, -0.163f, -0.249f, -0.338f, -0.425f, -0.514f, -0.606f,
    -0.706f, -0.796f, -0.895f, -0.987f, -1.084f, -1.181f, -1.280f, -1.376f,
    -1.473f, -1.587f, -1.678f, -1.790f, -1.882f, -1.992f, -2.096f, -2.201f,
    -2.301f, -2.411f, -2.531f, -2.608f, -2.690f, -2.829f, -2.939f, -3.058f,
    -3.164f, -3.212f, -3.377f, -3.463f, -3.550f, -3.768f, -3.677f, -3.975f,
    -4.062f, -4.098f, -4.186f, -4.261f, -4.472f, -4.621f, -4.623f, -4.608f,
    -4.822f, -4.870f, -4.652f, -4.954f, -5.108f, -5.377f, -5.544f, -5.995f,
    -5.632f, -5.826f, -6.304f, -6.002f, -6.559f, -6.369f, -6.658f, -7.016f,
    -6.184f, -7.332f, -6.534f, -6.152f, -6.113f, -6.288f, -6.426f, -6.313f,
    -9.966f, -6.371f, -9.966f, -7.055f, -9.966f, -6.629f, -6.313f, -9.966f,
    -5.858f, -9.966f, -9.966f, -9.966f, -9.966f, -9.966f, -9.966f, -9.966f,
    -9.966f, -9.966f, -9.966f, -9.966f, -9.966f, -9.966f, -9.966f, -9.966f,
    -9.966f, -9.966f, -9.966f, -9.966f, -9.966f, -9.966f, -9.966f, -9.966f,
    -9.966f, -9.966f, -9.966f, -9.966f, -9.966f, -9.966f, -9.966f, -9.966f,
    -9.966f, -9.966f, -9.966f, -9.966f, -9.966f, -9.966f, -9.966f, -9.966f,
    -9.966f, -9.966f, -9.966f, -9.966f, -9.966f, -9.966f, -9.966f, -9.966f,
};
static int mettab9[2][256];   /* mettab(-128:127,0:1) as [bit][symbol + 128], fano.c's layout */

static void jt9fano_init(void)
{
    const float bias = 0.5f, scale = 50;
    const int ib = 160, slope = 2;
    int m0[256];   /* mettab(i-128,0) */
    for (int i = 0; i <= 255; i++) {
        m0[i] = (int)lroundf(scale * (xx0[i] - bias));
        if (i > ib) m0[i] = m0[ib] - slope * (i - ib);
        mettab9[0][i] = m0[i];
        if (i >= 1) mettab9[1][128 - i + 128] = m0[i];
    }
    mettab9[1][0] = mettab9[1][1];
}

static void jt9fano(const signed char *soft, int limit, char msg[23])
{
    unsigned char symbols[2 * 103], data[13];
    unsigned int metric, cycles, maxnp;
    const int nbits = 72, ndelta = (int)lroundf(3.4f * 50);
    msg[0] = 0;
    for (int i = 0; i < 2 * (nbits + 31); i++) symbols[i] = (unsigned char)(soft[i] + 128);
    memset(data, 0, sizeof data);
    int rc = fano(&metric, &cycles, &maxnp, data, symbols, nbits + 31, mettab9, ndelta, limit);
    if (rc == 0) {
        int w[12], bit = 0;
        for (int i = 0; i < 12; i++) {
            int n = 0;
            for (int j = 0; j < 6; j++, bit++) n = (n << 1) | ((data[bit / 8] >> (7 - bit % 8)) & 1);
            w[i] = n;
        }
        jt_unpackmsg(w, msg);
        if (strstr(msg, "000AAA ")) msg[0] = 0;
    }
}

/* ---------------------------------------------------------------- jt9_decode */
int jt9_decode(const float *id2, int npts, const jt65_options *o, jt_decode *out, int maxout)
{
    static int setup = 0;
    static float ccfred[NSMAX + 1], red2[NSMAX + 1];
    static int ccfok[NSMAX + 1], done[NSMAX + 1];
    signed char soft[207];
    char msg[23];
    int nout = 0;
    if (!setup) {
        ss9 = malloc(sizeof(float) * (size_t)NHSYM * NSMAX);
        interleave9_init();
        jt9fano_init();
        setup = 1;
    }
    int nzhsym = 173;                         /* m_hsymStop for JT9: 49.8 s */
    if (nzhsym * 3456 > npts) nzhsym = npts / 3456;
    symspec_ss(id2, npts, nzhsym);
    const int nsps = 6912;
    const float df3 = 1500.0f / 2048.0f, tstep = 0.5f * nsps / 12000.0f;
    int newdat = 1;
    memset(done, 0, sizeof done);
    int nf0 = 0, nf1 = o->nfa;
    int ia = (int)lroundf((nf1 - nf0) / df3), ib = (int)lroundf((o->nfb - nf0) / df3);
    if (ia < 1) ia = 1;
    if (ib > NSMAX) ib = NSMAX;
    int lag1 = -(int)(2.5f / tstep + 0.9999f), lag2 = (int)(5.0f / tstep + 0.9999f);
    sync9(nzhsym, lag1, lag2, ia, ib, ccfred, red2);
    int npts8 = npts / 8, nsps8 = nsps / 8;
    float df8 = 1500.0f / nsps8, dblim = jt_db(864.0f / nsps8) - 26.2f;
    int ia1 = 1, ib1 = 1;
    for (int nqd = 1; nqd >= 0; nqd--) {
        int limit = 5000;
        float ccflim = 3.0f, red2lim = 1.6f, schklim = 2.2f;
        (void)schklim;
        if ((o->ndepth & 7) == 2) { limit = 10000; ccflim = 2.7f; }
        if ((o->ndepth & 7) == 3 || nqd == 1) { limit = 30000; ccflim = 2.5f; schklim = 2.0f; }
        memset(ccfok, 0, sizeof ccfok);
        if (nqd == 1) {
            int nfa1 = o->nfqso - o->ntol, nfb1 = o->nfqso + o->ntol;
            ia = (int)lroundf((nfa1 - nf0) / df3); ib = (int)lroundf((nfb1 - nf0) / df3);
            if (ia < 1) ia = 1;
            if (ib > NSMAX) ib = NSMAX;
            for (int i = ia; i <= ib; i++) ccfok[i] = ccfred[i] > ccflim - 2.0f && red2[i] > red2lim - 1.0f;
            ia1 = ia; ib1 = ib;
            if (o->nfqso <= 0) continue;
        } else {
            ia = (int)lroundf((nf1 - nf0) / df3); ib = (int)lroundf((o->nfb - nf0) / df3);
            if (ia < 1) ia = 1;
            if (ib > NSMAX) ib = NSMAX;
            for (int i = ia; i <= ib; i++) ccfok[i] = ccfred[i] > ccflim && red2[i] > red2lim;
            for (int i = ia1; i <= ib1; i++) ccfok[i] = 0;
        }
        float fgood = 0;
        for (int i = ia; i <= ib; i++) {
            if (done[i] || !ccfok[i]) continue;
            float f = (i - 1) * df3;
            if (nqd == 1 || (ccfred[i] >= ccflim && fabsf(f - fgood) > 10.0f * df8)) {
                float fpk = nf0 + df3 * (i - 1), syncpk, snrdb, xdt, freq, drift, schk;
                softsym(id2, npts8, nsps8, &newdat, fpk, &syncpk, &snrdb, &xdt, &freq, &drift, &schk, soft);
                float sync = (syncpk + 1) / 4.0f;
                if (nqd == 1 && (sync < 0.5f || schk < 1.0f)) continue;
                if (nqd != 1 && (sync < 1.0f || schk < 1.5f)) continue;
                jt9fano(soft, limit, msg);
                if (sync < 0.0f || snrdb < dblim - 2.0f) sync = 0.0f;
                if (msg[0]) {
                    if (nout < maxout) {
                        jt_decode *d = &out[nout++];
                        d->snr = (int)lroundf(jt9_snr(id2, npts8, nsps8, &newdat, freq, msg)); d->dt = xdt; d->freq = freq; d->drift = (int)lroundf(drift / df3);
                        d->sync = sync; d->flip = 1;
                        strcpy(d->msg, msg);
                    }
                    int iaa = i - 1 < 1 ? 1 : i - 1, ibb = i + 22 > NSMAX ? NSMAX : i + 22;
                    fgood = f;
                    for (int k = iaa; k <= ibb; k++) { ccfok[k] = 0; done[k] = 1; }
                }
            }
        }
    }
    return nout;
}

/* ---------------------------------------------------------------- gen9 */
int jt9_gen(const char *msg0, int itone[85], char sent_out[28])
{
    int w[12], itype, k = 0;
    unsigned char bytes[13], enc[208];
    signed char bits[207], scrambled[207];
    while (*msg0 == ' ') msg0++;
    jt_packmsg(msg0, w, &itype);
    jt_unpackmsg(w, sent_out);
    if (!j0_9[1]) interleave9_init();
    /* entail.f90: 72 bits into 9 bytes, then a zero tail */
    memset(bytes, 0, sizeof bytes);
    for (int i = 0; i < 72; i++) if ((w[i / 6] >> (5 - i % 6)) & 1) bytes[i / 8] |= (unsigned char)(0x80 >> (i % 8));
    encode(enc, bytes, 13);   /* encode232.f90's K=32 r=1/2 code: fano.c's encoder, the first 206 */
    for (int i = 0; i < 206; i++) bits[i] = (signed char)enc[i];
    bits[206] = 0;
    interleave9(bits, 1, scrambled);
    scrambled[206] = 0;
    int one = 1;
    for (int i = 1; i <= 85; i++) {
        if (jt9_isync[i - 1] == 1) { itone[i - 1] = 0; continue; }
        int n = (scrambled[3 * k] << 2) | (scrambled[3 * k + 1] << 1) | scrambled[3 * k + 2];
        k++;
        itone[i - 1] = igray_(&n, &one) + 1;
    }
    return itype;
}
