// Stands in for fldigi's src/fsq/fsq-pic.cxx, FSQ's picture windows, which fsq.cxx includes into
// itself. fldigi's opens FLTK windows; this keeps the names fsq.cxx uses and does the same work
// without them.
// Receiving: a '%' message for us or allcall ("k1abc% L") makes fsq.cxx's parser call
// fsq_showRxViewer() with the size, then recvpic() calls fsq_updateRxPic() for each byte, and
// fsq_enableshift() at the end: they fill the shim's picture buffer (shimRxPicture()), which the
// core reads row by row for the page, lined up on the end of the over's last tone (see below:
// fldigi lines it up by hand).
// Sending: the core gives the picture (fsqPicSetImage(), instead of fldigi's file and size choice)
// and calls fsq::fsq_send_image() with the header, as fldigi's Xmt button does; the transmit
// window counts as shown until the picture has gone, so send_image() (called at the over's end,
// "  \b  ") sends it, reading its pixels with fsqpic_TxGetPixel().
//
// Licence: GPL-3.0-or-later, as fldigi. Names and types follow fldigi 4.2.13's fsq-pic.cxx
// (Dave Freese, W1HKJ).
#include <algorithm>
#include <vector>

// ---------------------------------------------------------------- receiving
// fldigi's receiver starts the picture when its parser reads the over's end ("  \b" of "  \b  "),
// a symbol or so after it was sent, and the sender's picture follows the over's last two symbols
// (two spaces, each a steady tone) and a byte's worth (10 samples) of the lowest tone. So fldigi's
// picture starts some way into those tones, and comes out shifted by as much as it is early;
// fldigi's window has a phase counter to move it back by hand (correct_video). Here the bytes are
// kept as they come (fldigi's raw video) until the end of the last tone is found in them (see
// fsq_tone_end), then they go into the picture from there, and fldigi's counters (row, colour,
// column) are moved back by as much, so that it goes on receiving to the picture's true end.
static fsq *fsqRx = 0;                       // the receiver (the core sets it)
void fsqPicSetReceiver(modem *m) { fsqRx = dynamic_cast<fsq *>(m); }

static std::vector<unsigned char> fsq_rawvideo;   // the bytes received, in the order sent
static bool fsqRxAligned = false;
static long fsqRxStart = 0;                  // where the picture starts in them
static long fsqRxPlaced = 0;                 // the picture's bytes placed so far

static long fsq_total()
{
	const picture &p = *shimRxPicture();
	return (long)p.width * p.height * (p.color ? 3 : 1);
}

// The picture's byte u (in the order sent: each row's blue, green and red in colour, "FSQCAL
// sends blue-green-red"; one a pixel in grey).
static void fsq_place(long u, unsigned char data)
{
	picture &p = *shimRxPicture();
	const long W = p.width;
	if (p.color) {
		long row = u / (3 * W), rem = u % (3 * W);
		p.pixel(data, (int)((2 - rem / W) + 3 * ((rem % W) + row * W)));
	} else {
		for (int c = 0; c < 3; c++) p.pixel(data, (int)(3 * u + c));
	}
}

static void fsq_place_new()
{
	const long total = fsq_total(), n = (long)fsq_rawvideo.size();
	while (fsqRxPlaced < total && fsqRxStart + fsqRxPlaced < n) {
		fsq_place(fsqRxPlaced, fsq_rawvideo[fsqRxStart + fsqRxPlaced]);
		fsqRxPlaced++;
	}
}

static void fsq_align(long start)
{
	fsqRxAligned = true;
	fsqRxStart = start;
	fsqRxPlaced = 0;
	fsq_place_new();
	if (!fsqRx || start == 0) return;
	// fldigi's receiver has taken n bytes, and counts the last (this is called from its
	// fsq_updateRxPic()) once this returns: from here on it counts from the picture's start.
	const long u = std::max(0L, (long)fsq_rawvideo.size() - start - 1);
	const int W = shimRxPicture()->width;
	if (shimRxPicture()->color) {
		fsqRx->row = (int)(u / (3 * W));
		fsqRx->rgb = (int)(u % (3 * W) / W);
		fsqRx->col = (int)(u % W);
	} else {
		fsqRx->row = (int)(u / W);
		fsqRx->col = (int)(u % W);
	}
}

// Where the picture starts. fldigi's receiver reads the "\b" about 890 bytes before the picture
// starts (the "\b"'s last symbol, the two spaces' 820 bytes and the lowest tone's one), give or
// take 13 (it looks for a symbol every 256 samples) and some more in noise. The last space's tone
// is steady from about 500 bytes in to the picture; its value is the median there, and the
// picture starts where the bytes stop being near it: of the places near 890, the one with the
// most of the bytes before it near the tone's value and the fewest after.
static const long FSQ_EXPECT = 890;          // where the picture starts, about (bytes received)
static const long FSQ_LOOK = FSQ_EXPECT + 120;   // bytes received before it is looked for
static const int FSQ_NEAR = 9;               // a byte this near the tone's value is the tone
static const long FSQ_AFTER = 2;             // the picture's first byte after the tone's end (the
                                             // lowest tone's byte, and the filter's ringing)

