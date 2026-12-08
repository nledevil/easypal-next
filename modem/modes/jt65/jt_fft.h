/* FFTs for the JT65 and JT9 ports, standing in for WSJT-X's four2a.f90 (and the FFTW plans
 * filbig.f90 and downsam9.f90 make themselves): single-precision FFTW, one plan per size and
 * kind, kept for the module's life. GPL-3. */
#ifndef JT_FFT_H
#define JT_FFT_H
#include <complex.h>

/* four2a(a,n,1,isign,1): complex, in place. isign -1 forward (FFTW_FORWARD), +1 backward. */
void jt_c2c(float complex *a, int n, int isign);
/* four2a(a,n,1,-1,0): real to complex, forward. in: n reals; out: n/2+1 complex. */
void jt_r2c(const float *in, float complex *out, int n);
/* pctile.f90: the npct-th percentile of x(1:n) (x unchanged). */
float jt_pctile(const float *x, int n, int npct);
/* db.f90 */
float jt_db(float x);
#endif
