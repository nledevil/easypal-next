/*
 * WSPR for EasyPal Next: WSJT-X's wsprd decoder and wsprsim encoder (third_party/wsjtx/lib/wsprd,
 * unchanged, GPL-3) behind two C entry points for WebAssembly. The JavaScript API on top of them
 * is in api.js (wspr.mjs: decode() and encode()).
 *
 * Decoding runs wsprd's own main(), compiled as wsprd_main (build.sh: -Dmain=wsprd_main), on a
 * .wav file written to Emscripten's in-memory file system. That keeps every pass, option and
 * sanity check of wsprd exactly as WSJT-X runs it (its main() is 850 lines of decoding, not just
 * argument handling), at the cost of a 2.7 MB file copy per slot, which takes milliseconds. Its
 * results are read back from the wspr_spots.txt it writes. Its hash table (hashtable.txt, used for
 * type 2 and 3 messages) stays in the same folder, so it carries over from slot to slot as in
 * WSJT-X, for as long as the module is loaded.
 *
 * wsprd's -o (ordered-statistics decoding) calls osdwspr_, Fortran in WSJT-X: osdwspr.c here is
 * a C port of it.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <math.h>
#include <emscripten/emscripten.h>
#include "wsprsim_utils.h"
#include "wsprd_utils.h"
#include "fano.h"
#include "nhash.h"

int wsprd_main(int argc, char *argv[]);
extern int optind;

/* Runs wsprd on the 12 kHz, 16-bit file already written at path (its name must end in
 * yymmdd_hhmm.wav: wsprd reads the date and time from it) with the options in args, one
 * per line, in the folder dir. Returns wsprd's exit code; the decodes are in dir/wspr_spots.txt. */
EMSCRIPTEN_KEEPALIVE int wspr_run(const char *dir, const char *path, const char *args)
{
    char *argv[32];
    int argc = 0;
    char *copy = strdup(args);
    argv[argc++] = "wsprd";
    argv[argc++] = "-a";
    argv[argc++] = (char *)dir;
    for (char *t = strtok(copy, "\n"); t && argc < 30; t = strtok(NULL, "\n")) argv[argc++] = t;
    argv[argc++] = (char *)path;
    argv[argc] = NULL;
    optind = 0;   /* getopt starts afresh on each run (0: musl's full reset) */
    int rc = wsprd_main(argc, argv);
    fflush(stdout);
    free(copy);
    return rc;
}

/* Whether two messages are the same words ("K1ABC FN42  7" and "K1ABC FN42 7" are). */
static int same_words(const char *a, const char *b)
{
    for (;;) {
        while (*a == ' ') a++;
        while (*b == ' ') b++;
        if (!*a || !*b) return !*a && !*b;
        while (*a && *a != ' ' && *a == *b) { a++; b++; }
        if ((*a && *a != ' ') || (*b && *b != ' ')) return 0;
    }
}

/* What a receiver gets from the symbols: they are taken back through wsprd's own deinterleaver,
 * Fano decoder (with wsprd's metric table and settings) and unpacker, into call_loc_pow (23
 * bytes). The call the message carries is put in the hash table first, so a type 3 message
 * unpacks to "<call>" if its hash is that call's. Returns 1 if it unpacks. */
static int wspr_self_decode(const char *message, const unsigned char *symbols, char *call_loc_pow)
{
#include "metric_tables.c"
    int mettab[2][256];
    for (int i = 0; i < 256; i++) {
        mettab[0][i] = round(10 * (metric_tables[2][i] - 0.45));
        mettab[1][i] = round(10 * (metric_tables[2][255 - i] - 0.45));
    }
    unsigned char sym[162], decdata[11];
    for (int i = 0; i < 162; i++) sym[i] = 255 * (symbols[i] >> 1);   /* symbol = 2 x data bit + sync bit */
    deinterleave(sym);
    memset(decdata, 0, sizeof decdata);
    unsigned int metric, cycles, maxnp;
    if (fano(&metric, &cycles, &maxnp, decdata, sym, 81, mettab, 60, 10000)) return 0;
    signed char packed[11];
    for (int i = 0; i < 11; i++) packed[i] = (signed char)decdata[i];
    char *hashtab = calloc(32768 * 13, 1), *loctab = calloc(32768 * 5, 1);
    char call[23], callsign[13];
    memset(call, 0, sizeof call);
    const char *c = message + (message[0] == '<');
    for (int i = 0; c[i] && c[i] != '>' && c[i] != ' ' && i < 12; i++) call[i] = c[i];
    strcpy(hashtab + nhash(call, strlen(call), (uint32_t)146) * 13, call);
    memset(call_loc_pow, 0, 23);
    memset(callsign, 0, sizeof callsign);
    int noprint = unpk_(packed, hashtab, loctab, call_loc_pow, callsign);
    free(hashtab);
    free(loctab);
    return !noprint;
}

/* The 162 channel symbols (0-3) of a message such as "K1ABC FN42 37", "PJ4/K1ABC 37" or
 * "<K1ABC> FN42AB 37", into out. Returns 1, or 0 if wsprsim can't encode it, or if the symbols
 * don't decode to that very message: wsprsim packs whatever it is given, and a call it can't
 * carry (PJ4/K1ABC/P, K1ABC/AB) would go out as some other call, or as nothing that decodes.
 * The decoded text (or "" when nothing decodes) is left in wspr_sent for wspr_encode_check. */
static char wspr_sent[23];
EMSCRIPTEN_KEEPALIVE int wspr_encode(const char *message, unsigned char *out)
{
    static char *hashtab = NULL, *loctab = NULL;
    if (!hashtab) {
        hashtab = calloc(32768 * 13, 1);
        loctab = calloc(32768 * 5, 1);
    }
    char msg[23];
    memset(msg, 0, sizeof msg);
    memset(wspr_sent, 0, sizeof wspr_sent);
    strncpy(msg, message, 22);
    if (!get_wspr_channel_symbols(msg, hashtab, loctab, out)) return 0;
    if (!wspr_self_decode(message, out, wspr_sent)) { wspr_sent[0] = 0; return 0; }
    return same_words(wspr_sent, message);
}

/* What the last wspr_encode's symbols decode to ("" if nothing). */
EMSCRIPTEN_KEEPALIVE const char *wspr_encode_check(void) { return wspr_sent; }
