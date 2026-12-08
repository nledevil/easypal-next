// The Hell receive display, as fldigi's Hell raster (src/waterfall/raster.cxx) paints it: a page
// of lines, each as tall as a received column (two copies of the column, 2 x the receive height)
// with a pixel between lines. Columns fill a line from the left; when it is full the page moves
// up a line. In marquee mode it is one long strip instead, scrolling to the left, each line
// carrying on from the one below. No page: the view (index.js) draws the buffer on a canvas, and
// test/hell.test.mjs reads it in Node.
//
// Also the echo of what we send: our own characters painted as a clean signal would come out
// of the receiver (EchoPainter), from the font's glyphs.
export class Raster {
  // width, height: pixels; columnHeight: the received column's (2 x the receive height);
  // reverse: white on black (the page starts black).
  constructor({ width, height, columnHeight, reverse = false, marquee = false }) {
    this.marquee = marquee;
    this.reverse = reverse;
    this.setSize(width, height, columnHeight);
  }

  get paper() { return this.reverse ? 0 : 255; }

  // A new size or column height: the page starts empty.
  setSize(width, height, columnHeight) {
    this.width = Math.max(14, Math.floor(width));
    this.height = Math.max(columnHeight + 1, Math.floor(height));
    this.rowheight = columnHeight;
    this.rhs = columnHeight + 1;   // a line and the pixel between lines
    let n = 0;
    while (n * this.rhs < this.height) n++;
    this.rows = Math.max(1, n - 1);
    this.buf = new Uint8Array(this.width * this.height);
    this.clear();
  }

  clear() {
    this.buf.fill(this.paper);
    this.col = 0;
  }

  setReverse(reverse) {
    if (reverse === this.reverse) return;
    this.reverse = reverse;
    this.clear();
  }

  // One column: grey levels, the bottom pixel first (as the receiver gives them).
  data(column) {
    const len = column.length;
    if (!len || len > this.rowheight) return;
    const { width: w, rhs, rows, buf } = this;
    if (this.marquee) {
      for (let row = 0; row < rows; row++) {
        const rowstart = w * rhs * row, nextrow = w * rhs * (row + 1);
        for (let i = 0; i < len; i++) {
          const line = rowstart + i * w;
          buf.copyWithin(line, line + 1, line + w);
          if (row < rows - 1) buf[line + w - 1] = buf[nextrow + i * w];
        }
      }
      const top = w * (rows - 1) * rhs + w - 1;
      for (let i = 0; i < len; i++) buf[top + w * (len - i - 1)] = column[i];
      return;
    }
    const zeropos = (rows - 1) * rhs * w;
    for (let i = 0; i < len; i++) buf[zeropos + w * (len - i - 1) + this.col] = column[i];
    if (++this.col >= w) {
      buf.copyWithin(0, rhs * w, rhs * w + (rows - 1) * rhs * w);
      buf.fill(this.paper, zeropos, zeropos + rhs * w);
      this.col = 0;
    }
  }

  // Many columns of the given height, one after another.
  columns(cols, height) {
    for (let i = 0; i + height <= cols.length; i += height) this.data(cols.subarray(i, i + height));
  }
}

// Our own text, painted as the receiver would paint a clean copy of it: each transmitted column
// (14 pixels, bit 0 the bottom one, sent first) stretched over the receive height, the column
// before below it, each painted rxWidth times.
export class EchoPainter {
  constructor() { this.prev = null; }

  // bits: the transmitted columns; returns the painted columns, one after another.
  paint(bits, { rxHeight = 20, rxWidth = 1, blackboard = false }) {
    const L = rxHeight;
    const ink = blackboard ? 255 : 0, paper = 255 - ink;
    if (!this.prev || this.prev.length !== L) this.prev = new Uint8Array(L).fill(paper);
    const out = new Uint8Array(bits.length * rxWidth * 2 * L);
    let o = 0;
    for (const b of bits) {
      const cur = new Uint8Array(L);
      for (let i = 0; i < L; i++) cur[i] = (b >> Math.floor((i * 14) / L)) & 1 ? ink : paper;
      for (let k = 0; k < rxWidth; k++) {
        out.set(this.prev, o);
        out.set(cur, o + L);
        o += 2 * L;
      }
      this.prev = cur;
    }
    return out;
  }
}
