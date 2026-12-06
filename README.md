# EasyPal Next

EasyPal Next rebuilds [EasyPal](https://easypal.org/), the HamDRM digital SSTV program for amateur radio. It runs in a web browser and stays compatible on the air with stations still running EasyPal. It sends and receives pictures, files, text messages and forms, with Reed-Solomon protection, BSR/FIX repair, hybrid (FTP) mode, CAT and serial PTT.

**Try it:** https://easypal.org/app/ (Chrome or Edge for radio control over Web Serial; it works offline once loaded and can be installed as an app).

- [`web/`](web/README.md): the browser app: UI, audio, PTT/CAT, gallery, log, forms, and the dev server with the hybrid FTP relay.
- [`modem/`](modem/README.md): QSSTV's HamDRM modem as a library, built natively for tests and to WebAssembly for the page.
- [`third_party/qsstv/`](third_party/qsstv/VENDORED.md): the vendored QSSTV source and its local changes.
- [`PLAN.md`](PLAN.md): the plan, what's done and what's next.

Every push to `main` is tested, built and published to easypal.org/app/ by [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml).

## Licence and credits

GPL-3.0 (see [LICENSE](LICENSE)). EasyPal was written by Erik Sundstrup VK4AES. HamDRM is the work of Francesco Lanza HB9TLK, based on the Dream DRM receiver (Technische Universität Darmstadt) and RXAMADRM (PA0MBO). The modem code comes from QSSTV by Johan Maes ON4QZ. Libraries: FFTW (GPL-2+), Qt (LGPL-3) and OpenJPEG (BSD-2-Clause).
