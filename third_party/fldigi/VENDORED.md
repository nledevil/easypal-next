# fldigi (vendored)

- Source: https://git.code.sf.net/p/fldigi/fldigi
- Version: 4.2.13, commit e7c3ab3
- Licence: GPL-3.0-or-later (`COPYING`), the same as EasyPal Next.

The files below are copied unchanged, at their original paths. Several modes use them (PSK, RTTY,
CW), each adding the files it needs; identical copies merge cleanly, so never edit one here.
Replacements for fldigi's GUI and globals are in modem/modes/<id>/.

## PSK (modem/modes/psk/)

- `src/psk/psk.cxx`, `src/psk/pskvaricode.cxx`, `src/psk/pskcoeff.cxx`, `src/psk/pskeval.cxx`
- `src/include/psk.h`, `src/include/pskvaricode.h`, `src/include/pskcoeff.h`, `src/include/pskeval.h`
- `src/filters/filters.cxx`, `src/filters/viterbi.cxx`, `src/include/filters.h`, `src/include/viterbi.h`, `src/include/complex.h`
- `src/mfsk/interleave.cxx`, `src/mfsk/mfskvaricode.cxx`, `src/include/interleave.h`, `src/include/mfskvaricode.h` (psk.cxx's PSK-R and 8PSK modes use them; they are compiled but PSK31/63/125 don't)
- `src/misc/misc.cxx`, `src/include/misc.h`
- `src/include/globals.h` (the mode numbers)
- `COPYING`
