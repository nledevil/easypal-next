/*
 * osdwspr: WSJT-X's ordered-statistics decoder for WSPR's (162,50) convolutional code, ported
 * line for line from Fortran (third_party/wsjtx/lib/wsprd/osdwspr.f90, Steven Franke K9AN and
 * Joe Taylor K1JT, GPL-3) to C, because Emscripten has no Fortran compiler. wsprd.c calls it as
 * osdwspr_() when given -o <depth> and the Fano decoder fails (WSJT-X's Normal and Deep decoding
 * use -o 4); a result is only accepted when its callsign is already in wsprd's hash table.
 *
 * Arrays keep the Fortran's 1-based indices (element 0 unused), so each line can be checked
 * against the original. The one change: the Fortran sorts with Numerical Recipes' indexx, whose
 * licence doesn't allow redistribution, so sort_index() below is a plain stable insertion sort.
 * It gives the same ascending order; symbols of equal reliability may come out in another order,
 * which only changes which of two equally likely codewords is tried first.
 *
 * GPL-3, as the original.
 */
#include <string.h>
#include <math.h>

#define N 162
#define K 50
#define L 32

typedef signed char i1;   /* Fortran integer*1 */

static void sort_index(const float *arr, int n, int *indx)   /* indx(1:n): arr(indx) ascending */
{
    for (int j = 1; j <= n; j++) {
        int t = j;
        int i = j - 1;
        while (i >= 1 && arr[indx[i]] > arr[t]) { indx[i + 1] = indx[i]; i--; }
        indx[i + 1] = t;
    }
}

/* codeword = sum (xor) of the columns i of g2 where me(i) is 1 */
static void mrbencode(const i1 *me, i1 *codeword, i1 g2[N + 1][K + 1])
{
    for (int n = 1; n <= N; n++) codeword[n] = 0;
    for (int i = 1; i <= K; i++)
        if (me[i] == 1)
            for (int n = 1; n <= N; n++) codeword[n] ^= g2[n][i];
}

/* the next test error pattern of weight iorder; iflag: the lowest index set, or -1 at the end */
static void nextpat(i1 *mi, int k, int iorder, int *iflag)
{
    i1 ms[K + 1];
    int ind = -1;
    for (int i = 1; i <= k - 1; i++)
        if (mi[i] == 0 && mi[i + 1] == 1) ind = i;
    if (ind < 0) { *iflag = ind; return; }
    memset(ms, 0, sizeof ms);
    for (int i = 1; i <= ind - 1; i++) ms[i] = mi[i];
    ms[ind] = 1;
    ms[ind + 1] = 0;
    if (ind + 1 < k) {
        int sum = 0;
        for (int i = 1; i <= k; i++) sum += ms[i];
        int nz = iorder - sum;
        for (int i = k - nz + 1; i <= k; i++) ms[i] = 1;
    }
    for (int i = 1; i <= k; i++) mi[i] = ms[i];
    for (int i = 1; i <= k; i++)
        if (mi[i] == 1) { *iflag = i; break; }
}

/* boxit / fetchit: patterns of the first ntau parity bits, chained by value (Fortran common /boxes/) */
static int indexes[4000 + 1][3];
static int fp[525000 + 1];
static int np_[4000 + 1];

static int pattern(const i1 *e2, int ntau)
{
    int ipat = 0;
    for (int i = 1; i <= ntau; i++)
        if (e2[i] == 1) ipat += 1 << (ntau - i);
    return ipat;
}

static void boxit(int *reset, const i1 *e2, int ntau, int npindex, int i1_, int i2_)
{
    if (*reset) {
        for (int i = 0; i <= 525000; i++) fp[i] = -1;
        for (int i = 0; i <= 4000; i++) { np_[i] = -1; indexes[i][1] = -1; indexes[i][2] = -1; }
        *reset = 0;
    }
    indexes[npindex][1] = i1_;
    indexes[npindex][2] = i2_;
    int ipat = pattern(e2, ntau);
    int ip = fp[ipat];
    if (ip == -1) {
        fp[ipat] = npindex;
    } else {
        while (np_[ip] != -1) ip = np_[ip];
        np_[ip] = npindex;
    }
}

