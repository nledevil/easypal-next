/*
 * JT65 and JT9 message packing: a C port of WSJT-X's lib/packjt.f90 (module packjt: packmsg,
 * unpackmsg, packcall, unpackcall, packgrid, unpackgrid, packtext, unpacktext, getpfx1, getpfx2,
 * grid2k, k2grid, nchar), with grid2deg.f90, deg2grid.f90, fmtmsg.f90, chkmsg.f90 and the prefix
 * and suffix tables of pfx.f90. The Fortran originals are vendored unchanged in
 * third_party/wsjtx/lib (WSJT-X commit b4f9a43) and are the reference: this file follows them
 * line by line, with Fortran's blank-padded fixed-length strings kept as such (1-based
 * substrings are written S(i) = s[i-1]). GPL-3, as WSJT-X.
 *
 * Not ported: the user-configured add-on prefix (common /pfxcom/ addpfx, k=449), which WSJT-X
 * sets from its settings: here it is always blank, as in a default WSJT-X.
 */
#include <string.h>
#include <stdlib.h>
#include <math.h>
#include "packjt.h"

#define NBASE (37 * 36 * 10 * 27 * 27 * 27)   /* 262177560 */
#define NGBASE (180 * 180)
#define NZ 339
#define NZ2 12

static const char *pfx[NZ] = {
  "1A", "1S", "3A", "3B6", "3B8", "3B9", "3C", "3C0",
  "3D2", "3D2C", "3D2R", "3DA", "3V", "3W", "3X", "3Y",
  "3YB", "3YP", "4J", "4L", "4S", "4U1I", "4U1U", "4W",
  "4X", "5A", "5B", "5H", "5N", "5R", "5T", "5U",
  "5V", "5W", "5X", "5Z", "6W", "6Y", "7O", "7P",
  "7Q", "7X", "8P", "8Q", "8R", "9A", "9G", "9H",
  "9J", "9K", "9L", "9M2", "9M6", "9N", "9Q", "9U",
  "9V", "9X", "9Y", "A2", "A3", "A4", "A5", "A6",
  "A7", "A9", "AP", "BS7", "BV", "BV9", "BY", "C2",
  "C3", "C5", "C6", "C9", "CE", "CE0X", "CE0Y", "CE0Z",
  "CE9", "CM", "CN", "CP", "CT", "CT3", "CU", "CX",
  "CY0", "CY9", "D2", "D4", "D6", "DL", "DU", "E3",
  "E4", "EA", "EA6", "EA8", "EA9", "EI", "EK", "EL",
  "EP", "ER", "ES", "ET", "EU", "EX", "EY", "EZ",
  "F", "FG", "FH", "FJ", "FK", "FKC", "FM", "FO",
  "FOA", "FOC", "FOM", "FP", "FR", "FRG", "FRJ", "FRT",
  "FT5W", "FT5X", "FT5Z", "FW", "FY", "M", "MD", "MI",
  "MJ", "MM", "MU", "MW", "H4", "H40", "HA", "HB",
  "HB0", "HC", "HC8", "HH", "HI", "HK", "HK0", "HK0M",
  "HL", "HM", "HP", "HR", "HS", "HV", "HZ", "I",
  "IS", "IS0", "J2", "J3", "J5", "J6", "J7", "J8",
  "JA", "JDM", "JDO", "JT", "JW", "JX", "JY", "K",
  "KG4", "KH0", "KH1", "KH2", "KH3", "KH4", "KH5", "KH5K",
  "KH6", "KH7", "KH8", "KH9", "KL", "KP1", "KP2", "KP4",
  "KP5", "LA", "LU", "LX", "LY", "LZ", "OA", "OD",
  "OE", "OH", "OH0", "OJ0", "OK", "OM", "ON", "OX",
  "OY", "OZ", "P2", "P4", "PA", "PJ2", "PJ7", "PY",
  "PY0F", "PT0S", "PY0T", "PZ", "R1F", "R1M", "S0", "S2",
  "S5", "S7", "S9", "SM", "SP", "ST", "SU", "SV",
  "SVA", "SV5", "SV9", "T2", "T30", "T31", "T32", "T33",
  "T5", "T7", "T8", "T9", "TA", "TF", "TG", "TI",
  "TI9", "TJ", "TK", "TL", "TN", "TR", "TT", "TU",
  "TY", "TZ", "UA", "UA2", "UA9", "UK", "UN", "UR",
  "V2", "V3", "V4", "V5", "V6", "V7", "V8", "VE",
  "VK", "VK0H", "VK0M", "VK9C", "VK9L", "VK9M", "VK9N", "VK9W",
  "VK9X", "VP2E", "VP2M", "VP2V", "VP5", "VP6", "VP6D", "VP8",
  "VP8G", "VP8H", "VP8O", "VP8S", "VP9", "VQ9", "VR", "VU",
  "VU4", "VU7", "XE", "XF4", "XT", "XU", "XW", "XX9",
  "XZ", "YA", "YB", "YI", "YJ", "YK", "YL", "YN",
  "YO", "YS", "YU", "YV", "YV0", "Z2", "Z3", "ZA",
  "ZB", "ZC4", "ZD7", "ZD8", "ZD9", "ZF", "ZK1N", "ZK1S",
  "ZK2", "ZK3", "ZL", "ZL7", "ZL8", "ZL9", "ZP", "ZS",
  "ZS8", "KC4", "E5",
};
static const char sfx[NZ2] = { 'P', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'A' };
static const char addpfx[9] = "        ";   /* common/pfxcom/: blank (see the top) */

