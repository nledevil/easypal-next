/*
 * The JT65 decoder: a C port of WSJT-X's HF JT65 decoder (WSJT-X commit b4f9a43, GPL-3), from
 * the Fortran vendored unchanged in third_party/wsjtx/lib, which stays the reference:
 *
 *   jt65_decode.f90 (decode)    the passes over a minute, candidates, subtraction, de-duplication
 *   symspec65.f90, flat65.f90   quarter-symbol spectra, flattened by the noise floor
 *   sync65.f90, xcor.f90, slope.f90, peakup.f90, setup65.f90   sync candidates
 *   decode65a.f90, filbig.f90, fil6521.f90, afc65b.f90, fchisq65.f90, ccf2.f90, twkfreq65.f90
 *                               downconversion, DF/drift/DT fit, symbol spectra
 *   decode65b.f90, extract.f90, demod64a.f90, chkhist.f90, interleave63.f90, graycode65.f90
 *                               soft symbols into the KV-style soft Reed-Solomon decoder
 *   subtract65.f90              subtracting a decoded signal before the next pass
 *   sh65.f90, sh65snr.f90       the shorthand messages RO, RRR and 73
 *   avg65 (jt65_decode.f90), hint65.f90, lorentzian.f90, fchisq0.f90, and the VHF parts of
 *   sync65, decode65a and extract   the VHF features (below)
 *
 * The Reed-Solomon soft decoder itself is WSJT-X's C (lib/ftrsd/ftrsdap.c with Phil Karn's
 * codec, compiled unchanged); getpp_(), which it calls back, is ported here from extract.f90.
 *
 * The HF passes decode as WSJT-X does on HF (no "VHF features"): no message averaging, no deep
 * search, no a priori decoding. The shorthand option (WSJT-X's "Sh", a VHF feature)
 * adds what WSJT-X's VHF decoder does for them: messages with the inverted sync ("OOO") are
 * decoded, and a shorthand RO, RRR or 73 is looked for at the RX frequency (sh65), checked
 * after the passes rather than as one more candidate.
 *
 * VHF features (o->vhf; WSJT-X's "Enable VHF and submode features", jt65_decode.f90 with bVHF):
 * one more pass after the HF ones, on the minute as received, as WSJT-X's VHF decoder: the
 * strongest sync at the RX frequency (sync65's VHF mode), the Lorentzian width of the spectrum
 * there (lorentzian.f90) for B's and C's smoothing (decode65a.f90's loop), a priori decoding
 * (extract.f90's AP passes, o->ap), the deep search (hint65.f90, o->deep: a list of likely
 * messages, from jt65_set_context's calls instead of CALL3.TXT), and message averaging (avg65 of
 * jt65_decode.f90, o->avg). See vhf_pass for where it differs from WSJT-X. With o->vhf 0 the
 * decoder is the HF one, unchanged.
 *
 * JT65B and JT65C (o->mode65 2 and 4, WSJT-X's mode65 = 2**nsubmode) are decoded as WSJT-X's
 * decoder does them when its VHF features are off: the same sync search; afc65b looks 2 or 4 times
 * as far in DF and drift; decode65a takes every 2nd bin of the symbol spectra for B and, for C,
 * whose 711 Hz don't fit in filbig's 1378 Hz, a second downconversion 355.3 Hz higher (as
 * decode65a.f90); sh65 looks for tones 2 or 4 times as far apart. WSJT-X's spectral smoothing for
 * B and C (decode65a's ismo, from the width of a Lorentzian fitted to the average spectrum) is a
 * VHF feature: without it width is 0, so there is none here either. One change from WSJT-X:
 * subtract65 spaces the data tones by mode65 (WSJT-X's leaves them at JT65A's spacing, which it
 * never meets: with VHF features on, it does not subtract).
 *
 * Arrays keep Fortran's 1-based indices through macros: SS(j,i) is ss(j,i) of symspec65.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <complex.h>
#include "jt_fft.h"
#include "jt65_dec.h"
#include "packjt.h"

#define NSZ 3413
#define NFFT 8192
#define MAXQSYM 552
#define NMAX (60 * 12000)
#define MAXCAND 300
#define TWOPI 6.283185307f

extern void ftrsdap_(int mrsym[], int mrprob[], int mr2sym[], int mr2prob[], int ap[], int *ntrials0,
                     int correct[], int param[], int ntry[]);
extern int igray_(int *n0, int *idir);

/* ---------------------------------------------------------------- shared state (common blocks, jt65_mod) */
static float *ss_;                            /* common/sync/ss(552,NSZ) */
#define SS(j, i) ss_[(size_t)((i) - 1) * MAXQSYM + ((j) - 1)]
static float ref_[NSZ + 2], dfref;            /* common/refspec/ */
static float pr[127];                         /* jt65_mod: pr, mdat, mdat2 */
static int mdat[127], mdat2[127];
static int param[10];
static float s1_[512 * 126];                  /* s1(-255:256,126) */
#define S1(jj, k) s1_[((k) - 1) * 512 + (jj) + 255]
static float s3a[64 * 63];                    /* s3a(64,63) */
#define S3A(i, j) s3a[((j) - 1) * 64 + ((i) - 1)]
static int correct_[63];                      /* common/chansyms65/ */
static float thresh0;                         /* common/steve/ */

typedef struct { float freq, dt, sync, flip; } candidate;

/* ---------------------------------------------------------------- setup65 */
static void setup65(void)
{
    static const int nprc[126] = {
        1,0,0,1,1,0,0,0,1,1,1,1,1,1,0,1,0,1,0,0, 0,1,0,1,1,0,0,1,0,0,0,1,1,1,0,0,1,1,1,1,
        0,1,1,0,1,1,1,1,0,0,0,1,1,0,1,0,1,0,1,1, 0,0,1,1,0,1,0,1,0,1,0,0,1,0,0,0,0,0,0,1,
        1,0,0,0,0,0,0,0,1,1,0,1,0,0,1,0,1,1,0,1, 0,1,0,1,0,0,1,1,0,0,1,0,0,1,0,0,0,0,1,1,
        1,1,1,1,1,1 };
    int k = 0, k2 = 0;
    for (int i = 1; i <= 126; i++) {
        pr[i] = 2.0f * nprc[i - 1] - 1;
        if (pr[i] < 0) mdat[++k] = i; else mdat2[++k2] = i;
    }
}
const int jt65_nprc[126] = {
    1,0,0,1,1,0,0,0,1,1,1,1,1,1,0,1,0,1,0,0, 0,1,0,1,1,0,0,1,0,0,0,1,1,1,0,0,1,1,1,1,
    0,1,1,0,1,1,1,1,0,0,0,1,1,0,1,0,1,0,1,1, 0,0,1,1,0,1,0,1,0,1,0,0,1,0,0,0,0,0,0,1,
    1,0,0,0,0,0,0,0,1,1,0,1,0,0,1,0,1,1,0,1, 0,1,0,1,0,0,1,1,0,0,1,0,0,1,0,0,0,0,1,1,
    1,1,1,1,1,1 };

/* ---------------------------------------------------------------- small routines */
static void smo121(float *x, int nz)
{
    float x0 = x[0];
    for (int i = 2; i <= nz - 1; i++) {
        float x1 = x[i - 1];
        x[i - 1] = 0.5f * x[i - 1] + 0.25f * (x0 + x[i]);
        x0 = x1;
    }
}

static void peakup(float ym, float y0, float yp, float *dx)
{
    float b = (yp - ym) / 2.0f, c = (yp + ym - 2.0f * y0) / 2.0f;
    *dx = -b / (2.0f * c);
}

/* y(1:npts) */
static void slope(float *y, int npts, float xpk)
{
    float sumw = 0, sumx = 0, sumy = 0, sumx2 = 0, sumxy = 0, sumy2 = 0;
    for (int i = 1; i <= npts; i++) {
        if (fabsf(i - xpk) > 4.0f) {
            float x = (float)i;
            sumw += 1.0f; sumx += x; sumy += y[i - 1]; sumx2 += x * x; sumxy += x * y[i - 1];
            sumy2 += y[i - 1] * y[i - 1];
        }
    }
    float delta = sumw * sumx2 - sumx * sumx;
    float a = (sumx2 * sumy - sumx * sumxy) / delta;
    float b = (sumw * sumxy - sumx * sumy) / delta;
    float sq = 0;
    for (int i = 1; i <= npts; i++) {
        y[i - 1] = y[i - 1] - (a + b * i);
        if (fabsf(i - xpk) > 4.0f) sq += y[i - 1] * y[i - 1];
    }
    float rms = sqrtf(sq / (sumw - 4.0f));
    for (int i = 0; i < npts; i++) y[i] /= rms;
}

/* d1(0:6,0:8) */
static void interleave63(int *d1, int idir)
{
    int d2[63];
    if (idir >= 0) {
        for (int i = 0; i <= 6; i++) for (int j = 0; j <= 8; j++) d2[j + 9 * i] = d1[i + 7 * j];
        memcpy(d1, d2, sizeof d2);
    } else {
        memcpy(d2, d1, sizeof d2);
        for (int i = 0; i <= 6; i++) for (int j = 0; j <= 8; j++) d1[i + 7 * j] = d2[j + 9 * i];
    }
}

static void graycode65(int *dat, int n, int idir)
{
    for (int i = 0; i < n; i++) dat[i] = igray_(&dat[i], &idir);
}

/* ---------------------------------------------------------------- symspec65, flat65 */
static void flat65(int nhsym)
{
    static float stmp[NSZ + 1];
    const int npct = 28, nsmo = 33;
    for (int i = 1; i <= NSZ; i++) stmp[i] = jt_pctile(&SS(1, i), nhsym, npct);
    int ia = nsmo / 2 + 1, ib = NSZ - nsmo / 2 - 1;
    for (int i = ia; i <= ib; i++) ref_[i] = jt_pctile(&stmp[i - nsmo / 2], nsmo, npct);
    for (int i = 1; i < ia; i++) ref_[i] = ref_[ia];
    for (int i = ib + 1; i <= NSZ; i++) ref_[i] = ref_[ib];
    for (int i = 1; i <= NSZ; i++) ref_[i] *= 4.0f;
}

