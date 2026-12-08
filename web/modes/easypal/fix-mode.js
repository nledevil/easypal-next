// EasyPal's BSR/FIX rule. No browser APIs, so the tests run in Node; bsr.js sends the FIX.

// The mode a FIX goes out in, as EasyPal's BSR menu sets it:
//  - 'auto' ("BSR Mode Automatic", EasyPal's default): the mode the BSR names, which is the mode
//    the asking station received the file in; our original mode if the BSR names none.
//  - 'user' ("BSR Mode User Select"): our current TX mode, except that a FIX may not use a higher
//    QAM than the request; then it goes out as 'auto' does ("FIX will be sent in AUTO mode").
// Reed-Solomon coding stays as sent: the segments asked for are segments of the coded file.
// requested: the BSR's mode or null; sent: the original send's options; mine: our TX options.
const MODE_KEYS = ['mode', 'qam', 'bandwidth', 'interleave', 'protection'];
const pickMode = (o) => Object.fromEntries(MODE_KEYS.map((k) => [k, Number(o?.[k]) || 0]));
// segmentSize: the BSR's segment size; the FIX cuts the file the same way, so in another mode the
// numbers it asks for still mean the same bytes.
export function fixMode(bsrMode, requested, sent, mine, segmentSize = 0) {
  const asked = pickMode(requested || sent);
  let mode = asked, note = '', qams = null;
  if (bsrMode === 'user') {
    const own = pickMode(mine);
    if (own.qam > asked.qam) note = `${[4, 16, 64][own.qam]}-QAM is higher than the BSR's ${[4, 16, 64][asked.qam]}-QAM, so the FIX goes in the BSR's mode`, qams = [[4, 16, 64][own.qam], [4, 16, 64][asked.qam]];
    else mode = own;
  }
  return { opts: { ...sent, ...mode, ...(segmentSize > 0 ? { segmentSize } : {}) }, note, qams };
}