/* ---------------------------------------------------------------- Fortran strings */
/* d (n characters) = s (up to sn characters, or to its NUL), blank padded. */
static void fset(char *d, int n, const char *s, int sn)
{
    int i = 0;
    for (; i < n && i < sn && s[i]; i++) d[i] = s[i];
    for (; i < n; i++) d[i] = ' ';
}
static int len_trim(const char *s, int n)
{
    while (n > 0 && s[n - 1] == ' ') n--;
    return n;
}
/* index(s(1:n), c): 1-based position, 0 if absent. */
static int findc(const char *s, int n, char c)
{
    for (int i = 0; i < n; i++) if (s[i] == c) return i + 1;
    return 0;
}
static int feq(const char *a, const char *b, int n)   /* a(1:n) == b, b blank padded */
{
    int bl = (int)strlen(b);
    for (int i = 0; i < n; i++) if (a[i] != (i < bl ? b[i] : ' ')) return 0;
    return 1;
}
static int isdig(char c) { return c >= '0' && c <= '9'; }
static int isup(char c) { return c >= 'A' && c <= 'Z'; }

/* Fortran list-directed read of one integer from s(1:n): blanks around an optional sign and
 * digits. Returns 0 for what Fortran would take as an error or end of record. */
static int fread_int(const char *s, int n, int *out)
{
    int i = 0, sign = 1, v = 0, nd = 0;
    while (i < n && s[i] == ' ') i++;
    if (i < n && (s[i] == '+' || s[i] == '-')) { if (s[i] == '-') sign = -1; i++; }
    while (i < n && isdig(s[i])) { v = 10 * v + (s[i] - '0'); i++; nd++; }
    if (nd == 0) return 0;
    while (i < n && s[i] == ' ') i++;
    if (i < n && s[i] != ',' && s[i] != '/') return 0;
    *out = sign * v;
    return 1;
}
/* write(..,'(i3.2)') n: "-05", " 05", "-15". */
static void i3_2(char *d, int n)
{
    int a = abs(n);
    d[0] = n < 0 ? '-' : ' ';
    d[1] = (char)('0' + (a / 10) % 10);
    d[2] = (char)('0' + a % 10);
}

/* ---------------------------------------------------------------- grids */
static void grid2deg(const char *grid0, float *dlong, float *dlat)
{
    char g[6];
    memcpy(g, grid0, 6);
    int i = (unsigned char)g[4];
    if (g[4] == ' ' || i <= 64 || i >= 128) { g[4] = 'm'; g[5] = 'm'; }
    if (g[0] >= 'a' && g[0] <= 'z') g[0] = (char)(g[0] + 'A' - 'a');
    if (g[1] >= 'a' && g[1] <= 'z') g[1] = (char)(g[1] + 'A' - 'a');
    if (g[4] >= 'A' && g[4] <= 'Z') g[4] = (char)(g[4] - 'A' + 'a');
    if (g[5] >= 'A' && g[5] <= 'Z') g[5] = (char)(g[5] - 'A' + 'a');
    int nlong = 180 - 20 * (g[0] - 'A');
    int n20d = 2 * (g[2] - '0');
    float xminlong = 5 * (g[4] - 'a' + 0.5f);
    *dlong = nlong - n20d - xminlong / 60.0f;
    int nlat = -90 + 10 * (g[1] - 'A') + g[3] - '0';
    float xminlat = 2.5f * (g[5] - 'a' + 0.5f);
    *dlat = nlat + xminlat / 60.0f;
}

static void deg2grid(float dlong0, float dlat, char grid[6])
{
    float dlong = dlong0;
    if (dlong < -180.0f) dlong += 360.0f;
    if (dlong > 180.0f) dlong -= 360.0f;
    int nlong = (int)(60.0f * (180.0f - dlong) / 5.0f);
    int n1 = nlong / 240, n2 = (nlong - 240 * n1) / 24, n3 = nlong - 240 * n1 - 24 * n2;
    grid[0] = (char)('A' + n1);
    grid[2] = (char)('0' + n2);
    grid[4] = (char)('a' + n3);
    int nlat = (int)(60.0f * (dlat + 90) / 2.5f);
    n1 = nlat / 240; n2 = (nlat - 240 * n1) / 24; n3 = nlat - 240 * n1 - 24 * n2;
    grid[1] = (char)('A' + n1);
    grid[3] = (char)('0' + n2);
    grid[5] = (char)('a' + n3);
}

