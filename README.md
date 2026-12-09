# EasyPal Next

EasyPal Next rebuilds [EasyPal](https://easypal.org/), the HamDRM digital SSTV program for amateur radio. It runs in a web browser and stays compatible on the air with stations still running EasyPal. It sends and receives pictures, files, text messages and forms, with Reed-Solomon protection, BSR/FIX repair, hybrid (FTP) mode, CAT and serial PTT. It is becoming a multi-mode program: FT8 and FT4, compatible with WSJT-X, are the second and third modes.

Written by Ryan Schultz, W9UEY.

**Try it:** https://easypal.org/app/ (Chrome or Edge for radio control over Web Serial; it works offline once loaded and can be installed as an app).

- [`web/guide.html`](web/guide.html): the user guide (also in the app's Help menu, with a guided tour of each mode).
- [`web/`](web/README.md): the browser app: UI, audio, PTT/CAT, gallery, log, forms, and the dev server with the hybrid FTP relay.
- [`modem/`](modem/README.md): QSSTV's HamDRM modem as a library, built natively for tests and to WebAssembly for the page.
- [`third_party/qsstv/`](third_party/qsstv/VENDORED.md): the vendored QSSTV source and its local changes.
- [`third_party/ft8ts/`](third_party/ft8ts/VENDORED.md): the vendored FT8 and FT4 encoder and decoder (a TypeScript port of WSJT-X).
- [`PLAN.md`](PLAN.md): the plan, what's done and what's next.

Every push to `main` is tested, built and published to easypal.org/app/ by [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml).

## Licence and credits

GPL-3.0 (see [LICENSE](LICENSE)). EasyPal Next is written by Ryan Schultz, W9UEY, in memory of EasyPal's author, Erik Sundstrup VK4AES. The app's [About page](https://easypal.org/app/about.html) carries the same credits.

- **EasyPal:** Erik Sundstrup VK4AES, whose program, file formats, BSR/FIX, hybrid mode and forms this rebuilds.
- **HamDRM:** Francesco (Cesco) Lanza HB9TLK (GPL-2+, derived from Dream).
- **Modem:** QSSTV by Johan Maes ON4QZ (GPL-3), compiled to WebAssembly.
- **DRM transmitter:** Dream, by Volker Fischer, Andrew Murphy, Andrea Russo and the Dream team, Technische Universität Darmstadt (GPL-2+).
- **DRM receiver:** RXAMADRM, rewritten in C by M. Bos PA0MBO, on routines from Diorama by Torsten Schorr and A. Dittrich, University of Kaiserslautern (GPL-2+).
- **Reed-Solomon codec:** Phil Karn KA9Q, after Robert Morelos-Zaragoza and Hari Thirumoorthy (GPL).
- **FT8 and FT4:** designed by Joe Taylor K1JT and Steve Franke K9AN for WSJT-X, by the WSJT development group (GPL-3); the encoder and decoder are ft8ts by e04, a TypeScript port of WSJT-X (GPL-3).
- **Libraries:** FFTW by Matteo Frigo and Steven G. Johnson (GPL-2+), OpenJPEG (BSD-2-Clause), Qt Core (LGPL-3), and Emscripten's runtime (MIT).
