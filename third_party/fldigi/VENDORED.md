# fldigi (vendored)

- Source: https://git.code.sf.net/p/fldigi/fldigi
- Version: 4.2.13, commit e7c3ab3
- Licence: GPL-3.0-or-later (`COPYING`), the same as EasyPal Next.

The files below are copied unchanged, at their original paths. Several modes use them (PSK, RTTY,
CW, Olivia, MFSK, THOR, MT63, Hell, FSQ), each adding the files it needs; identical copies merge cleanly, so never edit one here.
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
`modem/modes/mfsk/fldigi/mfsk-pic.cxx` stands in for it with the names mfsk.cxx uses, written
afresh without FLTK (2026-12-08): received pictures go into a buffer the page reads row by row, and
`pic_TxSendColor`/`pic_TxSendGrey` take the picture from the page instead of fldigi's window. The
shim's `REQ()` calls at once instead of queuing for the GUI thread.

## THOR (`modem/modes/thor/`)

- `src/thor/thor.cxx`, `src/include/thor.h`: the THOR modem (IFK+ on 18 tones, the K=7 or K=15 convolutional code and interleaver, soft decoding, the preamble detector, the secondary text)
- `src/thor/thorvaricode.cxx`, `src/include/thorvaricode.h`: THOR's varicode (MFSK's, plus 12-bit codes for the secondary characters)
- `src/mfsk/mfskvaricode.cxx`, `src/include/mfskvaricode.h`, `src/mfsk/interleave.cxx`, `src/include/interleave.h`, `src/filters/viterbi.cxx`, `src/include/viterbi.h`: the MFSK varicode, interleaver and Viterbi encoder and decoder it uses
- `src/filters/filters.cxx`, `src/include/filters.h` (Hilbert filter, sliding FFT, moving averages), `src/filters/fftfilt.cxx`, `src/include/fftfilt.h`, `src/include/gfft.h`, `src/include/mbuffer.h`, `src/include/complex.h`, `src/misc/misc.cxx`, `src/include/misc.h`, `src/include/globals.h` (the mode numbers)
- `COPYING`

Not vendored: `src/thor/thor-pic.cxx`, THOR's picture and avatar windows, which `thor.cxx` includes into itself; `modem/modes/thor/fldigi/thor-pic.cxx` stands in for it, written afresh without FLTK (2026-12-08): received pictures (and avatars) go into a buffer the page reads, lined up on the sync tone automatically where fldigi's window has a hand phase correction, and the page gives the picture to send in place of fldigi's file and size choice. Our own avatar is never sent. The shim's `REQ()` calls at once.

## DominoEX (`modem/modes/thor/`, with THOR)

- `src/dominoex/dominoex.cxx`, `src/include/dominoex.h`: the DominoEX modem (IFK+ on 18 tones, the secondary text, and MultiPSK's FEC as an option)
- `src/dominoex/dominovar.cxx`, `src/include/dominovar.h`: DominoEX's varicode
- and from THOR's list: the MFSK varicode, interleaver and Viterbi code (the FEC), the filters, `misc`, `complex.h`, `globals.h`
- `COPYING`

Unchanged; replacements for fldigi's GUI and globals are in `modem/modes/thor/` (`fldigi/`: the modem base class, one-line stand-ins for the other headers, FLTK's image header and the `thor-pic.cxx` stand-in; `fldigi_shim.h`, `fldigi_shim.cpp`).