static void symspec65(const float *dd, int npts, int *nqsym_out, float *savg)
{
    static float x[NFFT];
    static float complex c[NFFT / 2 + 1];
    double hstep = 2048.0 * 12000.0 / 11025.0;
    float qstep = (float)(hstep / 2.0);
    float df = 12000.0f / NFFT;
    int nhsym = (int)((npts - NFFT) / hstep);
    int nqsym = (int)((float)(npts - NFFT) / qstep);
    const float fac1 = 1.e-3f;
    (void)df;
    for (int i = 1; i <= NSZ; i++) savg[i] = 0;
    for (int j = 1; j <= nqsym; j++) {
        int i0 = (int)((j - 1) * qstep);
        for (int i = 1; i <= NFFT; i++) x[i - 1] = i > 4458 ? 0.0f : fac1 * dd[i0 + i - 1];
        jt_r2c(x, c, NFFT);
        for (int i = 1; i <= NSZ; i++) {
            float s = crealf(c[i]) * crealf(c[i]) + cimagf(c[i]) * cimagf(c[i]);
            SS(j, i) = s;
            savg[i] += s;
        }
    }
    for (int i = 1; i <= NSZ; i++) savg[i] /= nhsym;
    flat65(nqsym);
    dfref = df;
    for (int i = 1; i <= NSZ; i++) savg[i] /= ref_[i];
    for (int i = 1; i <= NSZ; i++) {
        float r = ref_[i];
        float *col = &SS(1, i);
        for (int j = 0; j < nqsym; j++) col[j] /= r;
    }
    *nqsym_out = nqsym;
}

/* ---------------------------------------------------------------- sync65, xcor */
/* ccf: ccf(lag1:lag2), stored from ccf[0] */
static void xcor(int ipk, int nsteps, int nsym, int lag1, int lag2, float *ccf, float *ccf0, int *lagpk,
                 float *flip, int nrobust)
{
    static float a[MAXQSYM + 1];
    float ccfmax = 0, ccfmin = 0;
    int lagmin = 0;
    for (int j = 1; j <= nsteps; j++) a[j] = SS(j, ipk);   /* fdot = 0 */
    if (nrobust == 1) {
        float xmed = jt_pctile(&a[1], nsteps, 50);
        for (int j = 1; j <= nsteps; j++) a[j] = a[j] >= xmed ? 1.0f : -1.0f;
    }
    for (int lag = lag1; lag <= lag2; lag++) {
        float x = 0;
        for (int i = 1; i <= nsym; i++) {
            int j = 4 * i - 3 + lag;
            if (j >= 1 && j <= nsteps) x += a[j] * pr[i];
        }
        ccf[lag - lag1] = 2 * x;
        if (ccf[lag - lag1] > ccfmax) { ccfmax = ccf[lag - lag1]; *lagpk = lag; }
        if (ccf[lag - lag1] < ccfmin) { ccfmin = ccf[lag - lag1]; lagmin = lag; }
    }
    *ccf0 = ccfmax;
    *flip = 1.0f;
    if (-ccfmin > ccfmax) {
        for (int lag = lag1; lag <= lag2; lag++) ccf[lag - lag1] = -ccf[lag - lag1];
        *lagpk = lagmin;
        *ccf0 = -ccfmin;
        *flip = -1.0f;
    }
}

/* bvhf: WSJT-X's VHF decoder, which takes only the strongest sync of all (if over thresh0), with no
 * slope removed (so ccfblue keeps its own scale) and the sync in dB, db(ccfred) - 16. */
static void sync65(int nfa, int nfb, int nqsym, candidate *ca, int *ncand, int nrobust, int bvhf)
{
    static float ccfred[NSZ + 2];
    const int lag1 = -32, lag2 = 82, nsym = 126;
    float ccfblue[82 + 32 + 1], ccf0, flip, ccfmax = 0;
    float df = 12000.0f / NFFT;
    int ia = (int)lroundf(nfa / df), ib = (int)lroundf(nfb / df), lagpk0 = 0, lagpk = 0, ipk = 0;
    if (ia < 2) ia = 2;
    if (ib > NSZ - 1) ib = NSZ - 1;
    *ncand = 0;
    memset(ccfred, 0, sizeof ccfred);
    for (int i = ia; i <= ib; i++) {
        xcor(i, nqsym, nsym, lag1, lag2, ccfblue, &ccf0, &lagpk0, &flip, nrobust);
        if (!bvhf) slope(ccfblue, lag2 - lag1 + 1, lagpk0 - lag1 + 1.0f);
        ccfred[i] = ccfblue[lagpk0 - lag1];
        if (ccfred[i] > ccfmax) { ccfmax = ccfred[i]; ipk = i; }
    }
    float xmed = jt_pctile(&ccfred[ia], ib - ia + 1, 35);
    for (int i = ia; i <= ib; i++) ccfred[i] -= xmed;
    ccfred[ia - 1] = ccfred[ia];
    ccfred[ib + 1] = ccfred[ib];
    for (int i = ia; i <= ib; i++) {
        float freq = i * df;
        int itry = bvhf ? (i == ipk && ccfmax >= thresh0)
                        : (ccfred[i] >= thresh0 && ccfred[i] > ccfred[i - 1] && ccfred[i] > ccfred[i + 1]);
        if (itry) {
            candidate *c = &ca[(*ncand)++];
            xcor(i, nqsym, nsym, lag1, lag2, ccfblue, &ccf0, &lagpk, &flip, nrobust);
            if (!bvhf) slope(ccfblue, lag2 - lag1 + 1, lagpk - lag1 + 1.0f);
            float xlag = (float)lagpk, dx2;
            if (lagpk > lag1 && lagpk < lag2) {
                /* As in sync65.f90: the middle point is ccfmax (the best of all frequencies). */
                peakup(ccfblue[lagpk - 1 - lag1], ccfmax, ccfblue[lagpk + 1 - lag1], &dx2);
                xlag = lagpk + dx2;
            }
            c->freq = freq;
            c->dt = xlag * 1024.0f / 11025.0f;
            c->flip = flip;
            c->sync = bvhf ? jt_db(ccfred[i]) - 16.0f : ccfred[i];
        }
        if (*ncand == MAXCAND) break;
    }
}

/* ---------------------------------------------------------------- filbig */
#define NFFT1 672000
#define NFFT2 77175
#define NH2 38587
static float complex *ca_big;      /* ca(NFFT1/2+1), 1-based through CA(j) */
#define CA(j) ca_big[(j) - 1]
static float rfilt[NFFT2 + 1];
static int filbig_first = 1;
static double filbig_df;

static void filbig(const float *dd, int npts, float f0, int *newdat, float complex *c4a, int *n4, float *sq0)
{
    static const float halfpulse[8] = { 114.97547150f, 36.57879257f, -20.93789101f, 5.89886379f,
                                        1.59355187f, -2.49138308f, 0.60910773f, -0.04248129f };
    if (filbig_first) {
        float complex *cfilt = calloc(NFFT2, sizeof(float complex));
        float fac = 0.00625f / NFFT1;
        cfilt[0] = fac * halfpulse[0];
        for (int i = 2; i <= 8; i++) { cfilt[i - 1] = fac * halfpulse[i - 1]; cfilt[NFFT2 + 2 - i - 1] = fac * halfpulse[i - 1]; }
        jt_c2c(cfilt, NFFT2, +1);
        float base = crealf(cfilt[NH2]);
        for (int i = 1; i <= NFFT2; i++) rfilt[i] = crealf(cfilt[i - 1]) - base;
        free(cfilt);
        ca_big = malloc(sizeof(float complex) * (NFFT1 / 2 + 1));
        filbig_df = 12000.0 / NFFT1;
        filbig_first = 0;
    }
    if (*newdat != 0) {
        float *rca = calloc(NFFT1, sizeof(float));
        int nz = npts < NFFT1 ? npts : NFFT1;
        memcpy(rca, dd, sizeof(float) * nz);
        jt_r2c(rca, ca_big, NFFT1);
        free(rca);
        int ib = 0;
        for (int j = 1; j <= NSZ; j++) {
            int ia = ib + 1;
            ib = (int)lround(j * dfref / filbig_df);
            float fac = sqrtf(fminf(30.0f, 1.0f / ref_[j]));
            for (int k = ia; k <= ib; k++) CA(k) = fac * conjf(CA(k));
        }
        *newdat = 0;
    }
    int i0 = (int)lround(f0 / filbig_df) + 1;
    for (int i = 1; i <= NH2; i++) {
        int j = i0 + i - 1;
        c4a[i - 1] = (j >= 1 && j <= NFFT1 / 2 + 1) ? rfilt[i] * CA(j) : 0.0f;
    }
    for (int i = NH2 + 1; i <= NFFT2; i++) {
        int j = i0 + i - 1 - NFFT2;
        c4a[i - 1] = j >= 1 ? rfilt[i] * CA(j) : rfilt[i] * conjf(CA(2 - j));
    }
    static float s[1000];
    int i = 0;
    for (int j = 1; j <= 1000; j++) {
        s[j - 1] = 0;
        for (int n = 1; n <= 77; n++) {
            i++;
            s[j - 1] += crealf(c4a[i - 1]) * crealf(c4a[i - 1]) + cimagf(c4a[i - 1]) * cimagf(c4a[i - 1]);
        }
    }
    *sq0 = jt_pctile(s, 1000, 30);
    jt_c2c(c4a, NFFT2, -1);
    *n4 = npts / 8 < NFFT2 ? npts / 8 : NFFT2;
}

/* ---------------------------------------------------------------- fil6521 */
static void fil6521(const float complex *c1, int n1, float complex *c2, int *n2)
{
    static const float a[21] = {
        -0.011958606980f, -0.013888627387f, -0.015601306443f, -0.010602249570f, 0.003804023436f,
        0.028320058273f, 0.060903935217f, 0.096841904411f, 0.129639871228f, 0.152644580853f,
        0.160917511283f, 0.152644580853f, 0.129639871228f, 0.096841904411f, 0.060903935217f,
        0.028320058273f, 0.003804023436f, -0.010602249570f, -0.015601306443f, -0.013888627387f,
        -0.011958606980f };
    const int NTAPS = 21, NH = 10, NDOWN = 4;
    *n2 = (n1 - NTAPS + NDOWN) / NDOWN;
    int k0 = NH - NDOWN + 1;
    for (int i = 1; i <= *n2; i++) {
        float complex z = 0;
        int k = k0 + NDOWN * i;
        for (int j = -NH; j <= NH; j++) z += c1[j + k - 1] * a[j + NH];
        c2[i - 1] = z;
    }
}

/* ---------------------------------------------------------------- ccf2, fchisq65, afc65b */
static void ccf2(const float *ss, int nz, int nflip, float *ccfbest, float *xlagpk)
{
    enum { LAGMIN = -112, LAGMAX = 258 };
    static float ccf[2 * LAGMAX + 1];   /* ccf(-LAGMAX:LAGMAX), saved as in Fortran */
#define CCF(l) ccf[(l) + LAGMAX]
    int lagpk = 0;
    *ccfbest = 0;
    for (int lag = LAGMIN; lag <= LAGMAX; lag++) {
        float s0 = 0, s1 = 0;
        for (int i = 1; i <= 126; i++) {
            int j = 16 * (i - 1) + 1 + lag;
            if (j >= 1 && j <= nz - 8) {
                float x = ss[j];
                if (jt65_nprc[i - 1] == 0) s0 += x; else s1 += x;
            }
        }
        CCF(lag) = nflip * (s1 - s0);
        if (CCF(lag) > *ccfbest) { *ccfbest = CCF(lag); lagpk = lag; *xlagpk = (float)lagpk; }
    }
    if (lagpk > -LAGMAX && lagpk < LAGMAX) {
        float dx;
        peakup(CCF(lagpk - 1), CCF(lagpk), CCF(lagpk + 1), &dx);
        *xlagpk = lagpk + dx;
    }
#undef CCF
}