static long fsq_tone_end(long n)
{
	const long a = FSQ_EXPECT - 320, b = FSQ_EXPECT - 120, W = 40;
	if (n < FSQ_LOOK) return 0;
	std::vector<unsigned char> v(fsq_rawvideo.begin() + a, fsq_rawvideo.begin() + b);
	std::nth_element(v.begin(), v.begin() + v.size() / 2, v.end());
	const int m = v[v.size() / 2];
	auto near = [&](long i) { return std::abs((int)fsq_rawvideo[i] - m) <= FSQ_NEAR ? 1 : 0; };
	long best = FSQ_EXPECT, bestScore = -(1L << 30);
	for (long t = FSQ_EXPECT - 90; t <= FSQ_EXPECT + 60; t++) {
		long s = 0;
		for (long i = t - W; i < t; i++) s += near(i);
		for (long i = t; i < t + W; i++) s -= near(i);
		// the lowest tone's byte, through fldigi's filter, comes out as a byte at the top or the
		// bottom, right after the tone (its ringing) ends
		if (std::abs((int)fsq_rawvideo[t + 1] - m) >= 90) s += W / 2;
		if (s > bestScore) { bestScore = s; best = t; }
	}
	return best + FSQ_AFTER;
}

static void fsq_try_align(bool end)
{
	const long n = (long)fsq_rawvideo.size();
	if (!end && n < FSQ_LOOK && n < fsq_total()) return;
	long t = fsq_tone_end(std::min(n, FSQ_LOOK));
	fsq_align(t < 0 ? 0 : t);
}

static void fsq_rx_byte(unsigned char data)
{
	fsq_rawvideo.push_back(data);
	if (fsqRxAligned) fsq_place_new();
	else if ((long)fsq_rawvideo.size() >= FSQ_LOOK || (long)fsq_rawvideo.size() >= fsq_total()) fsq_try_align(false);
}

// fldigi's sizes for each header letter (fsq::parse_pcnt): F, p and m grey.
static void fsq_showRxViewer(int W, int H, char itype)
{
	picture &p = *shimRxPicture();
	p.size(W, H);
	p.color = !(itype == 'F' || itype == 'p' || itype == 'm');
	p.avatar = false;
	fsq_rawvideo.clear();
	fsqRxAligned = false;
	fsqRxStart = 0;
	fsqRxPlaced = 0;
}

// fsq.cxx gives each byte's place in the picture: three for a grey pixel (the same byte), one in
// colour. Only the order counts here (see above).
static void fsq_updateRxPic(unsigned char data, int pos)
{
	if (shimRxPicture()->color || pos % 3 == 0) fsq_rx_byte(data);
}

// The end of a picture (fldigi then lets its phase and slant be corrected, and saves it).
static void fsq_enableshift()
{
	if (!fsqRxAligned) fsq_try_align(true);
	shimRxPicture()->finish();
}

// fldigi's Reset button (progStatus.fsq_rx_abort): the picture is cut short.
static void fsq_clear_rximage()
{
	picture &p = *shimRxPicture();
	if (p.active) {
		p.active = false;
		p.cut = true;
	}
}

// ---------------------------------------------------------------- sending
// The transmit window: "shown" while a picture waits to go (send_image() sends only then), and
// its size choice, in fldigi's order: 0 160x120, 1 320x240, 2 640x480 grey, 3 640x480, 4 240x300,
// 5 240x300 grey, 6 120x150, 7 120x150 grey (the header letters S L F V P p M m).
static bool fsqTxReady = false;
static int fsqTxSize = 6;
static std::vector<unsigned char> fsqxmtimg;

struct FsqPicWindow {
	bool visible() const { return fsqTxReady; }
	void hide() { fsqTxReady = false; }
};
struct FsqPicChoice {
	int value() const { return fsqTxSize; }
};
static FsqPicWindow fsqpicTxWinShim;
static FsqPicChoice selfsqpicSizeShim;
static FsqPicWindow *fsqpicTxWin = &fsqpicTxWinShim;
static FsqPicChoice *selfsqpicSize = &selfsqpicSizeShim;

char fsqPicSetImage(const unsigned char *rgb, int w, int h, bool color)
{
	static const struct { int w, h; bool color; char letter; } sizes[8] = {
		{ 160, 120, true, 'S' }, { 320, 240, true, 'L' }, { 640, 480, false, 'F' }, { 640, 480, true, 'V' },
		{ 240, 300, true, 'P' }, { 240, 300, false, 'p' }, { 120, 150, true, 'M' }, { 120, 150, false, 'm' } };
	fsqTxReady = false;
	for (int i = 0; i < 8; i++) {
		if (sizes[i].w != w || sizes[i].h != h || sizes[i].color != color) continue;
		fsqTxSize = i;
		fsqxmtimg.assign(rgb, rgb + (size_t)w * h * 3);
		fsqTxReady = true;
		return sizes[i].letter;
	}
	return 0;
}

static int fsqpic_TxGetPixel(int pos, int color)
{
	size_t i = 3 * (size_t)pos + color;
	return i < fsqxmtimg.size() ? fsqxmtimg[i] : 0;
}

// fldigi shows the picture going out; the page shows it itself.
static void fsq_clear_tximage() {}
static void fsq_updateTxPic(unsigned char, int) {}
