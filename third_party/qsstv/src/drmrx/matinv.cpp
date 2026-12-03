// easypal-next: added, written from scratch (GPL-3 like the rest of this tree).
// Textbook LU decomposition with partial pivoting (Doolittle form, as in Golub & Van Loan,
// "Matrix Computations", section 3.4), then one forward and back substitution per column
// of the identity matrix.

#include "matinv.h"

#include <cmath>
#include <utility>
#include <vector>

bool invertMatrix(const float *a, int lda, float *inv, int ldinv, int n)
{
    std::vector<double> lu(static_cast<size_t>(n) * n);
    std::vector<int> perm(n);
    for (int i = 0; i < n; i++)
        for (int j = 0; j < n; j++) lu[static_cast<size_t>(i) * n + j] = a[static_cast<size_t>(i) * lda + j];
    auto at = [&](int i, int j) -> double & { return lu[static_cast<size_t>(i) * n + j]; };

    bool ok = true;
    // Factor P*A = L*U. L (unit diagonal) goes below the diagonal of lu, U on and above it.
    for (int k = 0; k < n && ok; k++) {
        int p = k;
        for (int i = k + 1; i < n; i++)
            if (std::fabs(at(i, k)) > std::fabs(at(p, k))) p = i;
        perm[k] = p;
        if (at(p, k) == 0.0) {
            ok = false;
            break;
        }
        if (p != k)
            for (int j = 0; j < n; j++) std::swap(at(k, j), at(p, j));
        const double pivot = at(k, k);
        for (int i = k + 1; i < n; i++) {
            const double factor = at(i, k) / pivot;
            at(i, k) = factor;
            if (factor != 0.0)
                for (int j = k + 1; j < n; j++) at(i, j) -= factor * at(k, j);
        }
    }

    if (!ok) {
        for (int i = 0; i < n; i++)
            for (int j = 0; j < n; j++) inv[static_cast<size_t>(i) * ldinv + j] = 0.0f;
        return false;
    }

    // Column j of the inverse solves A*x = e_j: permute e_j, then L*y = P*e_j, then U*x = y.
    std::vector<double> x(n);
    for (int j = 0; j < n; j++) {
        for (int i = 0; i < n; i++) x[i] = (i == j) ? 1.0 : 0.0;
        for (int k = 0; k < n; k++)
            if (perm[k] != k) std::swap(x[k], x[perm[k]]);
        for (int i = 1; i < n; i++) {
            double s = x[i];
            for (int k = 0; k < i; k++) s -= at(i, k) * x[k];
            x[i] = s;
        }
        for (int i = n - 1; i >= 0; i--) {
            double s = x[i];
            for (int k = i + 1; k < n; k++) s -= at(i, k) * x[k];
            x[i] = s / at(i, i);
        }
        for (int i = 0; i < n; i++) inv[static_cast<size_t>(i) * ldinv + j] = static_cast<float>(x[i]);
    }
    return true;
}