static int grid2k(const char grid[6])
{
    float xlong, xlat;
    grid2deg(grid, &xlong, &xlat);
    int nlong = (int)lroundf(xlong), nlat = (int)lroundf(xlat);
    int k = 0;
    if (nlat >= 85) k = 5 * (nlong + 179) / 2 + nlat - 84;
    return k;
}

static void k2grid(int k, char grid[6])
{
    int nlong = 2 * (((k - 1) / 5) % 90) - 179;
    if (k > 450) nlong += 180;
    int nlat = ((k - 1) % 5) + 85;
    deg2grid((float)nlong, (float)nlat, grid);
}

/* ---------------------------------------------------------------- calls */
static int nchar(char c)
{
    if (isdig(c)) return c - '0';
    if (isup(c)) return c - 'A' + 10;
    if (c >= 'a' && c <= 'z') return c - 'a' + 10;
    return 36;   /* a blank (Fortran stops on anything below a blank: none reach here) */
}

/* callsign: 6 characters, changed in place as Fortran does (3DA0 and 3X work-arounds). */
static void packcall(char *callsign, int *ncall, int *text)
{
    char tmp[6];
    *text = 0;
    if (feq(callsign, "3DA0", 4)) { char t[6]; fset(t, 6, "3D0", 3); t[3] = callsign[4]; t[4] = callsign[5]; t[5] = ' '; memcpy(callsign, t, 6); }
    if (callsign[0] == '3' && callsign[1] == 'X' && isup(callsign[2])) {
        char t[6]; t[0] = 'Q'; memcpy(t + 1, callsign + 2, 4); t[5] = ' '; memcpy(callsign, t, 6);
    }
    if (feq(callsign, "CQ ", 3)) {
        *ncall = NBASE + 1;
        if (isdig(callsign[3]) && isdig(callsign[4]) && isdig(callsign[5])) {
            int nfreq = (callsign[3] - '0') * 100 + (callsign[4] - '0') * 10 + (callsign[5] - '0');
            *ncall = NBASE + 3 + nfreq;
        }
        return;
    } else if (feq(callsign, "QRZ ", 4)) {
        *ncall = NBASE + 2;
        return;
    } else if (feq(callsign, "DE ", 3)) {
        *ncall = 267796945;
        return;
    }
    fset(tmp, 6, "", 0);
    if (isdig(callsign[2])) {
        memcpy(tmp, callsign, 6);
    } else if (isdig(callsign[1])) {
        if (callsign[5] != ' ') { *text = 1; return; }
        tmp[0] = ' ';
        memcpy(tmp + 1, callsign, 5);
    } else {
        *text = 1;
        return;
    }
    for (int i = 0; i < 6; i++) if (tmp[i] >= 'a' && tmp[i] <= 'z') tmp[i] = (char)(tmp[i] - 'a' + 'A');
    int n1 = (isup(tmp[0]) || tmp[0] == ' ' || isdig(tmp[0])) ? 1 : 0;
    int n2 = (isup(tmp[1]) || isdig(tmp[1])) ? 1 : 0;
    int n3 = isdig(tmp[2]) ? 1 : 0;
    int n4 = (isup(tmp[3]) || tmp[3] == ' ') ? 1 : 0;
    int n5 = (isup(tmp[4]) || tmp[4] == ' ') ? 1 : 0;
    int n6 = (isup(tmp[5]) || tmp[5] == ' ') ? 1 : 0;
    if (n1 + n2 + n3 + n4 + n5 + n6 != 6) { *text = 1; return; }
    int n = nchar(tmp[0]);
    n = 36 * n + nchar(tmp[1]);
    n = 10 * n + nchar(tmp[2]);
    n = 27 * n + nchar(tmp[3]) - 10;
    n = 27 * n + nchar(tmp[4]) - 10;
    n = 27 * n + nchar(tmp[5]) - 10;
    *ncall = n;
}

static const char C37[] = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ ";

