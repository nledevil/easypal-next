# fldigi (vendored)

- Source: https://git.code.sf.net/p/fldigi/fldigi
- Version: 4.2.13, commit e7c3ab3
- Licence: GPL-3.0-or-later (`COPYING`), the same as EasyPal Next.

Files are copied unchanged, at their original paths. Each mode that uses fldigi lists the files it
needs below; replacements for fldigi's GUI and globals are in `modem/modes/<id>/`.

## CW (`modem/modes/cw/`)

- `src/cw/cw.cxx`: the CW modem: receive filter, speed tracking, decoder, keyer
- `src/cw/morse.cxx`, `src/include/morse.h`: the Morse table
- `src/include/cw.h`
- `src/filters/filters.cxx`, `src/include/filters.h`: FIR filter and moving average
- `src/include/fftfilt.h`, `src/include/gfft.h`, `src/include/complex.h`, `src/include/mbuffer.h`, `src/include/misc.h`: headers `cw.h` and `cw.cxx` include
- `COPYING`

Unchanged; replacements for fldigi's GUI and globals are in `modem/modes/cw/` (`shim/`: the modem
base class, settings, waterfall, text panes and the hardware keying back ends, all stubs).
