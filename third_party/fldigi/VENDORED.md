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

## CW (`modem/modes/cw/`)

- `src/cw/cw.cxx`: the CW modem: receive filter, speed tracking, decoder, keyer
- `src/cw/morse.cxx`, `src/include/morse.h`: the Morse table
- `src/include/cw.h`
- `src/filters/filters.cxx`, `src/include/filters.h`: FIR filter and moving average
- `src/include/fftfilt.h`, `src/include/gfft.h`, `src/include/complex.h`, `src/include/mbuffer.h`, `src/include/misc.h`: headers `cw.h` and `cw.cxx` include
- `COPYING`

Unchanged; replacements for fldigi's GUI and globals are in `modem/modes/cw/` (`shim/`: the modem
base class, settings, waterfall, text panes and the hardware keying back ends, all stubs).

## RTTY (`modem/modes/rtty/`)

- `src/rtty/rtty.cxx`
- `src/include/rtty.h`
- `src/include/complex.h`
- `src/include/filters.h`
- `src/filters/filters.cxx`
- `src/include/fftfilt.h`
- `src/filters/fftfilt.cxx`
- `src/include/gfft.h`
- `src/include/misc.h`
- `src/include/globals.h`
- `COPYING`