/* word: 12 characters; psfx: 4. */
static void unpackcall(int ncall, char word[12], int *iv2, char psfx[4])
{
    fset(word, 12, "......", 6);
    fset(psfx, 4, "", 0);
    int n = ncall, i;
    *iv2 = 0;
    if (n >= 262177560) goto l20;
    fset(word, 12, "......", 6);
    i = n % 27 + 11; word[5] = C37[i - 1]; n /= 27;
    i = n % 27 + 11; word[4] = C37[i - 1]; n /= 27;
    i = n % 27 + 11; word[3] = C37[i - 1]; n /= 27;
    i = n % 10 + 1; word[2] = C37[i - 1]; n /= 10;
    i = n % 36 + 1; word[1] = C37[i - 1]; n /= 36;
    i = n + 1; word[0] = C37[i - 1];
    for (i = 1; i <= 4; i++) if (word[i - 1] != ' ') goto l10;
    goto l999;
l10:
    { char t[12]; fset(t, 12, word + i - 1, 12 - (i - 1)); memcpy(word, t, 12); }
    goto l999;
l20:
    if (n >= 267796946) goto l999;
    {
        int base = 0, np = 0;
        if (n >= 262178563 && n <= 264002071) { *iv2 = 1; base = 262178563; np = 4; }
        else if (n >= 264002072 && n <= 265825580) { *iv2 = 2; base = 264002072; np = 4; }
        else if (n >= 265825581 && n <= 267649089) { *iv2 = 3; base = 265825581; np = 4; }
        else if (n >= 267649090 && n <= 267698374) { *iv2 = 4; base = 267649090; np = 3; }
        else if (n >= 267698375 && n <= 267747659) { *iv2 = 5; base = 267698375; np = 3; }
        else if (n >= 267747660 && n <= 267796944) { *iv2 = 6; base = 267747660; np = 3; }
        else if (n == 267796945) { *iv2 = 7; fset(psfx, 4, "", 0); }
        if (np) {
            n -= base;
            for (int p = np; p >= 2; p--) { i = n % 37 + 1; psfx[p - 1] = C37[i - 1]; n /= 37; }
            i = n + 1; psfx[0] = C37[i - 1];
        }
    }
l999:
    if (feq(word, "3D0", 3)) { char t[12]; fset(t, 4, "3DA0", 4); fset(t + 4, 8, word + 3, 9); memcpy(word, t, 12); }
    if (word[0] == 'Q' && isup(word[1])) { char t[12]; t[0] = '3'; t[1] = 'X'; fset(t + 2, 10, word + 1, 11); memcpy(word, t, 12); }
}

/* grid: 4 characters, changed in place for the extended-range reports, as in Fortran. */
static void packgrid(char grid[4], int *ng, int *text)
{
    int n;
    char c1;
    *text = 0;
    if (feq(grid, "", 4)) goto l90;
    if (grid[0] == '-') {
        if (!fread_int(grid + 1, 2, &n)) goto l800;
        if (n >= 1 && n <= 30) { *ng = NGBASE + 1 + n; goto l900; }
        goto l10;
    } else if (grid[0] == 'R' && grid[1] == '-') {
        if (!fread_int(grid + 2, 2, &n)) goto l800;
        if (n >= 1 && n <= 30) { *ng = NGBASE + 31 + n; goto l900; }
        goto l10;
    } else if (feq(grid, "RO", 4)) {
        *ng = NGBASE + 62; goto l900;
    } else if (feq(grid, "RRR", 4)) {
        *ng = NGBASE + 63; goto l900;
    } else if (feq(grid, "73", 4)) {
        *ng = NGBASE + 64; goto l900;
    }
l10:
    n = 99;
    c1 = grid[0];
    if (!fread_int(grid, 4, &n)) {
        int m;
        if (fread_int(grid + 1, 3, &m)) n = m;
    }
    if (n >= -50 && n <= 49) {
        int v = n + 50;
        grid[0] = c1 == 'R' ? 'L' : 'K';
        grid[1] = 'A';
        grid[2] = (char)('0' + v / 10);
        grid[3] = (char)('0' + v % 10);
        goto l40;
    }
    if (grid[0] < 'A' || grid[0] > 'R') *text = 1;
    if (grid[1] < 'A' || grid[1] > 'R') *text = 1;
    if (grid[2] < '0' || grid[2] > '9') *text = 1;
    if (grid[3] < '0' || grid[3] > '9') *text = 1;
    if (*text) goto l900;
l40:
    {
        char g6[6];
        float dlong, dlat;
        memcpy(g6, grid, 4);
        g6[4] = 'm'; g6[5] = 'm';
        grid2deg(g6, &dlong, &dlat);
        int lng = (int)dlong, lat = (int)(dlat + 90.0f);
        *ng = ((lng + 180) / 2) * 180 + lat;
    }
    goto l900;
l90:
    *ng = NGBASE + 1;
    goto l900;
l800:
    *text = 1;
l900:
    return;
}

