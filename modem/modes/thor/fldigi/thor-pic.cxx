// Stands in for fldigi's src/thor/thor-pic.cxx, THOR's picture and avatar windows, which thor.cxx
// includes into itself. fldigi's opens FLTK windows; this keeps the names thor.cxx uses and does
// the same work without them. Receiving: a header ("pic%" and a letter for the size and colour)
// makes thor.cxx call thor_showRxViewer() (or thor_clear_avatar() for "pic%A", the other station's
// avatar), then thor_updateRxPic() (thor_update_avatar()) for each byte and thor_enableshift() at
// the end: they fill a picture buffer (thorRxPicture()) the core reads row by row for the page,
// lined up on the sync tone (see below: fldigi lines it up by hand).
// Sending: the core gives the picture (thorPicSetImage(), instead of fldigi's file and size
// choice) and calls thor::thor_send_image() with the header, as fldigi's Xmt button does; the
// transmit window counts as shown until the picture has gone, so send_image() sends it, reading
// its pixels with thorpic_TxGetPixel(). Our own avatar: the core gives it (thorPicSetAvatar(),
// instead of fldigi's file in its avatars folder) and sets thor::avatarheader, as fldigi's avatar
// box does on a right click (cb_thor_send_avatar); thor.cxx's transmitter then sends the header
// and send_avatar() the 59 x 74 pixels, read with thor_get_avatar_pixel().
//
// Licence: GPL-3.0-or-later, as fldigi. Names and types follow fldigi 4.2.13's thor-pic.cxx
// (Dave Freese, W1HKJ).
#include "FL/Fl_Shared_Image.H"

// ---------------------------------------------------------------- receiving
// fldigi's receiver starts writing the picture when its sync detector sees the tone that follows
// the header (20 symbols of silence, then 20 at 0.6 of the bandwidth below the frequency) end.
// The detector averages only 20 samples against thresholds 0.09 of the bandwidth apart, so noise
// in the silence, or the filter's ringing as the tone starts, often trips it early, and the
// picture comes out shifted; fldigi's window has a phase counter to move it back by hand
// (thor_correct_video). Here the bytes are kept as they come (fldigi's raw video) until the tone's
// end is found in them: the tone lies below the lowest pixel, so its bytes are all 0, where even
// a black pixel's are 0 only about half the time with noise. The end is where the bytes before
// (a tone's length) hold the most zeros more than those after. The bytes then go into the picture
// from there, and fldigi's receiver is moved back (or on) by as much (its row, colour and column
// counters), so that it goes on receiving to the picture's true end.
static picture thorpicRxShim;
picture *thorRxPicture() { return &thorpicRxShim; }

static thor *thorRx = 0;                       // the receiver (the core sets it)
void thorPicSetReceiver(modem *m) { thorRx = dynamic_cast<thor *>(m); }

static std::vector<unsigned char> thor_rawvideo;   // the bytes received, in the order sent
static bool thorRxAligned = false;
static long thorRxStart = 0;                   // where the picture starts in them
static long thorRxPlaced = 0;                  // the picture's bytes placed so far
static long thorRxSeen = -1;                   // when a tone's end was first seen (bytes received)

static long thor_total()
{
	return (long)thorpicRxShim.width * thorpicRxShim.height * (thorpicRxShim.color ? 3 : 1);
}

// The picture's byte u (in the order sent: each row's red, green and blue in colour; one a pixel
// in grey).
static void thor_place(long u, unsigned char data)
{
	picture &p = thorpicRxShim;
	const long W = p.width;
	if (p.color) {
		long row = u / (3 * W), rem = u % (3 * W);
		p.pixel(data, (int)((rem / W) + 3 * ((rem % W) + row * W)));
	} else {
		for (int c = 0; c < 3; c++) p.pixel(data, (int)(3 * u + c));
	}
}

static void thor_place_new()
{
	const long total = thor_total(), n = (long)thor_rawvideo.size();
	while (thorRxPlaced < total && thorRxStart + thorRxPlaced < n) {
		thor_place(thorRxPlaced, thor_rawvideo[thorRxStart + thorRxPlaced]);
		thorRxPlaced++;
	}
}

static void thor_align(long start)
{
	thorRxAligned = true;
	thorRxStart = start;
	thorRxPlaced = 0;
	thor_place_new();
	if (!thorRx || start == 0) return;
	// fldigi's receiver has taken n bytes, and counts the last (this is called from its
	// thor_updateRxPic()) once this returns: from here on it counts from the picture's start.
	const long u = std::max(0L, (long)thor_rawvideo.size() - start - 1);
	const int W = thorpicRxShim.width;
	if (thorpicRxShim.color) {
		thorRx->row = (int)(u / (3 * W));
		thorRx->rgb = (int)(u % (3 * W) / W);
		thorRx->col = (int)(u % W);
	} else {
		thorRx->row = (int)(u / W);
		thorRx->col = (int)(u % W);
	}
}

// The tone's length in bytes (fldigi takes one every IMAGEspp samples).
static long thor_sync_len() { return thorRx ? 20L * thorRx->get_symlen() / thor::IMAGEspp : 0; }

// The best end of the tone among those with some bytes after them, and its score: the zeros in a
// tone's length before it less those in as many after (or in what there is of either, scaled).
static long thor_best_end(long &score)
{
	const long n = (long)thor_rawvideo.size(), L = thor_sync_len(), A = std::min(L, 128L);
	std::vector<long> zeros(n + 1, 0);           // zeros[i]: zero bytes before i
	for (long i = 0; i < n; i++) zeros[i + 1] = zeros[i] + (thor_rawvideo[i] == 0);
	long best = 0;
	score = -(1L << 30);
	for (long t = 0; t + A <= n; t++) {
		// fldigi may have started in the tone: then what there is of it, scaled, if enough.
		const long before = std::min(L, t), after = std::min(L, n - t);
		if (before > 0 && before < 32) continue;
		long s = (before ? (zeros[t] - zeros[t - before]) * L / before : 0) - (zeros[t + after] - zeros[t]) * L / after;
		if (s > score) { score = s; best = t; }
	}
	return best;
}