static float complex *csx;        /* csx(0:NMAX/8), saved */
static float fchisq_a1 = 99, fchisq_a2 = 99, fchisq_a3 = 99, fchisq_dtmax = 0, fchisq_xlagpk = 0;

static float fchisq65(const float complex *cx, int npts, float fsample, int nflip, const float *a,
                      float *ccfmax, float *dtmax)
{
    static float ss[3001];
    float baud = 11025.0f / 4096.0f;
    int nsps = (int)lroundf(fsample / baud);
    int ndiv = 16;
    int nout = ndiv * npts / nsps;
    float dtstep = 1.0f / (ndiv * baud);
    if (!csx) csx = calloc(NMAX / 8 + 1, sizeof(float complex));
    if (a[1] != fchisq_a1 || a[2] != fchisq_a2 || a[3] != fchisq_a3) {
        fchisq_a1 = a[1]; fchisq_a2 = a[2]; fchisq_a3 = a[3];
        csx[0] = 0;
        float complex w = 1.0f, wstep = 1.0f;
        float x0 = 0.5f * (npts + 1), s = 2.0f / npts;
        for (int i = 1; i <= npts; i++) {
            float x = s * (i - x0);
            if (i % 100 == 1) {
                float p2 = 1.5f * x * x - 0.5f;
                float dphi = (a[1] + x * a[2] + p2 * a[3]) * (TWOPI / fsample);
                wstep = cosf(dphi) + I * sinf(dphi);
            }
            w = w * wstep;
            csx[i] = csx[i - 1] + w * cx[i - 1];
        }
    }
    const float fac = 1.e-4f;
    for (int i = 1; i <= nout; i++) {
        int j = nsps + (i - 1) * nsps / 16;
        int k = j - nsps;
        ss[i] = 0;
        if (k >= 0 && j <= npts) {
            float complex z = csx[j] - csx[k];
            ss[i] = fac * (crealf(z) * crealf(z) + cimagf(z) * cimagf(z));
        }
    }
    *ccfmax = 0;
    float ccf;
    ccf2(ss, nout, nflip, &ccf, &fchisq_xlagpk);
    if (ccf > *ccfmax) {
        *ccfmax = ccf;
        fchisq_dtmax = fchisq_xlagpk * dtstep;
    }
    *dtmax = fchisq_dtmax;
    return -*ccfmax;
}

/* a(1:5) as a[1..5] */
static void afc65b(const float complex *cx, int npts, float fsample, int nflip, int mode65, float *a,
                   float *ccfbest, float *dtbest)
{
    float deltaa[6], ccf, ccfmax = 0, dtmax = 0, a1 = 0, a2 = 0;
    /* fchisq65 keeps its mixed signal for the last a(); a new candidate's signal is another. */
    fchisq_a1 = fchisq_a2 = fchisq_a3 = 99;
    for (int i = 1; i <= 5; i++) a[i] = 0;
    int i2 = 8 * mode65, i1 = -i2, j2 = 8 * mode65, j1 = -j2, istep = 2 * mode65;
    for (int iter = 1; iter <= 2; iter++) {
        for (int i = i1; i <= i2; i += istep) {
            a[1] = (float)i;
            for (int j = j1; j <= j2; j += istep) {
                a[2] = (float)j;
                fchisq65(cx, npts, fsample, nflip, a, &ccf, &dtmax);
                if (ccf > ccfmax) { a1 = a[1]; a2 = a[2]; ccfmax = ccf; }
            }
        }
        i1 = (int)a1 - istep; i2 = (int)a1 + istep;
        j1 = (int)a2 - istep; j2 = (int)a2 + istep;
        istep = 1;
    }
    a[1] = a1; a[2] = a2; a[3] = 0; a[4] = 0;
    deltaa[1] = 2.0f * mode65; deltaa[2] = 2.0f * mode65; deltaa[3] = 1.0f;
    const int nterms = 2;
    float chisqr, chisqr0 = 1.e6f;
    for (int iter = 1; iter <= 100; iter++) {
        for (int j = 1; j <= nterms; j++) {
            float chisq1 = fchisq65(cx, npts, fsample, nflip, a, &ccfmax, &dtmax), chisq2, chisq3;
            float fn = 0, delta = deltaa[j];
            do {
                a[j] += delta;
                chisq2 = fchisq65(cx, npts, fsample, nflip, a, &ccfmax, &dtmax);
            } while (chisq2 == chisq1);
            if (chisq2 > chisq1) {
                delta = -delta;
                a[j] += delta;
                float tmp = chisq1; chisq1 = chisq2; chisq2 = tmp;
            }
            for (;;) {
                fn += 1.0f;
                a[j] += delta;
                chisq3 = fchisq65(cx, npts, fsample, nflip, a, &ccfmax, &dtmax);
                if (chisq3 < chisq2) { chisq1 = chisq2; chisq2 = chisq3; } else break;
            }
            delta = delta * (1.0f / (1.0f + (chisq1 - chisq2) / (chisq3 - chisq2)) + 0.5f);
            a[j] -= delta;
            deltaa[j] = deltaa[j] * fn / 3.0f;
        }
        chisqr = fchisq65(cx, npts, fsample, nflip, a, &ccfmax, &dtmax);
        float fdiff = chisqr / chisqr0 - 1.0f;
        if (fabsf(fdiff) < 0.0001f) break;
        chisqr0 = chisqr;
    }
    *ccfbest = ccfmax * (1378.125f / fsample) * (1378.125f / fsample);
    *dtbest = dtmax;
}

static void twkfreq65(float complex *c4aa, int n5, const float *a)
{
    float complex w = 1.0f, wstep = 1.0f;
    float x0 = 0.5f * (n5 + 1), s = 2.0f / n5;
    for (int i = 1; i <= n5; i++) {
        float x = s * (i - x0);
        if (i % 100 == 1) {
            float p2 = 1.5f * x * x - 0.5f;
            float dphi = (a[1] + x * a[2] + p2 * a[3]) * (TWOPI / 1378.125f);
            wstep = cosf(dphi) + I * sinf(dphi);
        }
        w = w * wstep;
        c4aa[i - 1] = w * c4aa[i - 1];
    }
}

/* ---------------------------------------------------------------- demod64a, chkhist, getpp, extract */
static void demod64a(const float *s3, int nadd, float afac1, int *mrsym, int *mrprob, int *mr2sym, int *mr2prob,
                     int *ntest, int *nlow)
{
    (void)nadd; (void)afac1;   /* afac only scales x, which demod64a no longer uses */
    const double scale = 255.999;
    int i1 = 1, i2 = 1;
    for (int j = 1; j <= 63; j++) {
        const float *col = s3 + (j - 1) * 64;
        double s1 = -1.e30, psum = 0, s2 = -1.e30;
        for (int i = 1; i <= 64; i++) {
            psum += col[i - 1];
            if (col[i - 1] > s1) { s1 = col[i - 1]; i1 = i; }
        }
        if (psum == 0.0) psum = 1.e-6;
        for (int i = 1; i <= 64; i++) if (i != i1 && col[i - 1] > s2) { s2 = col[i - 1]; i2 = i; }
        double p1 = s1 / psum, p2 = s2 / psum;
        mrsym[j - 1] = i1 - 1;
        mr2sym[j - 1] = i2 - 1;
        mrprob[j - 1] = (int)(scale * p1);
        mr2prob[j - 1] = (int)(scale * p2);
    }
    *nlow = 0;
    *ntest = 0;
    for (int j = 0; j < 63; j++) { if (mrprob[j] <= 5) (*nlow)++; *ntest += mrprob[j]; }
}

static void chkhist(const int *mrsym, int *nmax, int *ipk)
{
    int hist[64] = { 0 };
    for (int j = 0; j < 63; j++) hist[mrsym[j]]++;
    *nmax = 0;
    for (int i = 0; i <= 63; i++) if (hist[i] > *nmax) { *nmax = hist[i]; *ipk = i + 1; }
}

/* Called by ftrsdap.c for each candidate codeword: its average power in the symbol spectra. */
void getpp_(int workdat[], float *p)
{
    int a[63], one = 1;
    for (int i = 0; i < 63; i++) a[i] = workdat[62 - i];
    interleave63(a, 1);
    for (int i = 0; i < 63; i++) a[i] = igray_(&a[i], &one);
    float psum = 0;
    for (int j = 1; j <= 63; j++) psum += S3A(a[j - 1] + 1, j);
    *p = psum / 63.0f;
}

/* ---------------------------------------------------------------- VHF features: the context
 * What WSJT-X's VHF decoder knows besides the audio: mycall, the DX's call and grid (its Tx
 * boxes), and CALL3.TXT for the deep search. vhf_on is set only while the VHF pass runs, so the
 * HF passes decode exactly as without VHF features. */
#define MAXCALLS 10000
#define MAXRPT 63
static struct {
    int on, ap, deep, qso_progress;
    char mycall[7], hiscall[7], hisgrid[5];
    int ncalls;
    char (*call2)[7];
    char (*grid2)[5];
    int apsymbols[8][12];     /* apsymbols(7,12) of extract.f90, 1-based in the type */
    int hint_dirty;
} vhf;

static void rs_encode(const int *dgen, int *sent);

/* packmsg of a message, or -1s unless it is a standard one (itype 1), as extract.f90. */
static void ap_pack(const char *msg, int ap[12])
{
    int itype;
    jt_packmsg(msg, ap, &itype);
    if (itype != 1) for (int i = 0; i < 12; i++) ap[i] = -1;
}

/* extract.f90's apsymbols, made when the calls change:
 *   1 CQ ??? ???   2 MyCall ??? ???   3 MyCall DxCall ???   4 MyCall DxCall RRR
 *   5 MyCall DxCall 73   6 MyCall DxCall DxGrid   7 CQ DxCall DxGrid */