static void unpackgrid(int ng, char grid[4])
{
    fset(grid, 4, "", 0);
    if (ng >= 32400) goto l10;
    {
        float dlat = (float)(ng % 180 - 90);
        float dlong = (float)((ng / 180) * 2 - 180 + 2);
        char g6[6];
        deg2grid(dlong, dlat, g6);
        memcpy(grid, g6, 4);
        if (grid[0] == 'K' && grid[1] == 'A') {
            int n = (grid[2] - '0') * 10 + (grid[3] - '0') - 50;
            fset(grid, 4, "", 0);
            i3_2(grid, n);
            if (grid[0] == ' ') grid[0] = '+';
        } else if (grid[0] == 'L' && grid[1] == 'A') {
            int n = (grid[2] - '0') * 10 + (grid[3] - '0') - 50;
            grid[0] = 'R';
            i3_2(grid + 1, n);
            if (grid[1] == ' ') grid[1] = '+';
        }
    }
    return;
l10:
    {
        int n = ng - NGBASE - 1;
        if (n >= 1 && n <= 30) i3_2(grid, -n);
        else if (n >= 31 && n <= 60) { grid[0] = 'R'; i3_2(grid + 1, -(n - 30)); }
        else if (n == 61) fset(grid, 4, "RO", 2);
        else if (n == 62) fset(grid, 4, "RRR", 3);
        else if (n == 63) fset(grid, 4, "73", 2);
    }
}

/* ---------------------------------------------------------------- free text */
static const char C42[] = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ +-./?";

static int code42(char c)
{
    for (int j = 1; j <= 42; j++) if (C42[j - 1] == c) return j - 1;
    return 36;
}

static void packtext(const char msg[22], int *nc1, int *nc2, int *nc3)
{
    *nc1 = 0; *nc2 = 0; *nc3 = 0;
    for (int i = 1; i <= 5; i++) *nc1 = 42 * *nc1 + code42(msg[i - 1]);
    for (int i = 6; i <= 10; i++) *nc2 = 42 * *nc2 + code42(msg[i - 1]);
    for (int i = 11; i <= 13; i++) *nc3 = 42 * *nc3 + code42(msg[i - 1]);
    *nc1 += *nc1;
    if (*nc3 & 32768) *nc1 += 1;
    *nc2 += *nc2;
    if (*nc3 & 65536) *nc2 += 1;
    *nc3 &= 32767;
}

static void unpacktext(int nc1a, int nc2a, int nc3a, char msg[22])
{
    int nc1 = nc1a, nc2 = nc2a, nc3 = nc3a & 32767;
    if (nc1 & 1) nc3 += 32768;
    nc1 /= 2;
    if (nc2 & 1) nc3 += 65536;
    nc2 /= 2;
    for (int i = 5; i >= 1; i--) { msg[i - 1] = C42[nc1 % 42]; nc1 /= 42; }
    for (int i = 10; i >= 6; i--) { msg[i - 1] = C42[nc2 % 42]; nc2 /= 42; }
    for (int i = 13; i >= 11; i--) { msg[i - 1] = C42[nc3 % 42]; nc3 /= 42; }
    fset(msg + 13, 9, "", 0);
}

/* ---------------------------------------------------------------- prefixes and suffixes */
/* callsign: 12 characters, changed in place to the base call. */
static void getpfx1(char callsign[12], int *k, int *nv2)
{
    char callsign0[12], c[8];
    memcpy(callsign0, callsign, 12);
    *nv2 = 1;
    int iz = findc(callsign, 12, ' ') - 1;
    if (iz < 0) iz = 12;
    int islash = findc(callsign, iz, '/');
    *k = 0;
    fset(c, 8, "", 0);
    if (islash > 0 && islash <= iz - 4) {
        fset(c, 8, callsign, islash - 1);
        char t[12];
        fset(t, 12, callsign + islash, iz - islash);
        memcpy(callsign, t, 12);
        for (int i = 1; i <= NZ; i++) {
            char p4[4];
            fset(p4, 4, pfx[i - 1], 5);
            if (memcmp(p4, c, 4) == 0 && feq(c + 4, "", 4)) { *k = i; *nv2 = 2; goto l10; }
        }
        if (memcmp(addpfx, c, 8) == 0) { *k = 449; *nv2 = 2; goto l10; }
    } else if (islash == iz - 1) {
        fset(c, 8, callsign + islash, iz - islash);
        char t[12];
        fset(t, 12, callsign, islash - 1);
        memcpy(callsign, t, 12);
        for (int i = 1; i <= NZ2; i++) {
            if (sfx[i - 1] == c[0]) { *k = 400 + i; *nv2 = 3; goto l10; }
        }
    }
l10:
    if (islash != 0 && *k == 0) {
        char lof[12], rof[12];
        fset(lof, 12, callsign0, islash - 1);
        fset(rof, 12, callsign0 + islash, 12 - islash);
        int llof = len_trim(lof, 12), lrof = len_trim(rof, 12);
        int ispfx = llof > 0 && llof <= 4;
        int issfx = lrof > 0 && lrof <= 3;
        int invalid = !(ispfx || issfx);
        if (ispfx && issfx) {
            if (llof < 3) issfx = 0;
            if (lrof < 3) ispfx = 0;
            if (ispfx && issfx) {
                if (isdig(callsign0[islash - 2])) issfx = 0; else ispfx = 0;
            }
        }
        if (invalid) {
            *k = -1;
        } else {
            int i = findc(callsign0, 12, '/');
            if (ispfx) {
                char t[4];
                memcpy(t, lof, 4);
                *k = nchar(t[0]);
                *k = 37 * *k + nchar(t[1]);
                *k = 37 * *k + nchar(t[2]);
                *k = 37 * *k + nchar(t[3]);
                *nv2 = 4;
                fset(callsign, 12, callsign0 + i, 12 - i);
            }
            if (issfx) {
                char t[3];
                memcpy(t, rof, 3);
                *k = nchar(t[0]);
                *k = 37 * *k + nchar(t[1]);
                *k = 37 * *k + nchar(t[2]);
                *nv2 = 5;
                fset(callsign, 12, callsign0, i - 1);
            }
        }
    }
}

