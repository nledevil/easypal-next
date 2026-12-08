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
#include <emscripten/emscripten.h>
#include "wsprsim_utils.h"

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

/* The 162 channel symbols (0-3) of a message such as "K1ABC FN42 37", "PJ4/K1ABC 37" or
 * "<K1ABC> FN42AB 37", into out. Returns 1, or 0 if wsprsim can't encode it. The hash tables
 * are only for the self-check wsprsim does by decoding its own message. */
EMSCRIPTEN_KEEPALIVE int wspr_encode(const char *message, unsigned char *out)
{
    static char *hashtab = NULL, *loctab = NULL;
    if (!hashtab) {
        hashtab = calloc(32768 * 13, 1);
        loctab = calloc(32768 * 5, 1);
    }
    char msg[23];
    memset(msg, 0, sizeof msg);
    strncpy(msg, message, 22);
    return get_wspr_channel_symbols(msg, hashtab, loctab, out);
}