static void ap_setup(void)
{
    int ap[12];
    char m[64];
    for (int t = 0; t < 8; t++) for (int i = 0; i < 12; i++) vhf.apsymbols[t][i] = -1;
    vhf.apsymbols[1][0] = 62; vhf.apsymbols[1][1] = 32; vhf.apsymbols[1][2] = 32; vhf.apsymbols[1][3] = 49;
    if (!vhf.mycall[0]) return;
    snprintf(m, sizeof m, "%s %s RRR", vhf.mycall, vhf.mycall);
    ap_pack(m, ap);
    for (int i = 0; i < 4; i++) vhf.apsymbols[2][i] = ap[i];
    if (!vhf.hiscall[0]) return;
    snprintf(m, sizeof m, "%s %s RRR", vhf.mycall, vhf.hiscall);
    ap_pack(m, ap);
    for (int i = 0; i < 9; i++) vhf.apsymbols[3][i] = ap[i];
    for (int i = 0; i < 12; i++) vhf.apsymbols[4][i] = ap[i];
    snprintf(m, sizeof m, "%s %s 73", vhf.mycall, vhf.hiscall);
    ap_pack(m, ap);
    for (int i = 0; i < 12; i++) vhf.apsymbols[5][i] = ap[i];
    if (strlen(vhf.hisgrid) == 4) {
        snprintf(m, sizeof m, "%s %s %s", vhf.mycall, vhf.hiscall, vhf.hisgrid);
        ap_pack(m, ap);
        for (int i = 0; i < 12; i++) vhf.apsymbols[6][i] = ap[i];
        snprintf(m, sizeof m, "CQ %s %s", vhf.hiscall, vhf.hisgrid);
        ap_pack(m, ap);
        for (int i = 0; i < 12; i++) vhf.apsymbols[7][i] = ap[i];
    }
}

/* Up to 6 characters, upper case, from s up to a blank, comma or the end: character*6 as WSJT-X. */
static void field6(char *dst, int n, const char **s)
{
    int k = 0;
    while (**s == ' ' || **s == ',' || **s == '\t') (*s)++;
    while (**s && **s != ' ' && **s != ',' && **s != '\t' && **s != '\n' && **s != '\r') {
        if (k < n) { char c = **s; dst[k++] = (c >= 'a' && c <= 'z') ? c - 32 : c; }
        (*s)++;
    }
    dst[k] = 0;
}

void jt65_set_context(const char *mycall, const char *hiscall, const char *hisgrid, const char *calls)
{
    const char *p;
    if (!vhf.call2) { vhf.call2 = calloc(MAXCALLS, 7); vhf.grid2 = calloc(MAXCALLS, 5); }
    p = mycall ? mycall : ""; field6(vhf.mycall, 6, &p);
    p = hiscall ? hiscall : ""; field6(vhf.hiscall, 6, &p);
    p = hisgrid ? hisgrid : ""; field6(vhf.hisgrid, 4, &p);
    vhf.ncalls = 0;
    for (p = calls ? calls : ""; *p && vhf.ncalls < MAXCALLS;) {
        char c[7], g[5];
        field6(c, 6, &p);
        while (*p == ' ' || *p == ',' || *p == '\t') p++;
        g[0] = 0;
        if (*p && *p != '\n' && *p != '\r') field6(g, 4, &p);
        while (*p && *p != '\n') p++;
        if (*p == '\n') p++;
        if (strlen(c) >= 3) { strcpy(vhf.call2[vhf.ncalls], c); strcpy(vhf.grid2[vhf.ncalls], g); vhf.ncalls++; }
    }
    ap_setup();
    vhf.hint_dirty = 1;
}

/* ---------------------------------------------------------------- hint65 (deep search)
 * hint65.f90: the symbol spectra matched against every message of a list, the best taken if it
 * stands out enough from the second best. WSJT-X's list is made from CALL3.TXT (for each call
 * "MYCALL CALL GRID" and "CQ CALL GRID") and the DX's call (its grid, CQ, and the 63 reports
 * from -01 to R-30, RO, RRR and 73), led by a dummy free text. Here jt65_set_context's calls
 * stand in for CALL3.TXT; a call with no grid makes "MYCALL CALL" and "CQ CALL". */
static int hint_nused;
static char (*hint_msg)[23];
static unsigned char (*hint_sym2)[63];

static void hint_add(const char *msg0)
{
    char msg[23];
    int dgen[12], sym[63], itype;
    snprintf(msg, sizeof msg, "%-22.22s", msg0);
    jt_fmtmsg(msg);
    int n = (int)strlen(msg);
    while (n > 0 && msg[n - 1] == ' ') msg[--n] = 0;
    jt_packmsg(msg, dgen, &itype);
    rs_encode(dgen, sym);           /* sym_rev */
    interleave63(sym, 1);
    graycode65(sym, 63, 1);         /* graycode(sym_rev,63,1,sym_rev): the channel symbols */
    for (int j = 0; j < 63; j++) hint_sym2[hint_nused][j] = (unsigned char)sym[j];
    strcpy(hint_msg[hint_nused], msg);
    hint_nused++;
}

static void hint_setup(void)
{
    static const char *rpt[MAXRPT] = {
        "-01","-02","-03","-04","-05","-06","-07","-08","-09","-10","-11","-12","-13","-14","-15",
        "-16","-17","-18","-19","-20","-21","-22","-23","-24","-25","-26","-27","-28","-29","-30",
        "R-01","R-02","R-03","R-04","R-05","R-06","R-07","R-08","R-09","R-10","R-11","R-12","R-13","R-14","R-15",
        "R-16","R-17","R-18","R-19","R-20","R-21","R-22","R-23","R-24","R-25","R-26","R-27","R-28","R-29","R-30",
        "RO","RRR","73" };
    char m[64];
    const int maxmsg = 2 * MAXCALLS + 2 + MAXRPT;
    if (!hint_msg) { hint_msg = malloc((size_t)maxmsg * 23); hint_sym2 = malloc((size_t)maxmsg * 63); }
    hint_nused = 0;
    hint_add("0123456789ABC");
    /* Messages to mycall only if there is one (WSJT-X would pack " CALL GRID", which is another
     * message); a call with no grid leaves it out ("MYCALL CALL"). */
    const char *me = vhf.mycall;
    if (vhf.hiscall[0] || vhf.hisgrid[0]) {
        if (me[0]) { snprintf(m, sizeof m, "%s %s %s", me, vhf.hiscall, vhf.hisgrid); hint_add(m); }
        snprintf(m, sizeof m, "CQ %s %s", vhf.hiscall, vhf.hisgrid); hint_add(m);
        if (me[0]) for (int r = 0; r < MAXRPT; r++) { snprintf(m, sizeof m, "%s %s %s", me, vhf.hiscall, rpt[r]); hint_add(m); }
    }
    for (int i = 0; i < vhf.ncalls; i++) {
        if (strcmp(vhf.call2[i], vhf.hiscall) == 0) continue;   /* already there, with its reports */
        if (me[0]) { snprintf(m, sizeof m, "%s %s %s", me, vhf.call2[i], vhf.grid2[i]); hint_add(m); }
        snprintf(m, sizeof m, "CQ %s %s", vhf.call2[i], vhf.grid2[i]); hint_add(m);
    }
    vhf.hint_dirty = 0;
}

static void hint65(const float *s3, const int *mrs, const int *mrs2, int nadd, int nflip, float *qual,
                   char decoded[23])
{
    if (vhf.hint_dirty || !hint_msg) hint_setup();
    float ref0 = 0, u1 = -99.0f, u2 = -99.0f;
    for (int j = 1; j <= 63; j++) ref0 += s3[(j - 1) * 64 + mrs[j - 1]];
    int ipk = 0;
    const char *msg00 = "";
    for (int k = 1; k <= hint_nused; k++) {
        /* hint65.f90 skips k = 2..64 for nflip < 0: the DX's messages in WSJT-X's list (which has
         * the DX's call, grid and 63 reports there) */
        if (k >= 2 && k <= 64 && nflip < 0) continue;
        const char *mk = hint_msg[k - 1];
        if (nflip > 0 || strncmp(mk, "CQ ", 3) != 0) {
            float psum = 0, ref = ref0;
            for (int j = 1; j <= 63; j++) {
                int i = hint_sym2[k - 1][j - 1] + 1;
                psum += s3[(j - 1) * 64 + i - 1];
                if (i == mrs[j - 1] + 1) ref = ref - s3[(j - 1) * 64 + i - 1] + s3[(j - 1) * 64 + mrs2[j - 1]];
            }
            float p = psum / ref;
            if (p > u1) {
                if (strcmp(mk, msg00) != 0) u2 = u1;
                u1 = p;
                ipk = k;
                msg00 = mk;
            }
            if (strcmp(mk, msg00) != 0 && p > u2) u2 = p;
        }
    }
    decoded[0] = 0;
    float bias = fmaxf(1.12f * u2, 0.35f);
    if (nadd >= 4) bias = fmaxf(1.08f * u2, 0.45f);
    if (nadd >= 8) bias = fmaxf(1.04f * u2, 0.60f);
    *qual = 100.0f * (u1 - bias);
    if (*qual >= 1.0f && ipk > 0) strcpy(decoded, hint_msg[ipk - 1]);
}

/* s3(64,63), normalised in place. nft: 0 no decode, 1 decoded, 1 + 4 x the AP type with AP, 2 by
 * the deep search (extract.f90). AP and deep search only while the VHF pass runs (vhf.on). */