static void getpfx2(int k0, char callsign[12])
{
    int k = k0;
    char t[12];
    if (k > 450) k -= 450;
    if (k >= 1 && k <= NZ) {
        int n = (int)strlen(pfx[k - 1]);
        char buf[32];
        memcpy(buf, pfx[k - 1], n);
        buf[n] = '/';
        memcpy(buf + n + 1, callsign, 12);
        fset(t, 12, buf, n + 13);
        memcpy(callsign, t, 12);
    } else if (k >= 401 && k <= 400 + NZ2) {
        int iz = findc(callsign, 12, ' ') - 1;
        if (iz < 0) iz = 12;   /* Fortran's index() is 0 here: callsign(1:-1) is empty */
        char buf[16];
        int n = findc(callsign, 12, ' ') ? iz : 0;
        memcpy(buf, callsign, n);
        buf[n] = '/';
        buf[n + 1] = sfx[k - 401];
        fset(t, 12, buf, n + 2);
        memcpy(callsign, t, 12);
    } else if (k == 449) {
        int iz = findc(addpfx, 8, ' ') - 1;
        if (iz < 1) iz = 8;
        char buf[32];
        memcpy(buf, addpfx, iz);
        buf[iz] = '/';
        memcpy(buf + iz + 1, callsign, 12);
        fset(t, 12, buf, iz + 13);
        memcpy(callsign, t, 12);
    }
}

/* ---------------------------------------------------------------- fmtmsg, chkmsg */
static void fmtmsg22(char msg[22])
{
    int iz = 22;
    for (int i = 1; i <= 22; i++) {
        if (msg[i - 1] >= 'a' && msg[i - 1] <= 'z') msg[i - 1] = (char)(msg[i - 1] + 'A' - 'a');
        if (msg[i - 1] != ' ') iz = i;
    }
    for (int iter = 1; iter <= 37; iter++) {
        int ib2 = 0;
        for (int i = 1; i < iz; i++) if (msg[i - 1] == ' ' && msg[i] == ' ') { ib2 = i; break; }
        if (ib2 < 1) break;
        char t[22];
        memcpy(t, msg, ib2);
        fset(t + ib2, 22 - ib2, msg + ib2 + 1, 22 - ib2 - 1);
        memcpy(msg, t, 22);
        iz--;
    }
}

void jt_fmtmsg(char msg[23])
{
    char m[22];
    fset(m, 22, msg, 22);
    fmtmsg22(m);
    memcpy(msg, m, 22);
    msg[22] = 0;
}

void jt_chkmsg(char msg[23], char cok[4], int *nspecial, float *flip)
{
    char m[22];
    int i;
    fset(m, 22, msg, 22);
    *nspecial = 0;
    *flip = 1.0f;
    strcpy(cok, "   ");
    for (i = 22; i >= 1; i--) if (m[i - 1] != ' ') goto l10;
    i = 22;
l10:
    if (i >= 11) {
        if (feq(m + i - 4, " OOO", 4) || feq(m + 19, " OO", 3)) {
            strcpy(cok, "OOO");
            *flip = -1.0f;
            char t[22];
            if (feq(m + 19, " OO", 3)) fset(t, 22, m, 19);
            else fset(t, 22, m, i - 4);
            memcpy(m, t, 22);
        }
    }
    if (feq(m, "RO", 22)) *nspecial = 2;
    if (feq(m, "RRR", 22)) *nspecial = 3;
    if (feq(m, "73", 22)) *nspecial = 4;
    memcpy(msg, m, 22);
    msg[22] = 0;
}

