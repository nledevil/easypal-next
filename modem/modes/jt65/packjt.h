/*
 * JT65 and JT9 message packing for EasyPal Next: a C port of WSJT-X's lib/packjt.f90 (and the
 * small routines it uses: grid2deg.f90, deg2grid.f90, fmtmsg.f90, chkmsg.f90, pfx.f90), which
 * stay vendored unchanged in third_party/wsjtx/lib as the reference. GPL-3.
 *
 * Messages are 22-character Fortran strings, blank padded; here they are C strings that the
 * functions pad and trim themselves.
 */
#ifndef JT_PACKJT_H
#define JT_PACKJT_H

/* Packs a message into twelve 6-bit symbols (packmsg). itype: 1 standard, 2 type 1 prefix,
 * 3 type 1 suffix, 4 type 2 prefix, 5 type 2 suffix, 6 free text. */
void jt_packmsg(const char *msg, int dat[12], int *itype);

/* Unpacks twelve 6-bit symbols into a message (unpackmsg), trailing blanks trimmed: out[23]. */
void jt_unpackmsg(const int dat[12], char out[23]);

/* WSJT-X's fmtmsg: upper case, runs of blanks collapsed to one (in place, 22 characters). */
void jt_fmtmsg(char msg[23]);

/* chkmsg: strips a trailing " OOO" (flip -1) and finds the shorthand messages RO, RRR and 73
 * (nspecial 2, 3, 4). msg is changed in place (22 characters, blank padded). */
void jt_chkmsg(char msg[23], char cok[4], int *nspecial, float *flip);


#endif
