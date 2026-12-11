Vendored from https://github.com/ON4QZ/QSSTV at commit 31c323ccb848bade1dbab0a96890073f7b9455ea (2026-11-01).
Licence: GPL-3.0 (see LICENSE / COPYING).
Local changes to these files are tracked in this repo's git history.

Removed: drmrx/nrutil.{cpp,h}, drmrx/ludcmp.cpp and drmrx/lubksb.cpp are Numerical Recipes code, which cannot be redistributed. drmrx/matinv.{cpp,h} replaces them (written for easypal-next).

Kept on purpose: drmrx/newfft.cpp (MiXViews FFT, (c) 1993-94 Regents of the University of California, licensed for
research and/or educational use without fee, not GPL). Used only by drmrx/psdmean.cpp and psdcmean.cpp. Decided
2026-12-11 by the owner; see PLAN.md "MiXViews FFT kept on purpose" and THIRD-PARTY-NOTICES.txt [T4].

Built for the SSTV mode (modem/modes/sstv/build.sh), unchanged and without Qt: src/sstv/sstvparam.cpp, sstvrx.cpp,
sstvtx.cpp, syncprocessor.cpp, visfskid.cpp, src/sstv/modes/modebase.cpp, modegbr.cpp, modegbr2.cpp, modergb.cpp,
moderobot1.cpp, moderobot2.cpp, modepd.cpp, modebw.cpp, modeavt.cpp, and src/dsp/filter.cpp, filters.cpp,
filterparam.cpp, downsamplefilter.cpp (with the headers they include). The Qt classes and QSSTV's GUI, settings and
sound-card headers they need are stand-ins in modem/modes/sstv/qt and modem/modes/sstv/qsstv; src/dsp/synthes.cpp is
replaced there by a synthesizer writing floats. No file here is patched for it.

Hardening around the receiver without patching it (2026-12-10, #26): sourcedecoder.cpp and utils/reedsolomoncoder.cpp
are compiled with HAMDRM_SAFE_RX_JOIN, so their `rxDRMImagesPath + "/" + name` joins go through
modem/shim/rxpath.h and the received name is reduced to a safe base name (hamdrm::safeFileName). The stand-in
modem/shim/ftpfunctions.h hides QObject::disconnect(): sourceDecoder::slotDownloadDone calls ff->disconnect()
meaning the FTP link, which dropped the downloadDone connection after the first hybrid file.