/* ---------------------------------------------------------------- packmsg, unpackmsg */
void jt_packmsg(const char *msg0, int dat[12], int *itype)
{
    char msg[22], c1[12], c2[12], c3[4];
    int i, ia, ib, ic, k1 = 0, k2 = 0, nv2a = 0, nv2b = 0, nc1 = 0, nc2 = 0, ng = 0;
    int text1 = 0, text2 = 0, text3 = 0;
    *itype = 1;
    fset(msg, 22, msg0, 22);
    fset(c1, 12, "", 0); fset(c2, 12, "", 0); fset(c3, 4, "", 0);
    fmtmsg22(msg);
    if (feq(msg, "CQ ", 3) && isdig(msg[3]) && msg[4] == ' ') {
        char t[22];
        memcpy(t, "CQ 00", 5);
        fset(t + 5, 17, msg + 3, 19);
        memcpy(msg, t, 22);
    }
    if (feq(msg, "CQ DX ", 6)) msg[2] = '9';
    if (feq(msg, "CQ ", 3) && isup(msg[3]) && isup(msg[4]) && msg[5] == ' ') {
        char t[22];
        t[0] = 'E'; t[1] = '9';
        fset(t + 2, 20, msg + 3, 19);
        memcpy(msg, t, 22);
    }
    if (feq(msg, "CQ ", 3)) {
        i = 3;
        if (isdig(msg[3]) && isdig(msg[4]) && isdig(msg[5])) i = 7;
        goto l1;
    }
    for (i = 1; i <= 22; i++) if (msg[i - 1] == ' ') goto l1;
    goto l10;
l1:
    ia = i;
    fset(c1, 12, msg, ia - 1);
    for (i = ia + 1; i <= 22; i++) if (msg[i - 1] == ' ') goto l2;
    goto l10;
l2:
    ib = i;
    fset(c2, 12, msg + ia, ib - 1 - ia);
    for (i = ib + 1; i <= 22; i++) if (msg[i - 1] == ' ') goto l3;
    goto l10;
l3:
    ic = i;
    fset(c3, 4, "", 0);
    if (ic >= ib + 1) fset(c3, 4, msg + ib, ic - ib);
    if (feq(c3, "OOO ", 4)) fset(c3, 4, "", 0);
    getpfx1(c1, &k1, &nv2a);
    if (nv2a >= 4) goto l10;
    packcall(c1, &nc1, &text1);
    if (text1) goto l10;
    getpfx1(c2, &k2, &nv2b);
    packcall(c2, &nc2, &text2);
    if (text2) goto l10;
    if (nv2a == 2 || nv2a == 3 || nv2b == 2 || nv2b == 3) {
        if (k1 < 0 || k2 < 0 || k1 * k2 != 0) goto l10;
        if (k2 > 0) k2 += 450;
        int k = k1 > k2 ? k1 : k2;
        if (k > 0) {
            char g6[6];
            k2grid(k, g6);
            memcpy(c3, g6, 4);
        }
    }
    packgrid(c3, &ng, &text3);
    if (nv2a < 4 && nv2b < 4 && !text1 && !text2 && !text3) goto l20;
    nc1 = 0;
    if (nv2b == 4) {
        if (feq(c1, "CQ ", 3) && !text3) nc1 = 262178563 + k2;
        if (feq(c1, "QRZ ", 4) && !text3) nc1 = 264002072 + k2;
        if (feq(c1, "DE ", 3) && !text3) nc1 = 265825581 + k2;
    } else if (nv2b == 5) {
        if (feq(c1, "CQ ", 3) && !text3) nc1 = 267649090 + k2;
        if (feq(c1, "QRZ ", 4) && !text3) nc1 = 267698375 + k2;
        if (feq(c1, "DE ", 3) && !text3) nc1 = 267747660 + k2;
    }
    if (nc1 != 0) goto l20;
l10:
    *itype = 6;
    packtext(msg, &nc1, &nc2, &ng);
    ng += 32768;
l20:
    if (*itype != 6) *itype = nv2a > nv2b ? nv2a : nv2b;
    dat[0] = (nc1 >> 22) & 63;
    dat[1] = (nc1 >> 16) & 63;
    dat[2] = (nc1 >> 10) & 63;
    dat[3] = (nc1 >> 4) & 63;
    dat[4] = 4 * (nc1 & 15) + ((nc2 >> 26) & 3);
    dat[5] = (nc2 >> 20) & 63;
    dat[6] = (nc2 >> 14) & 63;
    dat[7] = (nc2 >> 8) & 63;
    dat[8] = (nc2 >> 2) & 63;
    dat[9] = 16 * (nc2 & 3) + ((ng >> 12) & 15);
    dat[10] = (ng >> 6) & 63;
    dat[11] = ng & 63;
}