static void extract(float *s3, int nadd, int ntrials, int naggressive, int nflip, int *ncount, int *nhist,
                    char decoded[23], int *ltext, int *nft, float *qual)
{
    static const int nappasses[6] = { 3, 4, 2, 3, 3, 4 };
    static const int naptypes[6][4] = { { 1, 2, 6, 0 }, { 2, 3, 6, 7 }, { 2, 3, 0, 0 }, { 3, 4, 5, 0 },
                                        { 3, 4, 5, 0 }, { 2, 3, 4, 5 } };
    int mrsym[63], mr2sym[63], mrprob[63], mr2prob[63], ap[12], dat4[12], tmp[63], mrs[63], mrs2[63];
    int ntest, nlow, ipk = 1, nfail = 0, ntry = 0, nhard = 0;
    const int nbirdie = 20, npct = 50;
    const float afac1 = 1.1f;
    *qual = 0;
    *nft = 0;
    decoded[0] = 0;
    float base = jt_pctile(s3, 4032, npct);
    for (int i = 0; i < 4032; i++) s3[i] /= base;
    memcpy(s3a, s3, sizeof s3a);
    for (;;) {
        demod64a(s3, nadd, afac1, mrsym, mrprob, mr2sym, mr2prob, &ntest, &nlow);
        chkhist(mrsym, nhist, &ipk);
        if (*nhist < nbirdie) break;
        nfail++;
        base = jt_pctile(s3, 4032, npct);
        for (int j = 1; j <= 63; j++) s3[(j - 1) * 64 + ipk - 1] = base;
        if (nfail > 30) { decoded[0] = 0; *ncount = -1; return; }
    }
    memcpy(mrs, mrsym, sizeof mrs);
    memcpy(mrs2, mr2sym, sizeof mrs2);
    graycode65(mrsym, 63, -1);
    interleave63(mrsym, -1);
    interleave63(mrprob, -1);
    graycode65(mr2sym, 63, -1);
    interleave63(mr2sym, -1);
    interleave63(mr2prob, -1);

    int npass = 1;   /* AP decoding off, as on HF */
    int qp = vhf.qso_progress < 0 ? 0 : vhf.qso_progress > 5 ? 5 : vhf.qso_progress;
    if (vhf.on && vhf.ap && vhf.mycall[0]) npass = 1 + nappasses[qp];
    for (int ipass = 1; ipass <= npass; ipass++) {
        int ntype = 0, nap = 0;
        for (int i = 0; i < 12; i++) ap[i] = -1;
        if (ipass > 1) {
            ntype = naptypes[qp][ipass - 2];
            if (ntype > 0) for (int i = 0; i < 12; i++) { ap[i] = vhf.apsymbols[ntype][i]; if (ap[i] >= 0) nap++; }
            if (nap == 0) continue;   /* don't bother if all ap symbols are -1 */
        }
        memset(param, 0, sizeof param);
        ftrsdap_(mrsym, mrprob, mr2sym, mr2prob, ap, &ntrials, correct_, param, &ntry);
        nhard = param[1];
        float rtt = 0.001f * param[4];
        int ntotal = param[5];
        *qual = 0.001f * param[7];
        int nd0 = 81;
        float r0 = 0.87f;
        if (naggressive == 10) { nd0 = 83; r0 = 0.90f; }
        if (ntotal <= nd0 && rtt <= r0) *nft = 1 + (ntype << 2);
        if (*nft > 0) break;
    }
    if (*nft == 0 && vhf.on && vhf.deep) {
        float qmin = 2.0f - 0.1f * naggressive;
        hint65(s3, mrs, mrs2, nadd, nflip, qual, decoded);
        if (*qual >= qmin && decoded[0]) { *nft = 2; *ncount = 0; }
        else decoded[0] = 0;
        *ltext = 0;
        return;
    }

    *ncount = -1;
    decoded[0] = 0;
    *ltext = 0;
    if (*nft > 0) {
        int one = 1;
        for (int i = 1; i <= 12; i++) dat4[i - 1] = correct_[13 - i - 1];
        for (int i = 1; i <= 63; i++) tmp[i - 1] = correct_[64 - i - 1];
        memcpy(correct_, tmp, sizeof tmp);
        interleave63(correct_, 1);
        graycode65(correct_, 63, one);
        jt_unpackmsg(dat4, decoded);
        *ncount = 0;
        if (dat4[9] & 8) *ltext = 1;
    }
    if (*nft == 1 && nhard < 0) decoded[0] = 0;
}

static void decode65b(const float *s2, int nflip, int nadd, int ntrials, int naggressive, int *nft, float *qual,
                      int *nhist, char decoded[23])
{
    static float s3[64 * 63];
    int ncount = -1, ltext = 0;
    for (int j = 1; j <= 63; j++) {
        int k = nflip < 0 ? mdat2[j] : mdat[j];
        for (int i = 1; i <= 64; i++) s3[(j - 1) * 64 + i - 1] = s2[(k - 1) * 66 + (i + 2) - 1];
    }
    extract(s3, nadd, ntrials, naggressive, nflip, &ncount, nhist, decoded, &ltext, nft, qual);
    if (strncmp(decoded, "000AAA ", 7) == 0) ncount = -1;
    if (strncmp(decoded, "0L6MWK ", 7) == 0) ncount = -1;
    if (nflip < 0 && ltext) ncount = -1;
    if (ncount < 0) { *nft = 0; decoded[0] = 0; }
}

/* ---------------------------------------------------------------- decode65a */
static float complex *cx_;   /* cx(NMAX/8) */
static float complex *c5x_;  /* c5x(NMAX/32) */

static float complex *cx1_;  /* cx1(NMAX/8): JT65C's second downconversion, 355.3 Hz up */

static float vhf_width;   /* jt65_mod's width: the Lorentzian fitted in the VHF pass, Hz (0 on HF) */

static void decode65a(const float *dd, int npts, int *newdat, float f0, int nflip, int mode65, int ntrials,
                      int naggressive, float *sync2, float *a, float *dt, int *nft, float *qual, int *nhist,
                      int *nsmo, char decoded[23])
{
    *nsmo = 0;
    static float s2[66 * 126];
    static float complex c5a[512];
    int n5, n6;
    float sq0, ccfbest, dtbest;
    if (!cx_) { cx_ = calloc(NMAX / 8, sizeof(float complex)); c5x_ = calloc(NMAX / 32, sizeof(float complex)); }
    memset(cx_, 0, sizeof(float complex) * (NMAX / 8));
    filbig(dd, npts, f0, newdat, cx_, &n5, &sq0);
    if (mode65 == 4) {
        if (!cx1_) cx1_ = calloc(NMAX / 8, sizeof(float complex));
        memset(cx1_, 0, sizeof(float complex) * (NMAX / 8));
        filbig(dd, npts, f0 + 355.297852f, newdat, cx1_, &n5, &sq0);   /* sq0 too, as decode65a.f90 */
    }
    if (nflip == 0) return;
    fil6521(cx_, n5, c5x_, &n6);
    float fsample = 1378.125f / 4.0f;
    dtbest = *dt;
    afc65b(c5x_, n6, fsample, nflip, mode65, a, &ccfbest, &dtbest);
    dtbest += 0.003628f;
    *dt = dtbest;
    *sync2 = 3.7e-4f * ccfbest / sq0;
    float complex *cx = mode65 == 4 ? cx1_ : cx_;   /* decode65a.f90: if(mode65.eq.4) cx=cx1 */
    a[3] = 0;
    twkfreq65(cx, n5, a);
    const int nsym = 126, nfft = 512;
    int j = (int)(dtbest * 1378.125f);
    for (int k = 1; k <= nsym; k++) {
        for (int i = 1; i <= nfft; i++) {
            j++;
            c5a[i - 1] = (j >= 1 && j <= NMAX / 8) ? cx[j - 1] : 0.0f;
        }
        jt_c2c(c5a, nfft, +1);
        for (int i = 1; i <= 512; i++) {
            int jj = i > 256 ? i - 512 : i;
            S1(jj, k) = crealf(c5a[i - 1]) * crealf(c5a[i - 1]) + cimagf(c5a[i - 1]) * cimagf(c5a[i - 1]);
        }
    }
    /* HF (no VHF features): no smoothing. minsmo = maxsmo = 0 for JT65A; for B and C width = 0
     * without VHF features, so ismo runs -1..0, both without smoothing, the same decode twice (see
     * the top). In the VHF pass, decode65a.f90's loop: for B and C the spectra are smoothed more
     * at each step, from about the Lorentzian width of the signal (vhf_width) to twice that, while
     * the soft decoder's quality improves; a Reed-Solomon decode ends it, deep-search decodes keep
     * the best. */
    const float df = 1378.125f / nfft;
    int minsmo = 0, maxsmo = 0, nn = 0, nftbest = 0, nsmobest = 0;
    float qualbest = 0, qual0 = -1.e30f;
    char decoded_best[23] = "";
    if (vhf.on && mode65 >= 2) {
        minsmo = (int)lroundf(vhf_width / df) - 1;
        maxsmo = 2 * (int)lroundf(vhf_width / df);
    }
    *nsmo = 0;
    for (int ismo = minsmo; ismo <= maxsmo; ismo++) {
        if (ismo > 0) {
            for (int k = 1; k <= 126; k++) {
                smo121(&S1(-255, k), 512);
                if (k == 1) nn++;
                if (nn >= 4) {
                    smo121(&S1(-255, k), 512);
                    if (k == 1) nn++;
                }
            }
        }
        for (int i = 1; i <= 66; i++) {
            int jj = i;
            if (mode65 == 2) jj = 2 * i - 1;
            if (mode65 == 4) jj = (int)lroundf((4 * (i - 1) * df - 355.297852f) / df) + 1;
            for (int k = 1; k <= 126; k++) s2[(k - 1) * 66 + i - 1] = S1(jj, k);
        }
        decode65b(s2, nflip, vhf.on ? ismo : 0, ntrials, naggressive, nft, qual, nhist, decoded);
        if (!vhf.on) { if (*nft == 1) param[9] = 0; return; }
        if (*nft == 1 || *nft > 2) {   /* any Reed-Solomon decode, with AP or not (nft 1 + 4 x type) */
            *nsmo = ismo;
            param[9] = ismo;
            break;
        } else if (*nft == 2) {
            if (*qual > qualbest) {
                strcpy(decoded_best, decoded);
                qualbest = *qual;
                nsmobest = ismo;
                nftbest = *nft;
            }
        }
        if (*qual < qual0) break;
        qual0 = *qual;
    }
    if (nftbest == 2 && *nft != 1 && *nft <= 2) {
        strcpy(decoded, decoded_best);
        *qual = qualbest;
        *nsmo = nsmobest;
        param[9] = nsmobest;
        *nft = 2;
    }
}

/* ---------------------------------------------------------------- subtract65 */
static void subtract65(float *dd, int npts, float f0, float dt, int mode65)
{
    enum { NFILT = 1600, NFFTS = 564480 };
    static float complex *cref, *camp, *cfilt, *cw;
    static int first = 1;
    const float pi = 4.0f * atanf(1.0f);
    if (first) {
        cref = calloc(NFFTS, sizeof(float complex));
        camp = calloc(NFFTS, sizeof(float complex));
        cfilt = calloc(NFFTS, sizeof(float complex));
        cw = calloc(NFFTS, sizeof(float complex));
        float sum = 0, window[NFILT + 1];
        for (int j = -NFILT / 2; j <= NFILT / 2; j++) {
            float c = cosf(pi * j / NFILT);
            window[j + NFILT / 2] = c * c;
            sum += window[j + NFILT / 2];
        }
        for (int i = -NFILT / 2; i <= NFILT / 2; i++) {
            int j = i + 1;
            if (j < 1) j += NFFTS;
            cw[j - 1] = window[i + NFILT / 2] / sum;
        }
        jt_c2c(cw, NFFTS, -1);
        first = 0;
    }
    int nstart = (int)(dt * 12000) + 1;
    const int nsym = 126, ns = 4458, nref = nsym * ns;
    double phi = 0.0;
    int ind = 1, isym = 1;
    for (int k = 1; k <= nsym; k++) {
        float omega;
        if (jt65_nprc[k - 1] == 1) omega = 2 * pi * f0;
        else { omega = 2 * pi * (f0 + 2.6917f * mode65 * (correct_[isym - 1] + 2)); isym++; }   /* WSJT-X: no mode65 */
        double dphi = omega / 12000.0f;
        for (int i = 1; i <= ns; i++) {
            cref[ind - 1] = cexpf(I * (float)phi);
            phi = fmod(phi + dphi, 2 * pi);
            int id = nstart - 1 + ind;
            camp[ind - 1] = (id >= 1 && id <= npts) ? dd[id - 1] * conjf(cref[ind - 1]) : 0.0f;
            ind++;
        }
    }
    const int nz = 561708;
    memcpy(cfilt, camp, sizeof(float complex) * nz);
    memset(cfilt + nz, 0, sizeof(float complex) * (NFFTS - nz));
    jt_c2c(cfilt, NFFTS, -1);
    float fac = 1.0f / (float)NFFTS;
    for (int i = 0; i < NFFTS; i++) cfilt[i] = fac * cfilt[i] * cw[i];
    jt_c2c(cfilt, NFFTS, +1);
    for (int i = 1; i <= nref; i++) {
        int j = nstart + i - 1;
        if (j >= 1 && j <= npts) dd[j - 1] -= 2 * crealf(cfilt[i - 1] * cref[i - 1]);
    }
}

