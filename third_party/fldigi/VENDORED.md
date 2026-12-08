Vendored from fldigi, https://git.code.sf.net/p/fldigi/fldigi, version 4.2.13 (commit e7c3ab3).
Licence: GPL-3.0-or-later (see COPYING).

These files are copied unchanged, at their original paths. Replacements for fldigi's GUI and
globals (the modem base class, progdefaults, progStatus, the waterfall, put_rx_char and the rest)
are in modem/modes/<id>/, for each mode that uses fldigi.

Used by RTTY (modem/modes/rtty/):
- src/rtty/rtty.cxx
- src/include/rtty.h
- src/include/complex.h
- src/include/filters.h
- src/filters/filters.cxx
- src/include/fftfilt.h
- src/filters/fftfilt.cxx
- src/include/gfft.h
- src/include/misc.h
- src/include/globals.h
