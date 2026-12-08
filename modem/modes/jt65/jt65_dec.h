/* The JT65 and JT9 decoders and encoders (C ports of WSJT-X's Fortran; see each .c file). */
#ifndef JT65_DEC_H
#define JT65_DEC_H

typedef struct {
    int snr;        /* dB in 2500 Hz */
    float dt;       /* s, from 1 s into the minute */
    float freq;     /* Hz: the sync tone (the lowest) */
    int drift;      /* Hz over the transmission (JT65: WSJT-X's 2*a(2)), JT9: in df3 steps */
    float sync;
    int flip;       /* JT65: -1 the inverted sync (OOO), 0 a shorthand message */
    char msg[28];
    /* JT65 with VHF features (jt65_options.vhf), as WSJT-X's decoder reports them: */
    int ft;         /* 0 none, 1 Reed-Solomon (FT), 2 deep search (hint65); with AP: 1 + 4 x the AP type */
    int qual;       /* deep search: hint65's quality (WSJT-X's digit after the 'd'), 0 otherwise */
    int nsum;       /* periods in the average that decoded (2 and up), 1 for a single period, 0 HF pass */
} jt_decode;

typedef struct {
    int nfa, nfb;        /* the band searched, Hz */
    int nfqso, ntol;     /* the RX frequency and its tolerance, Hz */
    int ndepth;          /* 1 fast, 2 normal, 3 deep */
    int naggressive;     /* 0 */
    int shorthand;       /* JT65 only: WSJT-X's "Sh" (OOO and RO/RRR/73) */
    int mode65;          /* JT65 only: 1 JT65A, 2 JT65B, 4 JT65C (tone spacing 1, 2 or 4 x 2.69 Hz) */
    /* JT65 only, WSJT-X's VHF features (see jt65_dec.c, "VHF features"): */
    int vhf;             /* one more pass, WSJT-X's VHF decoder, at nfqso +- ntol */
    int avg;             /* message averaging (WSJT-X's ndepth bit 16) */
    int deep;            /* deep search (ndepth bit 32, hint65) */
    int ap;              /* a priori decoding (ljt65apon) */
    int nutc;            /* the period's number (minutes): averaging takes the same odd/even ones */
    int qso_progress;    /* WSJT-X's nQSOProgress, 0 calling CQ (Tx6) .. 5 sign-off (Tx5): the AP types */
    int clearave;        /* empty the average first (WSJT-X's "Clear Avg") */
} jt65_options;

/* The calls deep search and AP use: mycall, the DX's call and grid (each may be ""), and a list
 * standing in for WSJT-X's CALL3.TXT, "CALL GRID" lines (grid may be left out). */
void jt65_set_context(const char *mycall, const char *hiscall, const char *hisgrid, const char *calls);
/* The average: how many periods are saved, and how many went into the last averaged attempt. */
void jt65_avg_info(int *nsaved, int *nsum);
void jt65_clear_avg(void);

extern const int jt65_nprc[126];

/* dd: 12 kHz audio from the start of the minute, npts samples (WSJT-X: 52 s), changed in place
 * (decoded signals are subtracted). Returns the number of decodes written to out. */
int jt65_decode(float *dd, int npts, const jt65_options *o, jt_decode *out, int maxout);
int jt9_decode(const float *id2, int npts, const jt65_options *o, jt_decode *out, int maxout);

/* 126 tones (0 sync, 2-65 data; shorthand: 0 and 20, 30 or 40) of a JT65 message (the same for
 * A, B and C: only the spacing differs, mode65 x 11025/4096 Hz), and the
 * message as it will be decoded. Returns WSJT-X's itype (7 shorthand), or -1. */
int jt65_gen(const char *msg, int itone[126], char sent[28]);
/* 85 tones (0 sync, 1-8 data) of a JT9 message. Returns itype, or -1. */
int jt9_gen(const char *msg, int itone[85], char sent[28]);
#endif