/* ---------------------------------------------------------------- sh65 (shorthand messages) */
static void sh65snr(const float *x, int nz, float *snr)
{
    int ipk = 0;
    float smax = -1.e30f, s = 0, sq = 0;
    int ns = 0;
    for (int i = 1; i <= nz; i++) if (x[i - 1] > smax) { ipk = i; smax = x[i - 1]; }
    for (int i = 1; i <= nz; i++) if (abs(i - ipk) >= 3) { s += x[i - 1]; ns++; }
    float ave = s / ns;
    for (int i = 1; i <= nz; i++) if (abs(i - ipk) >= 3) sq += (x[i - 1] - ave) * (x[i - 1] - ave);
    float rms = sqrtf(sq / (nz - 2));
    *snr = (smax - ave) / rms;
}

/* The S/N of a shorthand message, measured as power rather than as sh65snr's peak-to-rms
 * statistic: in the unsmoothed spectra of the two phases that line up with the two tones, the energy
 * in the 5 bins around each tone less the noise there, against the noise per bin (the average over
 * ia2..ib2 of both phases away from both tones). Each block spans one 4-symbol tone segment
 * (2048 samples at 1378.125 Hz, T = 1.486 s), so signal/noise per bin is Es/N0 per segment, and
 * S/N in 2500 Hz is that over 2500 T. Plus SH65_CAL dB for what the blocks miss (the phases step by
 * 1/8 of a segment, so a block is off a segment by up to 1/16; 46.8 s of tones fill about 15.75 of
 * each phase's 17 blocks): the average shortfall measured from -10 to -30 dB. */
#define SH65_CAL 0.75f
static float sh65_snr(const float *ssr, int ia2, int ib2, int n1, int n2, int i1, int i2)
{
    enum { NFFTH = 2048, NH = NFFTH / 2 };
#define SSR(i, n) ssr[((n) - 1) * NFFTH + (i) + NH - 1]
    float noise = 0;
    int nn = 0;
    for (int n = n1; ; n = n2) {
        for (int i = ia2; i <= ib2; i++)
            if (abs(i - i1) > 4 && abs(i - i2) > 4) { noise += SSR(i, n); nn++; }
        if (n == n2) break;
    }
    if (nn == 0 || noise <= 0) return -30.0f;
    noise /= nn;
    float esn0 = 0;
    for (int t = 0; t < 2; t++) {
        int n = t ? n2 : n1, ic = t ? i2 : i1, ipk = ic;
        for (int i = ic - 2; i <= ic + 2; i++)
            if (i > -NH + 2 && i < NH - 1 && SSR(i, n) > SSR(ipk, n)) ipk = i;
        float e = 0;
        for (int i = ipk - 2; i <= ipk + 2; i++) if (i > -NH && i <= NH) e += SSR(i, n) - noise;
        esn0 += 0.5f * e / noise;
    }
    float t = 2048.0f / 1378.125f;
    float db = jt_db(esn0 > 1e-4f ? esn0 : 1e-4f) - jt_db(2500.0f * t) + SH65_CAL;
#undef SSR
    return db < -30.0f ? -30.0f : db;
}

static void sh65(const float complex *cx, int n5, int mode65, int ntol, float *xdf, int *nspecial, float *snrdb)
{
    enum { NFFTH = 2048, NH = NFFTH / 2 };
    static float ss[NFFTH * 16];   /* ss(-NH+1:NH,16) */
#define SSH(i, n) ss[((n) - 1) * NFFTH + (i) + NH - 1]
    static float ssraw[NFFTH * 16];
    static float complex c[NFFTH];
    float sigmax[17];
    int ipk[17];
    (void)n5;
    memset(ss, 0, sizeof ss);
    int jstep = NFFTH / 8, nblks = 272, ia = -jstep + 1;
    for (int iblk = 1; iblk <= nblks; iblk++) {
        int n = (iblk - 1) % 16 + 1;
        ia += jstep;
        memcpy(c, cx + ia - 1, sizeof c);
        jt_c2c(c, NFFTH, +1);
        for (int i = 0; i <= NFFTH - 1; i++) {
            int j = i > NH ? i - NFFTH : i;
            SSH(j, n) += crealf(c[i]) * crealf(c[i]) + cimagf(c[i]) * cimagf(c[i]);
        }
    }
    for (int i = 0; i < NFFTH * 16; i++) ss[i] *= 1.e-5f;
    memcpy(ssraw, ss, sizeof ss);   /* unsmoothed, for sh65_snr */
    float df = 1378.1285f / NFFTH;
    int nfac = 40 * mode65;
    for (int i = 1; i <= 2 * mode65; i++) smo121(ss, 16 * NFFTH);
    float fa = (float)-ntol, fb = (float)ntol;
    int ia2 = (int)lroundf(fa / df), ib2 = (int)lroundf(fb / df + 4.1f * nfac);
    if (ia2 < -NH + 1) ia2 = -NH + 1;
    if (ib2 > NH) ib2 = NH;
    float sbest = 0;
    int nbest = 1;
    for (int n = 1; n <= 16; n++) {
        sigmax[n] = 0;
        ipk[n] = 0;
        for (int i = ia2; i <= ib2; i++) {
            float sig = SSH(i, n);
            if (sig >= sigmax[n]) {
                ipk[n] = i;
                sigmax[n] = sig;
                if (sig >= sbest) { sbest = sig; nbest = n; }
            }
        }
    }
    int n2best = nbest + 8;
    if (n2best > 16) n2best = nbest - 8;
    *xdf = (ipk[nbest] < ipk[n2best] ? ipk[nbest] : ipk[n2best]) * df;
    *nspecial = 0;
    *snrdb = -30.0f;
    if (fabsf(*xdf) <= ntol) {
        int idiff = abs(ipk[nbest] - ipk[n2best]);
        float xk = (float)idiff / nfac;
        int k = (int)lroundf(xk);
        int iderr = (int)lroundf((xk - k) * nfac);
        int maxerr = (int)lroundf(0.02f * abs(idiff) + 0.51f);
        if (abs(iderr) <= maxerr && k >= 2 && k <= 4) *nspecial = k;
        float snr1 = 0, snr2 = 0, snr = 0;
        if (*nspecial > 0) {
            sh65snr(&SSH(ia2, nbest), ib2 - ia2 + 1, &snr1);
            sh65snr(&SSH(ia2, n2best), ib2 - ia2 + 1, &snr2);
            snr = 0.5f * (snr1 + snr2);
            /* WSJT-X: *snrdb = db(snr) - db(2500/df) - db(sqrt(nblks/4)) + 8, which reads 2-3 dB
             * high from -18 dB to the threshold and 2-3 dB low at -10 dB; see sh65_snr. */
            *snrdb = sh65_snr(ssraw, ia2, ib2, nbest, n2best, ipk[nbest], ipk[n2best]);
        }
        if (snr1 < 4.0f || snr2 < 4.0f || snr < 5.0f) *nspecial = 0;
    }
#undef SSH
}

/* ---------------------------------------------------------------- lorentzian, fchisq0 */
static float fchisq0(const float *y, int npts, const float *a)
{
    float chisq = 0;
    for (int i = 1; i <= npts; i++) {
        float x = (float)i, z = (x - a[2]) / (0.5f * a[3]), yfit = a[0];
        if (fabsf(z) < 3.0f) yfit = a[0] + a[1] * (1.0f / (1.0f + z * z) - 0.1f);
        chisq += (y[i - 1] - yfit) * (y[i - 1] - yfit);
    }
    return chisq;
}

/* lorentzian.f90: a(0) baseline, a(1) amplitude, a(2) x0, a(3) width (in bins of y), a(4) chisqr. */
static void lorentzian(const float *y, int npts, float a[5])
{
    float deltaa[4] = { 0.1f, 0.1f, 1.0f, 1.0f };
    float ymax = -1.e30f, width;
    int ipk = 1;
    for (int i = 0; i < 5; i++) a[i] = 0;
    for (int i = 1; i <= npts; i++) if (y[i - 1] > ymax) { ymax = y[i - 1]; ipk = i; }
    float base = 0;
    for (int i = 1; i <= 20; i++) base += y[i - 1] + y[npts - 20 + i - 1];
    base /= 40.0f;
    float stest = ymax - 0.5f * (ymax - base), ssum = y[ipk - 1];
    for (int i = 1; i <= 50; i++) { if (ipk + i > npts || y[ipk + i - 1] < stest) break; ssum += y[ipk + i - 1]; }
    for (int i = 1; i <= 50; i++) { if (ipk - i < 1 || y[ipk - i - 1] < stest) break; ssum += y[ipk - i - 1]; }
    float ww = ssum / y[ipk - 1];
    width = 2;
    float t = ww * ww - 5.67f;
    if (t > 0.0f) width = sqrtf(t);
    a[0] = base; a[1] = ymax - base; a[2] = (float)ipk; a[3] = width;
    float chisqr = 0, chisqr0 = 1.e6f;
    for (int iter = 1; iter <= 5; iter++) {
        for (int j = 0; j < 4; j++) {
            float chisq1 = fchisq0(y, npts, a), chisq2, chisq3, fn = 0, delta = deltaa[j];
            int guard = 0;
            do { a[j] += delta; chisq2 = fchisq0(y, npts, a); } while (chisq2 == chisq1 && ++guard < 1000);
            if (chisq2 > chisq1) {
                delta = -delta;
                a[j] += delta;
                float tmp = chisq1; chisq1 = chisq2; chisq2 = tmp;
            }
            for (guard = 0;; guard++) {
                fn += 1.0f;
                a[j] += delta;
                chisq3 = fchisq0(y, npts, a);
                if (chisq3 < chisq2 && guard < 1000) { chisq1 = chisq2; chisq2 = chisq3; } else break;
            }
            delta = delta * (1.0f / (1.0f + (chisq1 - chisq2) / (chisq3 - chisq2)) + 0.5f);
            a[j] -= delta;
            deltaa[j] = deltaa[j] * fn / 3.0f;
        }
        chisqr = fchisq0(y, npts, a);
        if (chisqr / chisqr0 > 0.99f) break;
        chisqr0 = chisqr;
    }
    a[4] = chisqr;
}