static void thor_try_align(bool end)
{
	const long n = (long)thor_rawvideo.size(), L = thor_sync_len();
	if (L <= 0) { thor_align(0); return; }
	if (!end && n < 2 * L && n < thor_total()) return;
	if (n >= thor_total()) end = true;          // fldigi stops after this byte: now or never
	long score;
	long t = thor_best_end(score);
	if (score >= 6 * L / 10 && thorRxSeen < 0) thorRxSeen = n;
	// Half a tone's length more after it was first seen, so the best is among those looked at.
	if (thorRxSeen >= 0 && (n >= thorRxSeen + L / 2 || end)) { thor_align(t); return; }
	// None (fldigi started at the tone's end, or the tone was lost in the noise): from the start.
	if (end || n >= 8 * L) thor_align(0);
}

static void thor_rx_byte(unsigned char data)
{
	thor_rawvideo.push_back(data);
	if (thorRxAligned) thor_place_new();
	else if (thor_rawvideo.size() % 16 == 0 || (long)thor_rawvideo.size() >= thor_total()) thor_try_align(false);
}

static void thor_start_rx(int W, int H, bool color, bool avatar)
{
	thorpicRxShim.size(W, H);
	thorpicRxShim.color = color;
	thorpicRxShim.avatar = avatar;
	thor_rawvideo.clear();
	thorRxAligned = false;
	thorRxStart = 0;
	thorRxPlaced = 0;
	thorRxSeen = -1;
}

// fldigi's sizes for each header letter (thor::parse_pic): upper case colour, lower case grey,
// and F (640 x 480 grey, fldigi's "fax").
static void thor_showRxViewer(char itype)
{
	int W = 320, H = 240;
	switch (itype) {
		case 'T': case 't': W = 59; H = 74; break;
		case 'S': case 's': W = 160; H = 120; break;
		case 'L': case 'l': W = 320; H = 240; break;
		case 'V': case 'v': case 'F': W = 640; H = 480; break;
		case 'P': case 'p': W = 240; H = 300; break;
		case 'M': case 'm': W = 120; H = 150; break;
	}
	thor_start_rx(W, H, itype >= 'A' && itype <= 'Z' && itype != 'F', false);
}

// thor.cxx gives each byte's place in the picture: three for a grey pixel (the same byte), one in
// colour. Only the order counts here (see above).
static void thor_updateRxPic(unsigned char data, int pos)
{
	if (thorpicRxShim.color || pos % 3 == 0) thor_rx_byte(data);
}

// The end of a picture (fldigi then lets its phase and slant be corrected, and saves it).
static void thor_enableshift()
{
	if (!thorRxAligned) thor_try_align(true);
	thorpicRxShim.finish();
}

// The other station's avatar, 59 x 74 in colour, comes as a picture of its own.
static void thor_clear_avatar() { thor_start_rx(59, 74, true, true); }
static void thor_update_avatar(unsigned char data, int pos) { thor_updateRxPic(data, pos); }

// ---------------------------------------------------------------- sending
// The transmit window: "shown" while a picture waits to go (send_image() sends only then), and
// its size choice.
static bool thorTxReady = false;
static int thorTxSize = 1;
static std::vector<unsigned char> thorxmtimg;

struct ThorPicWindow {
	bool visible() const { return thorTxReady; }
	void hide() { thorTxReady = false; }
};
struct ThorPicChoice {
	int value() const { return thorTxSize; }
};
static ThorPicWindow thorpicTxWinShim;
static ThorPicChoice selthorpicSizeShim;
static ThorPicWindow *thorpicTxWin = &thorpicTxWinShim;
static ThorPicChoice *selthorpicSize = &selthorpicSizeShim;

void thorPicSetImage(const unsigned char *rgb, int sizeIndex)
{
	static const int dims[6][2] = { { 59, 74 }, { 120, 150 }, { 240, 300 }, { 160, 120 }, { 320, 240 }, { 640, 480 } };
	if (sizeIndex < 0 || sizeIndex > 5) sizeIndex = 1;
	thorTxSize = sizeIndex;
	thorxmtimg.assign(rgb, rgb + (size_t)dims[sizeIndex][0] * dims[sizeIndex][1] * 3);
	thorTxReady = true;
}

static int thorpic_TxGetPixel(int pos, int color)
{
	size_t i = 3 * (size_t)pos + color;
	return i < thorxmtimg.size() ? thorxmtimg[i] : 0;
}

// fldigi shows the picture going out; the page shows it itself.
static void thor_clear_tximage() {}
static void thor_updateTxPic(unsigned char, int) {}

std::string thor::imageheader;
std::string thor::avatarheader;
int thor::IMAGEspp = THOR_IMAGESPP;

// ---------------------------------------------------------------- the avatar we send
// thor.cxx's m_thor_send_avatar() (fldigi's ^A in the transmit text) loads a file; there are no
// files here (my_avatar_img stays empty, so it sends nothing): the core gives the avatar instead.
static Fl_Shared_Image *my_avatar_img = (Fl_Shared_Image *)0;
static unsigned char avatar[59 * 74 * 3];
static int thor_get_avatar_pixel(int pos, int color) { return avatar[3 * pos + color]; }
static void activate_thor_image_item(bool) {}

void thorPicSetAvatar(const unsigned char *rgb)
{
	memcpy(avatar, rgb, sizeof(avatar));
	thor::avatarheader = "\npic%A";
}
