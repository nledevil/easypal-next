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
} jt_decode;

typedef struct {
    int nfa, nfb;        /* the band searched, Hz */
    int nfqso, ntol;     /* the RX frequency and its tolerance, Hz */
    int ndepth;          /* 1 fast, 2 normal, 3 deep */
    int naggressive;     /* 0 */
    int shorthand;       /* JT65 only: WSJT-X's "Sh" (OOO and RO/RRR/73) */
    int mode65;          /* JT65 only: 1 JT65A, 2 JT65B, 4 JT65C (tone spacing 1, 2 or 4 x 2.69 Hz) */
} jt65_options;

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
