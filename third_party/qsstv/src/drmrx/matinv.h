// easypal-next: added. Replaces the Numerical Recipes routines (nrutil, ludcmp, lubksb) that
// QSSTV's demodulator used for one matrix inversion; that code may not be redistributed.
#ifndef MATINV_H
#define MATINV_H

// Inverts the n x n matrix a into inv. Rows are lda (a) and ldinv (inv) floats apart.
// Uses LU decomposition with partial pivoting, in double precision.
// Returns false, leaving inv all zero, if the matrix is singular.
bool invertMatrix(const float *a, int lda, float *inv, int ldinv, int n);

#endif
