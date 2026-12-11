# Winlink message layer: what is ported, and from where

The files in `web/winlink/` are JavaScript ports, not copies: no upstream file is included unchanged.

- **Source:** wl2k-go, https://github.com/la5nta/wl2k-go, tag v1.0.2, commit
  `1d59b0a731673d1f9dbea093ff9e34a6ffdc43ea` (the version Pat's go.mod pins).
- **Also read** (for how gzip is switched on, nothing ported): Pat, https://github.com/la5nta/pat, commit
  `83966f5d19f38f71440b499b8bf8c5fb9c9a73bb` (`app/app.go` turns `GZIP_EXPERIMENT` on by default; README "Gzip experiment").
- **Licences:** both MIT, Copyright (c) 2014-2017 and (c) 2020 Martin Hebnes Pedersen (LA5NTA); the wl2k-go notice is below.
  wl2k-go's lzhuf package is a Go port of `lzhuf.c` from JNOS 2 (LZSS by Haruhiko Okumura, adaptive Huffman coding by
  Haruyasu Yoshizaki, edited by Kenji Rikitake), which its authors released as "Use, distribute, and modify this
  program freely" (wl2k-go's `lzhuf/COPYRIGHT` records this). MIT and that licence are both compatible with GPL-3.

| Here | Ported from (wl2k-go v1.0.2) |
| --- | --- |
| `lzhuf.js` | `lzhuf/lzhuf.go`, `writer.go`, `reader.go`, `crc.go` (same tables, same order of tree operations) |
| `message.js` | `fbb/message.go`, `header.go`, `message_body.go` (header order, body, attachments, dates, addresses) |
| `mid.js` | `fbb/mid.go` (MD5 written here from RFC 1321, as WebCrypto has none) |
| `proposal.js` | `fbb/proposal.go`, `b2f.go`, `handshake.go`, `wl2k.go` (proposals, answers, checksum, SID, transfer framing) |
| `session.js` | `fbb/wl2k.go`, `b2f.go`, `handshake.go`, `secure.go` (the salt and the ;PR formula), `helpers.go` (the B2F session: handshake, secure login, proposal blocks, transfers, turnover) |
| `gzip.js` | written here: a wrapper over CompressionStream / DecompressionStream for the gzip ("D") proposals, with a bounded inflate; no gzip (and no G in the SID) where they are missing |

Where the port is deliberately stricter than wl2k-go (it throws instead of reading on with a zero or a broken file):
non-numeric sizes in a proposal line or a Body/File header, a File header without a size, and a corrupt attachment.

Test data: `web/test/data/winlink/gettysburg.txt.lzh` and `e.txt.lzh` are copied unchanged from wl2k-go's
`lzhuf/testdata` (the texts are public domain; the test checks the decompressed text by its SHA-256).

`session.js` differs from wl2k-go where noted in its header: the password is passed per call (no callback), an FD
proposal is accepted only if we offered G (wl2k-go accepts it regardless), a read timeout is built in, and our MIDs
already answered in a session are not proposed again in it. `web/test/winlink-session.test.mjs` replays wl2k-go's
`fbb/wl2k_test.go` sessions (with test calls) and checks the ;PR answer against `fbb/secure_test.go`'s vectors.

To update: read the new wl2k-go tag's `lzhuf/` and `fbb/` changes, port them, and run
`node web/test/winlink-b2f.test.mjs` and `node web/test/winlink-session.test.mjs`.

## wl2k-go licence

```
The MIT License (MIT)

Copyright (c) 2014-2017 Martin Hebnes Pedersen (LA5NTA)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```
