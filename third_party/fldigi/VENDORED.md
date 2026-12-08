# fldigi (vendored)

- Source: https://git.code.sf.net/p/fldigi/fldigi
- Version: 4.2.13, commit e7c3ab3
- Licence: GPL-3.0-or-later (`COPYING`), the same as EasyPal Next.

The files below are copied unchanged, at their original paths. Several modes use them (PSK, RTTY,
CW, Olivia, MFSK), each adding the files it needs; identical copies merge cleanly, so never edit one here.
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

## Olivia and Contestia (`modem/modes/olivia/`)

- `src/olivia/olivia.cxx`, `src/include/olivia.h`: the Olivia modem (start and stop tones, the 8-bit escape, the s/n and f/o readings)
- `src/contestia/contestia.cxx`, `src/include/contestia.h`: Contestia, the same on 6-bit characters
- `src/include/jalocha/pj_mfsk.h`: Pawel Jalocha's MFSK engine both use (FEC encoder and soft decoder, modulator, demodulator, synchronizer), and the headers it includes: `pj_cmpx.h`, `pj_fft.h`, `pj_fht.h`, `pj_fifo.h`, `pj_gray.h`, `pj_lowpass3.h`, `pj_struc.h`
- `src/include/complex.h`, `src/include/misc.h`, `src/include/globals.h` (the mode numbers), `src/include/gfft.h` (the shim's waterfall FFT)
- `COPYING`

Unchanged; replacements for fldigi's GUI and globals are in `modem/modes/olivia/` (`fldigi/`: the
modem base class and one-line stand-ins for the other headers; `fldigi_shim.h`, `fldigi_shim.cpp`).
One fix to `pj_mfsk.h`, an out-of-bounds read in the receiver's S/N, is a patch there
(`pj_mfsk-noise-wrap.patch`) that `build.sh` applies to its staging copy.

## MT63 (modem/modes/mt63/)

- `src/mt63/mt63.cxx`, `src/include/mt63.h`: fldigi's MT63 modem (the start tones, the 8-bit escape, the squelch, the s/n and f/o readings, the flush)
- `src/mt63/mt63base.cxx`, `src/include/mt63base.h`: Pawel Jalocha's MT63 transmitter, receiver, encoder and decoder
- `src/mt63/dsp.cxx`, `src/include/dsp.h`: the DSP they run on (FFT, filters, the level monitor)
- `src/mt63/symbol.dat`, `src/mt63/mt63intl.dat`: the symbol shape and interleave patterns `mt63base.cxx` includes (its `alias_*.dat` filter shapes are commented out there, so they are not vendored)
- `src/include/globals.h` (the mode numbers)
- `COPYING`

Unchanged; replacements for fldigi's GUI and globals are in `modem/modes/mt63/` (`fldigi/`: the
modem base class and one-line stand-ins for the other headers; `fldigi_shim.h`, `fldigi_shim.cpp`).

## MFSK (modem/modes/mfsk/)

- `src/mfsk/mfsk.cxx`, `src/include/mfsk.h`: the MFSK modem (MFSK4 to MFSK128L)
- `src/mfsk/interleave.cxx`, `src/include/interleave.h`: the interleaver
- `src/mfsk/mfskvaricode.cxx`, `src/include/mfskvaricode.h`: IZ8BLY's varicode
- `src/filters/viterbi.cxx`, `src/include/viterbi.h`: the convolutional encoder and Viterbi decoder
- `src/filters/filters.cxx`, `src/include/filters.h`: FIR filters, the sliding DFT and the moving average
- `src/misc/misc.cxx`, `src/include/misc.h`: Gray code, parity, decayavg
- `src/include/complex.h`, `src/include/mbuffer.h`, `src/include/globals.h` (the mode numbers)
- `COPYING`

Unchanged; replacements for fldigi's GUI and globals are in `modem/modes/mfsk/` (`fldigi/`: the
modem base class and one-line stand-ins for the other headers, FLTK's among them; `fldigi_shim.h`,
`fldigi_shim.cpp`). `src/mfsk/mfsk-pic.cxx` (MFSK pictures), which mfsk.cxx includes, is left out:
`modem/modes/mfsk/fldigi/mfsk-pic.cxx` stands in for it with the few names mfsk.cxx uses, inert.
