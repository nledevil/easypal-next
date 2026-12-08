/* See jt_fft.h. */
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include "jt_fft.h"
#include <fftw3.h>

#define MAXPLANS 24
static struct { int n, kind; fftwf_plan p; float complex *buf; float *rbuf; } plans[MAXPLANS];
static int nplans = 0;

/* kind: -1/+1 complex forward/backward, 0 real to complex */
static int plan_for(int n, int kind)
{
    for (int i = 0; i < nplans; i++) if (plans[i].n == n && plans[i].kind == kind) return i;
    if (nplans == MAXPLANS) abort();
    int i = nplans++;
    plans[i].n = n;
    plans[i].kind = kind;
    plans[i].buf = fftwf_malloc(sizeof(float complex) * (n + 2));
    if (kind == 0) {
        plans[i].rbuf = fftwf_malloc(sizeof(float) * (n + 2));
        plans[i].p = fftwf_plan_dft_r2c_1d(n, plans[i].rbuf, (fftwf_complex *)plans[i].buf, FFTW_ESTIMATE);
    } else {
        plans[i].rbuf = NULL;
        plans[i].p = fftwf_plan_dft_1d(n, (fftwf_complex *)plans[i].buf, (fftwf_complex *)plans[i].buf,
                                       kind < 0 ? FFTW_FORWARD : FFTW_BACKWARD, FFTW_ESTIMATE);
    }
    return i;
}

void jt_c2c(float complex *a, int n, int isign)
{
    int i = plan_for(n, isign < 0 ? -1 : 1);
    memcpy(plans[i].buf, a, sizeof(float complex) * n);
    fftwf_execute(plans[i].p);
    memcpy(a, plans[i].buf, sizeof(float complex) * n);
}

void jt_r2c(const float *in, float complex *out, int n)
{
    int i = plan_for(n, 0);
    memcpy(plans[i].rbuf, in, sizeof(float) * n);
    fftwf_execute(plans[i].p);
    memcpy(out, plans[i].buf, sizeof(float complex) * (n / 2 + 1));
}

static int cmpf(const void *a, const void *b)
{
    float x = *(const float *)a, y = *(const float *)b;
    return x < y ? -1 : x > y;
}

float jt_pctile(const float *x, int n, int npct)
{
    if (n < 0 || npct < 0 || npct > 100) return 1.0f;
    if (n == 0) return 0.0f;
    static float *tmp = NULL;
    static int cap = 0;
    if (n > cap) { free(tmp); cap = n; tmp = malloc(sizeof(float) * cap); }
    memcpy(tmp, x, sizeof(float) * n);
    qsort(tmp, n, sizeof(float), cmpf);
    int j = (int)lroundf((float)n * 0.01f * (float)npct);
    if (j < 1) j = 1;
    if (j > n) j = n;
    return tmp[j - 1];
}

float jt_db(float x)
{
    return x > 1.259e-10f ? 10.0f * log10f(x) : -99.0f;
}