/* ---------------------------------------------------------------- avg65 (message averaging)
 * avg65 of jt65_decode.f90: each period's symbol spectra s1 (after decode65a's DF, drift and DT
 * fit) are saved, up to 64; those of the same odd/even period, DT within 0.2 s, frequency within
 * ntol and the same sync (normal or OOO) are added and decoded again (extract: Reed-Solomon, AP
 * and the deep search as set). */
#define MAXAVE 64
static struct {
    int first, clear;
    int iutc[MAXAVE], nfsave[MAXAVE], nflipsave[MAXAVE];
    float dtsave[MAXAVE], syncsave[MAXAVE];
    float *s1save;       /* s1save(-255:256,126,MAXAVE) */
    int nsum_last;
    int nsave, nutc0, nfreq0;
} av = { 1, 1, { 0 }, { 0 }, { 0 }, { 0 }, { 0 }, NULL, 0, 0, -999, -999 };

void jt65_clear_avg(void) { av.clear = 1; av.nsave = 0; av.nsum_last = 0; for (int i = 0; i < MAXAVE; i++) av.iutc[i] = -1; }

void jt65_avg_info(int *nsaved, int *nsum)
{
    int n = 0;
    if (!av.first && !av.clear) for (int i = 0; i < MAXAVE && av.iutc[i] >= 0; i++) n++;
    *nsaved = n;
    *nsum = av.nsum_last;
}

static void avg65(int nutc, int nsave, float snrsync, float dtxx, int nflip, int nfreq, int mode65, int ntol,
                  int ntrials, int naggressive, int *nftt, char avemsg[23], float *qave, int *nsum, int *nsmo)
{
    static float s1b[512 * 126], s2[66 * 126], s3c[64 * 63];
    const float dtdiff = 0.2f;
    char deepbest[23] = "";
    int nfttbest = 0, nsmobest = 0, nhist, ncount, ltext;
    float qualbest = 0, qual = 0;
    if (!av.s1save) av.s1save = malloc(sizeof(float) * 512 * 126 * MAXAVE);
    if (av.first || av.clear) {
        for (int i = 0; i < MAXAVE; i++) { av.iutc[i] = -1; av.nfsave[i] = 0; }
        nsave = 1;
        av.nsave = 1;
        av.first = 0;
        av.clear = 0;
    }
    *nftt = 0;
    avemsg[0] = 0;
    int saved = 0;
    for (int i = 0; i < MAXAVE; i++) {
        if (av.iutc[i] < 0) break;
        if (nutc == av.iutc[i] && abs(nfreq - av.nfsave[i]) <= ntol) { saved = 1; break; }
    }
    if (!saved) {   /* save data for message averaging */
        int k = nsave - 1;
        av.iutc[k] = nutc;
        av.syncsave[k] = snrsync;
        av.dtsave[k] = dtxx;
        av.nfsave[k] = nfreq;
        av.nflipsave[k] = nflip;
        memcpy(av.s1save + (size_t)k * 512 * 126, s1_, sizeof(float) * 512 * 126);
    }
    *nsum = 0;
    memset(s1b, 0, sizeof s1b);
    for (int i = 0; i < MAXAVE; i++) {   /* consider all saved spectra */
        if (av.iutc[i] < 0) break;
        if ((av.iutc[i] & 1) != (nutc & 1)) continue;         /* only the same (odd/even) sequence */
        if (fabsf(dtxx - av.dtsave[i]) > dtdiff) continue;    /* DT must match */
        if (abs(nfreq - av.nfsave[i]) > ntol) continue;       /* frequency must match */
        if (av.nflipsave[i] == 0) continue;                    /* no sync */
        if (nflip != av.nflipsave[i]) continue;                /* sync type must match */
        const float *src = av.s1save + (size_t)i * 512 * 126;
        for (int k = 0; k < 512 * 126; k++) s1b[k] += src[k];
        (*nsum)++;
    }
    av.nsum_last = *nsum;
    if (*nsum < 2) return;

    const float df = 1378.125f / 512.0f;
    int minsmo = 0, maxsmo = 0, nn = 0;
    if (mode65 >= 2) { minsmo = (int)lroundf(vhf_width / df); maxsmo = 2 * minsmo; }
#define S1B(jj, k) s1b[((k) - 1) * 512 + (jj) + 255]
    for (int ismo = minsmo; ismo <= maxsmo; ismo++) {
        *nftt = 0;
        if (ismo > 0) {
            for (int k = 1; k <= 126; k++) {
                smo121(&S1B(-255, k), 512);
                if (k == 1) nn++;
                if (nn >= 4) { smo121(&S1B(-255, k), 512); if (k == 1) nn++; }
            }
        }
        for (int i = 1; i <= 66; i++) {
            int jj = i;
            if (mode65 == 2) jj = 2 * i - 1;
            if (mode65 == 4) jj = (int)lroundf((4 * (i - 1) * df - 355.297852f) / df) + 1;
            for (int k = 1; k <= 126; k++) s2[(k - 1) * 66 + i - 1] = S1B(jj, k);
        }
        for (int j = 1; j <= 63; j++) {
            int k = nflip < 0 ? mdat2[j] : mdat[j];
            for (int i = 1; i <= 64; i++) s3c[(j - 1) * 64 + i - 1] = 4.e-5f * s2[(k - 1) * 66 + (i + 2) - 1];
        }
        int nadd = *nsum * ismo;
        extract(s3c, nadd, ntrials, naggressive, nflip, &ncount, &nhist, avemsg, &ltext, nftt, &qual);
        if (*nftt == 1 || *nftt > 2) {   /* Reed-Solomon, with AP or not: done (avg65 stops at nftt 1) */
            *nsmo = ismo;
            *qave = 0;
            return;
        } else if (*nftt == 2 && qual > qualbest) {
            strcpy(deepbest, avemsg);
            qualbest = qual;
            nsmobest = ismo;
            nfttbest = *nftt;
        }
    }
#undef S1B
    if (nfttbest == 2) {
        strcpy(avemsg, deepbest);
        *qave = qualbest;
        *nsmo = nsmobest;
        *nftt = 2;
    } else {
        *nftt = 0;
        avemsg[0] = 0;
    }
}

/* ---------------------------------------------------------------- the VHF pass
 * WSJT-X's JT65 decoder with its VHF features on (jt65_decode.f90 with bVHF, one pass): the
 * strongest sync at nfqso +- ntol (sync65's VHF mode), the Lorentzian width of the average
 * spectrum there (the smoothing for B and C), decode65a with AP and deep search as set, and when
 * that gives no plain Reed-Solomon decode, message averaging (avg65). Here it runs after the HF
 * passes, on the minute as received (they subtract what they decode), so the whole band is
 * still decoded as before; what it finds that they did not is added. Differences from WSJT-X:
 * one pass (WSJT-X's "Two pass" would subtract and look again), no subtraction, no shorthand (the
 * Sh option does that, as before), the S/N from the HF formula (tested within 1 dB; WSJT-X's VHF
 * formula is fitted to EME's spread signals), and an AP decode is taken as a Reed-Solomon one in
 * the smoothing loops (WSJT-X's decode65a and avg65 stop only at nft 1, so for B and C a later,
 * smoother attempt could throw an AP decode away; for A, with no smoothing, the same). Decodes
 * are flagged as WSJT-X does (ft, qual, nsum: see jt_decode). */
static int vhf_pass(float *dd0, int npts, const jt65_options *o, int mode65, jt_decode *out, int nout, int maxout)
{
    static candidate ca[MAXCAND];
    static float savg[NSZ + 2];
    const int minsync = 0, ntrials = 1000;   /* WSJT-X's defaults: MinSync 0, nTrials 6 (10^3) */
    float a[6] = { 0 }, a5[5];
    int nqsym, ncand = 0, first_time = 1;
    int nfa = o->nfa, nfb = o->nfb;
    thresh0 = 2.0f;
    if (o->nfqso > 0 && o->ntol < 1000) {
        nfa = o->nfqso - o->ntol > 200 ? o->nfqso - o->ntol : 200;
        nfb = o->nfqso + o->ntol < 4000 ? o->nfqso + o->ntol : 4000;
        thresh0 = 1.0f;
    }
    memset(ss_, 0, sizeof(float) * (size_t)MAXQSYM * NSZ);
    symspec65(dd0, npts, &nqsym, savg);
    const float df = 12000.0f / 8192.0f;
    int ia = (int)lroundf((nfa - 100) / df), ib = (int)lroundf((nfb + 100) / df);
    if (ia < 1) ia = 1;
    if (ib > NSZ) ib = NSZ;
    int nz = ib - ia + 1;
    if (nz < 50) return nout;
    float sum = 0;
    for (int i = ia; i <= ib; i++) sum += savg[i];
    if (isnan(sum)) return nout;
    lorentzian(&savg[ia], nz, a5);
    vhf_width = a5[3] * df;
    sync65(nfa, nfb, nqsym, ca, &ncand, 0, 1);
    for (int icand = 0; icand < ncand; icand++) {
        float sync1 = ca[icand].sync, dtx = ca[icand].dt, freq = ca[icand].freq, sync2 = 0, qual = 0;
        int nflip = (int)ca[icand].flip, nft = 0, nhist = 0, nsmo = 0;
        char decoded[23] = "";
        if (sync1 < (float)minsync) nflip = 0;
        decode65a(dd0, npts, &first_time, freq, nflip, mode65, ntrials, o->naggressive, &sync2, a, &dtx, &nft, &qual,
                  &nhist, &nsmo, decoded);
        if (nflip == 0) continue;
        int nfreq = (int)lroundf(freq + a[1]);
        int ndrift = (int)lroundf(2.0f * a[2]);
        int nsnr = sync2 > 0 ? (int)lroundf(10.0f * log10f(sync2) - 35) : -30;
        if (nsnr < -30) nsnr = -30;
        if (nsnr > -1) nsnr = -1;
        char got[2][23] = { "", "" };
        int ft[2] = { 0, 0 }, q[2] = { 0, 0 }, ns[2] = { 0, 0 };
        if (o->avg && nft != 1 && sync1 >= (float)minsync && (o->nutc != av.nutc0 || abs(nfreq - av.nfreq0) > o->ntol)) {
            int nftt = 0, nsum = 0, nsmoa = 0;
            float qave = 0;
            av.nutc0 = o->nutc;
            av.nfreq0 = nfreq;
            av.nsave = (av.nsave % MAXAVE) + 1;
            avg65(o->nutc, av.nsave, sync1, dtx, nflip, nfreq, mode65, o->ntol, ntrials, o->naggressive, &nftt, got[0],
                  &qave, &nsum, &nsmoa);
            if (nftt >= 1 && nsum >= 2 && got[0][0]) { ft[0] = nftt; q[0] = (int)qave; ns[0] = nsum; }
            else got[0][0] = 0;
        }
        if (decoded[0]) { strcpy(got[1], decoded); ft[1] = nft; q[1] = qual > 9999 ? 9999 : (int)qual; ns[1] = 1; }
        for (int g = 0; g < 2; g++) {
            if (!got[g][0] || nout >= maxout) continue;
            if (strcmp(got[g], "0123456789ABC") == 0) continue;   /* hint65's dummy */
            char msg[28];
            strcpy(msg, got[g]);
            if (nflip < 0) {   /* decoder.f90's jt65_decoded: the OOO flag */
                int n = (int)strlen(msg);
                if (n > 18) n = 18;
                msg[n] = 0;
                strcat(msg, " OOO");
            }
            int dupe = 0;
            for (int i = 0; i < nout; i++) if (strcmp(out[i].msg, msg) == 0) dupe = 1;
            if (dupe) continue;
            jt_decode *d = &out[nout++];
            d->snr = nsnr; d->dt = dtx - 1.0f; d->freq = (float)nfreq; d->drift = ndrift;
            d->sync = sync1; d->flip = nflip;
            strcpy(d->msg, msg);
            d->ft = ft[g]; d->qual = ft[g] == 2 ? q[g] : 0; d->nsum = ns[g];
        }
    }
    return nout;
}