THOR picture headers (2026-12-08, #5), around fldigi's code, not in it: `thor_core.cpp` (`HEADER_PADS`) puts idle NULs (fldigi's `sendidle()` character) before the picture or avatar header it hands to `thor::thor_send_image()` / `thor::avatarheader` (6 in THOR 32, 8 in THOR 44, 10 in THOR 56, about a second) and 4 after it in THOR 44; and in THOR's picture submodes (11, 16, 22, 32, 44, 56) the core keeps fldigi's squelch off (`progStatus.sqlonoff`) while `fldigi_shim.cpp`'s `put_rx_char()` / `put_sec_char()` apply the panel's squelch level to the text, letting a picture header ("pic%" and its letter) through at any level. DominoEX and THOR's other submodes keep fldigi's squelch as before.

## Hell (`modem/modes/hell/`)

- `src/feld/feld.cxx`, `src/include/feld.h`: the Hell modem (Feld Hell, Slow Hell, Hell X5 and X9, FSK Hell-245 and -105, Hell 80: the receiver that paints columns, the transmitter, the pulse shapes)
- `src/feld/feldfonts.cxx`, `src/include/fontdef.h`: the fonts' list, and the 15 fonts it includes: `src/feld/Feld7x7-14.cxx`, `Feld7x7n-14.cxx`, `FeldDx-14.cxx`, `FeldFat-14.cxx`, `FeldHell-12.cxx`, `FeldLittle-12.cxx`, `FeldLo8-14.cxx`, `FeldLow-14.cxx`, `FeldModern-14.cxx`, `FeldModern8-14.cxx`, `FeldNarr-14.cxx`, `FeldReal-14.cxx`, `FeldStyl-14.cxx`, `FeldVert-14.cxx`, `FeldWide-14.cxx`
- and from the lists above: `src/filters/filters.cxx`, `src/include/filters.h` (the Hilbert filter and moving averages), `src/filters/fftfilt.cxx`, `src/include/fftfilt.h`, `src/include/gfft.h`, `src/include/mbuffer.h`, `src/include/complex.h`, `src/misc/misc.cxx`, `src/include/misc.h`, `src/include/globals.h` (the mode numbers)
- `COPYING`

Unchanged; replacements for fldigi's GUI and globals are in `modem/modes/hell/` (`fldigi/`: the modem base class and one-line stand-ins for the other headers, FLTK's among them; `fldigi_shim.h`, `fldigi_shim.cpp`: the Hell raster's input, `put_rx_data`, collects the columns).

## Weather fax and NAVTEX (`modem/modes/wefax/`)

- `src/wefax/wefax.cxx`, `src/include/wefax.h`: the weather fax modem (APT and phasing detection, the FM demodulator, line-to-line correlation, the save rules)
- `src/navtex/navtex.cxx`, `src/include/navtex.h`: the NAVTEX and SITOR-B modem (CCIR 476 with the FEC repeat, the message headers, its station catalogue code)
- `src/filters/filters.cxx`, `src/include/filters.h`, `src/filters/fftfilt.cxx`, `src/include/fftfilt.h`, `src/include/gfft.h`, `src/include/mbuffer.h`, `src/include/complex.h`, `src/misc/misc.cxx`, `src/include/misc.h`, `src/include/globals.h` (the mode numbers)
- `COPYING`

Unchanged; replacements for fldigi's GUI and globals are in `modem/modes/wefax/` (`fldigi/`: the modem base class, one-line stand-ins for the other headers and `wefax-pic.h`; `fldigi_shim.h`, `fldigi_shim.cpp`; `wefax_pic.cpp`). Not vendored: `src/wefax/wefax-pic.cxx` and `src/wefax/wefax_map.cxx` (FLTK windows), which `wefax_pic.cpp` stands in for. Our own checks beside fldigi's code, not from fldigi: `apt_guard.cpp` (the fax's APT tones) and `navtex_afc.cpp` (NAVTEX tuning, which calls fldigi's own `navtex::set_freq` and switches fldigi's AFC off through `progStatus.afconoff` while it is on); neither changes the vendored files.

## RSID (`modem/modes/rsid/`)

- `src/rsid/rsid.cxx`, `src/rsid/rsid_defs.cxx` (its table of codes, which `rsid.cxx` includes), `src/include/rsid.h`: fldigi's Reed-Solomon mode identifier, the detector and the encoder
- and from the lists above: `src/include/gfft.h`, `src/include/globals.h` (the mode numbers), `src/include/complex.h`, `src/filters/filters.cxx`, `src/include/filters.h`, `src/misc/misc.cxx`, `src/include/misc.h`
- `COPYING`

Unchanged; replacements for fldigi's GUI, globals and libsamplerate are in `modem/modes/rsid/` (`shim/`: `rsid_shim.h`, `samplerate.h` and one-line stand-ins for the other headers; `rsid_shim.cpp`).

## FSQ and IFKP (`modem/modes/fsq/`)

- `src/fsq/fsq.cxx`, `src/include/fsq.h`: the FSQ modem (IFK+ on 33 tones at 2, 3, 4.5 or 6 baud, the squelch and S/N, and FSQCALL: the directed-message parser, its triggers and answers, the heard list's calls)
- `src/fsq/fsq_varicode.cxx`: FSQ's varicode, which `fsq.cxx` includes into itself
- `src/ifkp/ifkp.cxx`, `src/include/ifkp.h`: the IFKP modem (IFK+ on 33 tones at 16 kHz, 0.5, 1 or 2 times its speed)
- `src/ifkp/ifkp_varicode.cxx`: IFKP's varicode, which `ifkp.cxx` includes into itself
- `src/include/crc8.h`: the CRC of FSQCALL's header
- and from THOR's list: `src/filters/filters.cxx`, `src/include/filters.h`, `src/include/gfft.h`, `src/include/complex.h`, `src/misc/misc.cxx`, `src/include/misc.h`, `src/include/globals.h`
- `COPYING`

Unchanged; replacements for fldigi's GUI and globals are in `modem/modes/fsq/` (`fldigi/`: the modem base class, one-line stand-ins for the other headers, FLTK's among them; `fldigi_shim.h`, `fldigi_shim.cpp`: the FSQ monitor and directed text, the heard list (kept as fldigi keeps it, for `$`), the transmit queue and the `#` files go to the page; `fsq::phidiff`, set by fldigi only when the modem is made, is updated by `FsqModem::set_freq`). Not vendored: `src/fsq/fsq-pic.cxx`, `src/fsq/bitmaps.cxx` and `src/ifkp/ifkp-pic.cxx`, which the modems include into themselves (pictures, avatars and the S/N meter's bitmaps; `fldigi/` has stand-ins of the same names: `bitmaps.cxx` empty, and `fsq-pic.cxx` and `ifkp-pic.cxx` written afresh without FLTK (2026-12-08), received pictures and IFKP avatars going into a buffer the page reads row by row, lined up automatically (FSQ from the end of the header's last tone, IFKP on its sync as THOR's stand-in), and the page giving the picture to send in place of fldigi's file and size choice; the shim's `picture` class stands in for fldigi's), and `src/fsq/fsq_monitor.cxx`, `src/ifkp/ifkp_bitmaps.cxx` and `src/ifkp/tux.cxx` (FLTK windows and images).