void jt_unpackmsg(const int dat[12], char out[23])
{
    char c1[12], c2[12], grid[4], msg[22], psfx[4], junk2[4], g6[6];
    int iv2, junk1, k, j, i, cqnnn = 0;
    int nc1 = (dat[0] << 22) + (dat[1] << 16) + (dat[2] << 10) + (dat[3] << 4) + ((dat[4] >> 2) & 15);
    int nc2 = ((dat[4] & 3) << 26) + (dat[5] << 20) + (dat[6] << 14) + (dat[7] << 8) + (dat[8] << 2) + ((dat[9] >> 4) & 3);
    int ng = ((dat[9] & 15) << 12) + (dat[10] << 6) + dat[11];
    fset(msg, 22, "", 0);
    if (ng >= 32768) {
        unpacktext(nc1, nc2, ng, msg);
        goto l100;
    }
    unpackcall(nc1, c1, &iv2, psfx);
    if (iv2 == 0) {
        if (nc1 == NBASE + 1) fset(c1, 12, "CQ", 2);
        if (nc1 == NBASE + 2) fset(c1, 12, "QRZ", 3);
        int nfreq = nc1 - NBASE - 3;
        if (nfreq >= 0 && nfreq <= 999) {
            fset(c1, 12, "CQ ", 3);
            c1[3] = (char)('0' + nfreq / 100);
            c1[4] = (char)('0' + (nfreq / 10) % 10);
            c1[5] = (char)('0' + nfreq % 10);
            cqnnn = 1;
        }
    }
    unpackcall(nc2, c2, &junk1, junk2);
    unpackgrid(ng, grid);
    if (iv2 > 0) {
        char buf[64];
        int n1 = len_trim(psfx, 4), n2 = len_trim(c2, 12), n = 0;
        const char *head = (iv2 == 1 || iv2 == 4) ? "CQ " : (iv2 == 2 || iv2 == 5) ? "QRZ " : "DE ";
        n = (int)strlen(head);
        memcpy(buf, head, n);
        if (iv2 >= 1 && iv2 <= 3) {
            memcpy(buf + n, psfx, n1); n += n1; buf[n++] = '/';
            memcpy(buf + n, c2, n2); n += n2; buf[n++] = ' ';
            memcpy(buf + n, grid, 4); n += 4;
        } else if (iv2 >= 4 && iv2 <= 6) {
            memcpy(buf + n, c2, n2); n += n2; buf[n++] = '/';
            memcpy(buf + n, psfx, n1); n += n1; buf[n++] = ' ';
            memcpy(buf + n, grid, 4); n += 4;
        } else if (iv2 == 7) {
            memcpy(g6, grid, 4); g6[4] = 'm'; g6[5] = 'a';
            k = grid2k(g6);
            if (k >= 451 && k <= 900) {
                getpfx2(k, c2);
                n2 = len_trim(c2, 12);
                memcpy(buf + n, c2, n2); n += n2;
            } else {
                memcpy(buf + n, c2, n2); n += n2; buf[n++] = ' ';
                memcpy(buf + n, grid, 4); n += 4;
            }
        }
        fset(msg, 22, buf, n);
        goto l100;
    }
    memcpy(g6, grid, 4); g6[4] = 'm'; g6[5] = 'a';
    k = grid2k(g6);
    if (k >= 1 && k <= 450) getpfx2(k, c1);
    if (k >= 451 && k <= 900) getpfx2(k, c2);
    fset(msg, 22, "", 0);
    j = 0;
    if (cqnnn) {
        fset(msg, 22, c1, 12);
        j = 7;
        goto l10;
    }
    for (i = 1; i <= 12; i++) {
        j++;
        msg[j - 1] = c1[i - 1];
        if (c1[i - 1] == ' ') goto l10;
    }
    j++;
    msg[j - 1] = ' ';
l10:
    for (i = 1; i <= 12; i++) {
        if (j <= 21) j++;
        msg[j - 1] = c2[i - 1];
        if (c2[i - 1] == ' ') goto l20;
    }
    if (j <= 21) j++;
    msg[j - 1] = ' ';
l20:
    if (k == 0) {
        for (i = 1; i <= 4; i++) {
            if (j <= 21) j++;
            msg[j - 1] = grid[i - 1];
        }
        if (j <= 21) j++;
        msg[j - 1] = ' ';
    }
l100:
    if (feq(msg, "CQ9DX ", 6)) msg[2] = ' ';
    if (msg[0] == 'E' && msg[1] == '9' && isup(msg[2]) && isup(msg[3]) && msg[4] == ' ') {
        char t[22];
        memcpy(t, "CQ ", 3);
        fset(t + 3, 19, msg + 2, 20);
        memcpy(msg, t, 22);
    }
    if (feq(msg, "CQ 00", 5) && isdig(msg[5])) {
        char t[22];
        memcpy(t, "CQ ", 3);
        fset(t + 3, 19, msg + 5, 17);
        memcpy(msg, t, 22);
    }
    int n = len_trim(msg, 22);
    memcpy(out, msg, n);
    out[n] = 0;
}