static void fetchit(int *reset, const i1 *e2, int ntau, int *i1_, int *i2_)
{
    static int lastpat, inext;
    if (*reset) { lastpat = -1; *reset = 0; }
    int ipat = pattern(e2, ntau);
    int index = fp[ipat];
    if (lastpat != ipat && index > 0) {
        *i1_ = indexes[index][1];
        *i2_ = indexes[index][2];
        inext = np_[index];
    } else if (lastpat == ipat && inext > 0) {
        *i1_ = indexes[inext][1];
        *i2_ = indexes[inext][2];
        inext = np_[inext];
    } else {
        *i1_ = -1;
        *i2_ = -1;
        inext = -1;
    }
    lastpat = ipat;
}

void osdwspr_(float ss_[], unsigned char apmask_[], int *ndeep, unsigned char cw_[], int *nhardmin, float *dmin)
{
    static const i1 gg[64 + 1] = {0,
        1,1,0,1,0,1,0,0,1,0,0,0,1,1,0,0,1,0,1,0,0,1,0,1,1,1,0,1,1,0,0,0,
        0,1,0,0,0,0,0,0,1,0,0,1,1,1,1,0,0,0,1,0,0,1,0,0,1,0,1,1,1,1,1,1};
    static i1 gen[K + 1][N + 1];
    static int first = 1;
    static i1 genmrb[K + 1][N + 1], g2[N + 1][K + 1];
    i1 apmaskr[N + 1], temp[K + 1], m0[K + 1], me[K + 1], mi[K + 1], misub[K + 1];
    i1 e2sub[N - K + 1], e2[N - K + 1], ui[N - K + 1], r2pat[N - K + 1];
    i1 cw[N + 1], ce[N + 1], c0[N + 1], hdec[N + 1], tmp1[N + 1];
    int indices[N + 1], nxor[N + 1], indx[N + 1];
    float rx[N + 1], absrx[N + 1], tmpf[N + 1];
    int i, nord = 0, npre1 = 0, npre2 = 0, nt = 0, ntheta = 0, ntau = 0, iflag;
    int ntotal, nrejected;
    int reset;

    if (first) {   /* fill the generator matrix */
        memset(gen, 0, sizeof gen);
        for (int j = 1; j <= 2 * L; j++) gen[1][j] = gg[j];
        for (i = 2; i <= K; i++)
            for (int j = 1; j <= N; j++) gen[i][j] = gen[i - 1][((j - 1 - 2 + N) % N) + 1];   /* cshift(.,-2) */
        first = 0;
    }

    for (i = 1; i <= N; i++) {
        rx[i] = ss_[i - 1] / 127.0f;
        apmaskr[i] = (i1)apmask_[i - 1];
    }

    /* Hard decisions on the received word. */
    for (i = 1; i <= N; i++) hdec[i] = rx[i] >= 0 ? 1 : 0;

    /* Use magnitude of received symbols as a measure of reliability. */
    for (i = 1; i <= N; i++) absrx[i] = fabsf(rx[i]);
    sort_index(absrx, N, indx);

    /* Re-order the columns of the generator matrix in order of decreasing reliability. */
    for (i = 1; i <= N; i++) {
        for (int k = 1; k <= K; k++) genmrb[k][i] = gen[k][indx[N + 1 - i]];
        indices[i] = indx[N + 1 - i];
    }

    /* Gaussian elimination: the most reliable received bits in positions 1:K. */
    for (int id = 1; id <= K; id++) {
        for (int icol = id; icol <= K + 20; icol++) {   /* the 20 is ad hoc - beware */
            if (genmrb[id][icol] == 1) {
                if (icol != id) {
                    for (int k = 1; k <= K; k++) temp[k] = genmrb[k][id];
                    for (int k = 1; k <= K; k++) genmrb[k][id] = genmrb[k][icol];
                    for (int k = 1; k <= K; k++) genmrb[k][icol] = temp[k];
                    int itmp = indices[id];
                    indices[id] = indices[icol];
                    indices[icol] = itmp;
                }
                for (int ii = 1; ii <= K; ii++)
                    if (ii != id && genmrb[ii][id] == 1)
                        for (int n = 1; n <= N; n++) genmrb[ii][n] ^= genmrb[id][n];
                break;
            }
        }
    }

    for (int n = 1; n <= N; n++)
        for (int k = 1; k <= K; k++) g2[n][k] = genmrb[k][n];

    /* hdec=hdec(indices), absrx=absrx(indices), rx=rx(indices), apmaskr=apmaskr(indices) */
    for (i = 1; i <= N; i++) tmp1[i] = hdec[indices[i]];
    memcpy(hdec, tmp1, sizeof hdec);
    for (i = 1; i <= K; i++) m0[i] = hdec[i];
    for (i = 1; i <= N; i++) tmpf[i] = absrx[indices[i]];
    memcpy(absrx, tmpf, sizeof absrx);
    for (i = 1; i <= N; i++) tmpf[i] = rx[indices[i]];
    memcpy(rx, tmpf, sizeof rx);
    for (i = 1; i <= N; i++) tmp1[i] = apmaskr[indices[i]];
    memcpy(apmaskr, tmp1, sizeof apmaskr);

    mrbencode(m0, c0, g2);

    *nhardmin = 0;
    *dmin = 0.0f;
    for (i = 1; i <= N; i++) {
        nxor[i] = c0[i] ^ hdec[i];
        *nhardmin += nxor[i];
        *dmin += nxor[i] * absrx[i];
    }
    memcpy(cw, c0, sizeof cw);
    ntotal = 0;
    nrejected = 0;

    if (*ndeep <= 0) goto done;   /* norder=0 */
    if (*ndeep > 5) *ndeep = 5;
    if (*ndeep == 1) { nord = 1; npre1 = 0; npre2 = 0; nt = 66; ntheta = 16; }
    else if (*ndeep == 2) { nord = 1; npre1 = 1; npre2 = 0; nt = 66; ntheta = 22; ntau = 16; }
    else if (*ndeep == 3) { nord = 1; npre1 = 1; npre2 = 1; nt = 66; ntheta = 22; ntau = 16; }
    else if (*ndeep == 4) { nord = 2; npre1 = 1; npre2 = 1; nt = 66; ntheta = 22; ntau = 16; }
    else if (*ndeep == 5) { nord = 3; npre1 = 1; npre2 = 1; nt = 66; ntheta = 22; ntau = 16; }

    for (int iorder = 1; iorder <= nord; iorder++) {
        for (i = 1; i <= K - iorder; i++) misub[i] = 0;
        for (i = K - iorder + 1; i <= K; i++) misub[i] = 1;
        iflag = K - iorder + 1;
        while (iflag >= 0) {
            int iend = (iorder == nord && npre1 == 0) ? iflag : 1;
            float d1 = 0.0f;
            for (int n1 = iflag; n1 >= iend; n1--) {
                memcpy(mi, misub, sizeof mi);
                mi[n1] = 1;
                int masked = 0;
                for (i = 1; i <= K; i++) if (apmaskr[i] & mi[i]) masked = 1;
                if (masked) continue;
                ntotal++;
                for (i = 1; i <= K; i++) me[i] = m0[i] ^ mi[i];
                int nd1Kpt;
                if (n1 == iflag) {
                    mrbencode(me, ce, g2);
                    for (i = 1; i <= N - K; i++) e2sub[i] = ce[K + i] ^ hdec[K + i];
                    memcpy(e2, e2sub, sizeof e2);
                    nd1Kpt = 1;
                    for (i = 1; i <= nt; i++) nd1Kpt += e2sub[i];
                    d1 = 0.0f;
                    for (i = 1; i <= K; i++) d1 += (me[i] ^ hdec[i]) * absrx[i];
                } else {
                    for (i = 1; i <= N - K; i++) e2[i] = e2sub[i] ^ g2[K + i][n1];
                    nd1Kpt = 2;
                    for (i = 1; i <= nt; i++) nd1Kpt += e2[i];
                }
                if (nd1Kpt <= ntheta) {
                    mrbencode(me, ce, g2);
                    int nh = 0;
                    for (i = 1; i <= N; i++) { nxor[i] = ce[i] ^ hdec[i]; nh += nxor[i]; }
                    float dd;
                    if (n1 == iflag) {
                        dd = d1;
                        for (i = 1; i <= N - K; i++) dd += e2sub[i] * absrx[K + i];
                    } else {
                        dd = d1 + (ce[n1] ^ hdec[n1]) * absrx[n1];
                        for (i = 1; i <= N - K; i++) dd += e2[i] * absrx[K + i];
                    }
                    if (dd < *dmin) {
                        *dmin = dd;
                        memcpy(cw, ce, sizeof cw);
                        *nhardmin = nh;
                    }
                } else {
                    nrejected++;
                }
            }
            /* the next test error pattern; iflag goes negative after the last of weight iorder */
            nextpat(misub, K, iorder, &iflag);
        }
    }

    if (npre2 == 1) {
        reset = 1;
        ntotal = 0;
        for (int a = K; a >= 1; a--) {
            for (int b = a - 1; b >= 1; b--) {
                ntotal++;
                for (i = 1; i <= ntau; i++) mi[i] = g2[K + i][a] ^ g2[K + i][b];
                boxit(&reset, mi, ntau, ntotal, a, b);
            }
        }

        reset = 1;
        /* Now run through again and do the second pre-processing rule */
        for (i = 1; i <= K - nord; i++) misub[i] = 0;
        for (i = K - nord + 1; i <= K; i++) misub[i] = 1;
        iflag = K - nord + 1;
        while (iflag >= 0) {
            for (i = 1; i <= K; i++) me[i] = m0[i] ^ misub[i];
            mrbencode(me, ce, g2);
            for (i = 1; i <= N - K; i++) e2sub[i] = ce[K + i] ^ hdec[K + i];
            for (int i2 = 0; i2 <= ntau; i2++) {
                memset(ui, 0, sizeof ui);
                if (i2 > 0) ui[i2] = 1;
                for (i = 1; i <= N - K; i++) r2pat[i] = e2sub[i] ^ ui[i];
                for (;;) {   /* 778 */
                    int in1, in2;
                    fetchit(&reset, r2pat, ntau, &in1, &in2);
                    if (!(in1 > 0 && in2 > 0)) break;
                    memcpy(mi, misub, sizeof mi);
                    mi[in1] = 1;
                    mi[in2] = 1;
                    int sum = 0, masked = 0;
                    for (i = 1; i <= K; i++) { sum += mi[i]; if (apmaskr[i] & mi[i]) masked = 1; }
                    if (sum < nord + npre1 + npre2 || masked) break;   /* Fortran "cycle": the next i2 */
                    for (i = 1; i <= K; i++) me[i] = m0[i] ^ mi[i];
                    mrbencode(me, ce, g2);
                    float dd = 0.0f;
                    int nh = 0;
                    for (i = 1; i <= N; i++) { nxor[i] = ce[i] ^ hdec[i]; nh += nxor[i]; dd += nxor[i] * absrx[i]; }
                    if (dd < *dmin) {
                        *dmin = dd;
                        memcpy(cw, ce, sizeof cw);
                        *nhardmin = nh;
                    }
                }
            }
            nextpat(misub, K, nord, &iflag);
        }
    }

done:
    /* Re-order the codeword to as-received order: cw(indices)=cw */
    for (i = 1; i <= N; i++) cw_[indices[i] - 1] = (unsigned char)cw[i];
    (void)ntotal;
    (void)nrejected;
}