/* ---------------------------------------------------------------- jt65_decode */
int jt65_decode(float *dd, int npts, const jt65_options *o, jt_decode *out, int maxout)
{
    static int setup = 0;
    static candidate ca[MAXCAND];
    static float savg[NSZ + 2];
    static char decs[50][23];
    float a[6];
    int ndecoded = 0, ndecoded0 = 0, nout = 0, npass, nvec;
    if (!setup) {
        setup65();
        ss_ = malloc(sizeof(float) * (size_t)MAXQSYM * NSZ);
        setup = 1;
    }
    /* The VHF pass decodes the minute as received: keep a copy before the HF passes subtract. */
    static float *dd0;
    vhf.on = 0;
    vhf_width = 0;
    if (o->clearave) jt65_clear_avg();
    if (o->vhf) {
        if (!dd0) dd0 = malloc(sizeof(float) * NMAX);
        memcpy(dd0, dd, sizeof(float) * (size_t)(npts < NMAX ? npts : NMAX));
    }
    if (o->ndepth == 1) { npass = 2; nvec = 100; }
    else if (o->ndepth == 2) { npass = 2; nvec = 1000; }
    else { npass = 4; nvec = 1000; }
    int minsync = 0;
    const int mode65 = o->mode65 == 2 || o->mode65 == 4 ? o->mode65 : 1;
    for (int ipass = 1; ipass <= npass; ipass++) {
        int first_time = 1, nsubtract = 1, nrob = 0, ncand = 0, nqsym;
        if (ipass == 1) thresh0 = 2.5f;
        else thresh0 = 2.0f;
        if (ipass == 4) { nsubtract = 0; nrob = 1; }
        memset(ss_, 0, sizeof(float) * (size_t)MAXQSYM * NSZ);
        symspec65(dd, npts, &nqsym, savg);
        sync65(o->nfa, o->nfb, nqsym, ca, &ncand, nrob, 0);
        if (ncand > 50 / ipass) ncand = 50 / ipass;
        int nflip = 1;
        char decoded[23] = "", decoded0[23] = "";
        float freq0 = 0;
        for (int icand = 0; icand < ncand; icand++) {
            float sync1 = ca[icand].sync, dtx = ca[icand].dt, freq = ca[icand].freq, sync2 = 0, qual;
            int nft = 0, nhist;
            if (o->shorthand) nflip = (int)ca[icand].flip;   /* as WSJT-X with VHF features */
            if (sync1 < (float)minsync) nflip = 0;
            int nsmo;
            decode65a(dd, npts, &first_time, freq, nflip, mode65, nvec, o->naggressive, &sync2, a, &dtx, &nft, &qual, &nhist, &nsmo, decoded);
            if (fabsf(a[1]) > 10.0f / ipass) continue;
            int ibad = 0;
            if (fabsf(a[1]) > 5.0f) ibad = 1;
            if (fabsf(a[2]) > 2.0f) ibad++;
            if (fabsf(dtx - 1.0f) > 2.5f) ibad++;
            if (ibad >= 2) continue;
            int nfreq = (int)lroundf(freq + a[1]);
            int ndrift = (int)lroundf(2.0f * a[2]);
            float s2db = 10.0f * log10f(sync2) - 35;
            int nsnr = (int)lroundf(s2db);
            if (nsnr < -30) nsnr = -30;
            if (nsnr > -1) nsnr = -1;
            /* nftt = 0 (no averaging on HF): jt65_decode.f90 goes straight to its label 5 */
            if (strcmp(decoded, decoded0) == 0 && fabsf(freq - freq0) < 3.0f && minsync >= 0) continue;
            if (decoded[0]) {
                if (nsubtract == 1) subtract65(dd, npts, freq, dtx, mode65);
                int ndupe = 0;
                for (int i = 0; i < ndecoded; i++) if (strcmp(decoded, decs[i]) == 0) { ndupe = 1; break; }
                if (!ndupe && sync1 >= (float)minsync) {
                    if (ndecoded < 50) ndecoded++;
                    strcpy(decs[ndecoded - 1], decoded);
                    if (nout < maxout) {
                        jt_decode *d = &out[nout++];
                        d->snr = nsnr; d->dt = dtx - 1.0f; d->freq = (float)nfreq; d->drift = ndrift;
                        d->sync = sync1; d->flip = nflip;
                        d->ft = 0; d->qual = 0; d->nsum = 0;
                        strcpy(d->msg, decoded);
                        if (nflip < 0) {   /* decoder.f90's jt65_decoded: the OOO flag */
                            int n = (int)strlen(d->msg);
                            if (n > 18) n = 18;
                            d->msg[n] = 0;
                            strcat(d->msg, " OOO");
                        }
                    }
                }
                strcpy(decoded0, decoded);
                freq0 = freq;
            }
        }
        if (ipass > 1 && ndecoded == ndecoded0) break;
        ndecoded0 = ndecoded;
    }
    if (o->shorthand && nout < maxout && o->nfqso > 0) {
        int newdat = 1, n5, nspecial;
        float sq0, xdf, snrdb;
        if (!cx_) { cx_ = calloc(NMAX / 8, sizeof(float complex)); c5x_ = calloc(NMAX / 32, sizeof(float complex)); }
        memset(cx_, 0, sizeof(float complex) * (NMAX / 8));
        /* filbig needs the flattened spectrum of what is left: symspec65 has it from the last pass. */
        filbig(dd, npts, (float)o->nfqso, &newdat, cx_, &n5, &sq0);
        sh65(cx_, n5, mode65, o->ntol, &xdf, &nspecial, &snrdb);
        if (nspecial > 0) {
            static const char *SH[] = { "", "", "RO", "RRR", "73" };
            jt_decode *d = &out[nout++];
            int nsnr = (int)lroundf(snrdb);
            if (nsnr < -30) nsnr = -30;
            if (nsnr > -1) nsnr = -1;
            d->snr = nsnr; d->dt = 0; d->freq = (float)lroundf(o->nfqso + xdf); d->drift = 0; d->sync = 0; d->flip = 0;
            d->ft = 0; d->qual = 0; d->nsum = 0;
            strcpy(d->msg, SH[nspecial]);
        }
    }
    if (o->vhf && nout < maxout) {
        vhf.on = 1;
        vhf.ap = o->ap;
        vhf.deep = o->deep;
        vhf.qso_progress = o->qso_progress;
        nout = vhf_pass(dd0, npts < NMAX ? npts : NMAX, o, mode65, out, nout, maxout);
        vhf.on = 0;
        vhf_width = 0;
    }
    return nout;
}

/* ---------------------------------------------------------------- the Reed-Solomon codec */
/* ftrsd/init_rs.c defines it with five arguments (rs2.h declares six, with a pad). */
void *init_rs_int(unsigned int symsize, unsigned int gfpoly, unsigned fcr, unsigned prim, unsigned int nroots);
void encode_rs_int(void *rs, int *data, int *parity);

/* ftrsdap.c sets up a new codec on every call and never frees it (in WSJT-X a few kB a
 * candidate); build.sh compiles it with init_rs_int renamed to this, which makes it once. */
void *jt_init_rs_once(int symsize, int gfpoly, int fcr, int prim, int nroots, int pad)
{
    static void *rs = NULL;
    (void)pad;
    if (!rs) rs = init_rs_int(symsize, gfpoly, fcr, prim, nroots);
    return rs;
}

/* rs_encode_ of wrapkarn.c: JT65's (63,12) code, 12 data symbols in, 63 channel symbols out. */
static void rs_encode(const int *dgen, int *sent)
{
    int dat1[12], b[51];
    void *rs = jt_init_rs_once(6, 0x43, 3, 1, 51, 0);
    for (int i = 0; i < 12; i++) dat1[i] = dgen[11 - i];
    encode_rs_int(rs, dat1, b);
    for (int i = 0; i < 51; i++) sent[50 - i] = b[i];
    for (int i = 0; i < 12; i++) sent[i + 51] = dat1[11 - i];
}

/* ---------------------------------------------------------------- gen65 */
int jt65_gen(const char *msg0, int itone[126], char sent_out[28])
{
    char message[23], cok[4], msgsent[23];
    int dgen[12], sent[63], nspecial, itype;
    float flip;
    while (*msg0 == ' ') msg0++;   /* strip leading blanks */
    snprintf(message, sizeof message, "%-22.22s", msg0);
    jt_chkmsg(message, cok, &nspecial, &flip);
    int ntest = flip < 0.0f ? 1 : 0;
    if (nspecial == 0) {
        jt_packmsg(message, dgen, &itype);
        jt_unpackmsg(dgen, msgsent);
        snprintf(sent_out, 28, "%-19.19s%s", msgsent, cok);
        jt_fmtmsg(sent_out);
        int n = (int)strlen(sent_out);
        while (n > 0 && sent_out[n - 1] == ' ') sent_out[--n] = 0;
        rs_encode(dgen, sent);
        interleave63(sent, 1);
        graycode65(sent, 63, 1);
        int k = 0;
        for (int j = 1; j <= 126; j++) itone[j - 1] = jt65_nprc[j - 1] == ntest ? sent[k++] + 2 : 0;
    } else {
        int k = 0;
        for (int j = 1; j <= 32 && k < 126; j++)
            for (int n = 1; n <= 4 && k < 126; n++) itone[k++] = (j & 1) ? 0 : 10 * nspecial;
        int n = 22;
        while (n > 0 && message[n - 1] == ' ') n--;
        memcpy(sent_out, message, n);
        sent_out[n] = 0;
        itype = 7;
    }
    return itype;
}
