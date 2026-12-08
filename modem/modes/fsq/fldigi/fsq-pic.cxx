// Stands in for fldigi's src/fsq/fsq-pic.cxx, FSQ's picture windows, which fsq.cxx includes into
// itself. EasyPal Next leaves FSQ pictures out, so this holds only the names fsq.cxx uses: the
// transmit window (never shown, so send_image() returns at once) and the receive window's
// updates, which do nothing. A received '%' picture header still switches fsq's receiver to
// picture mode for the picture's length, as in fldigi; the picture is not shown.
//
// Licence: GPL-3.0-or-later, as fldigi. Names follow fldigi 4.2.13's fsq-pic.cxx.
static ShimWidget fsqpicTxWinShim, selfsqpicSizeShim;
static ShimWidget *fsqpicTxWin = &fsqpicTxWinShim;
static ShimWidget *selfsqpicSize = &selfsqpicSizeShim;

static void fsq_updateRxPic(unsigned char, int) {}
static void fsq_updateTxPic(unsigned char, int) {}
static void fsq_showRxViewer(int, int, char) {}
static void fsq_enableshift() {}
static void fsq_clear_rximage() {}
static void fsq_clear_tximage() {}
static int fsqpic_TxGetPixel(int, int) { return 0; }
