// Stands in for fldigi's src/ifkp/ifkp-pic.cxx, IFKP's picture and avatar windows, which ifkp.cxx
// includes into itself. fldigi's opens FLTK windows; this keeps the names ifkp.cxx uses and does
// the same work without them, as the THOR shim's thor-pic.cxx does (IFKP's pictures are THOR's,
// by the same author: a header in the text, a sync tone, then the picture as a frequency).
// Receiving: a header ("pic%" and a letter for the size and colour) makes ifkp.cxx call
// ifkp_showRxViewer() (or ifkp_clear_avatar() for "pic%A", the other station's avatar), then
// ifkp_updateRxPic() (ifkp_update_avatar()) for each byte and ifkp_enableshift() at the end: they
// fill the shim's picture buffer (shimRxPicture()), which the core reads row by row for the page,
// lined up on the sync tone (see below: fldigi lines it up by hand).
// Sending: the core gives the picture (ifkpPicSetImage(), instead of fldigi's file and size
// choice) and calls ifkp::ifkp_send_image() with the header, as fldigi's Xmt button does; the
// transmit window counts as shown until the picture has gone, so send_image() sends it, reading
// its pixels with ifkppic_TxGetPixel(). Our own avatar: the core gives it (ifkpPicSetAvatar(),
// instead of fldigi's file in its avatars folder) and calls ifkp::ifkp_send_avatar(), as fldigi's
// m_ifkp_send_avatar() does once it has loaded the file; send_avatar() reads it with
// ifkp_get_avatar_pixel().
//
// Licence: GPL-3.0-or-later, as fldigi. Names and types follow fldigi 4.2.13's ifkp-pic.cxx and
// tux.cxx (Dave Freese, W1HKJ).
#include <algorithm>
#include <vector>

// ---------------------------------------------------------------- receiving
// fldigi's receiver starts writing the picture when its sync detector sees the tone that follows
// the header (7 half symbols at 0.6 of the bandwidth below the frequency; an avatar's, 3) end. The
// detector averages only 4 samples against thresholds 0.08 of the bandwidth apart, so noise in the
// tone often trips it early, and the picture comes out shifted; fldigi's window has a phase
// counter to move it back by hand (ifkp_correct_video). Here, as in the THOR shim, the bytes are
// kept as they come (fldigi's raw video) until the tone's end is found in them: the tone lies
// below the lowest pixel, so its bytes are all 0, where even a black pixel's are 0 only about half
// the time with noise. The end is where the bytes before (a tone's length) hold the most zeros
// more than those after. The bytes then go into the picture from there, and fldigi's receiver is
// moved back (or on) by as much (its row, colour and column counters), so that it goes on
// receiving to the picture's true end.
static ifkp *ifkpRx = 0;                       // the receiver (the core sets it)
void ifkpPicSetReceiver(modem *m) { ifkpRx = dynamic_cast<ifkp *>(m); }

static std::vector<unsigned char> ifkp_rawvideo;   // the bytes received, in the order sent
static bool ifkpRxAligned = false;
static long ifkpRxStart = 0;                   // where the picture starts in them
static long ifkpRxPlaced = 0;                  // the picture's bytes placed so far
static long ifkpRxSeen = -1;                   // when a tone's end was first seen (bytes received)

static long ifkp_total()
{
	const picture &p = *shimRxPicture();
	return (long)p.width * p.height * (p.color ? 3 : 1);
}

// The picture's byte u (in the order sent: each row's red, green and blue in colour; one a pixel
// in grey).
static void ifkp_place(long u, unsigned char data)
{
	picture &p = *shimRxPicture();
	const long W = p.width;
	if (p.color) {
		long row = u / (3 * W), rem = u % (3 * W);
		p.pixel(data, (int)((rem / W) + 3 * ((rem % W) + row * W)));
	} else {
		for (int c = 0; c < 3; c++) p.pixel(data, (int)(3 * u + c));
	}
}

static void ifkp_place_new()
{
	const long total = ifkp_total(), n = (long)ifkp_rawvideo.size();
	while (ifkpRxPlaced < total && ifkpRxStart + ifkpRxPlaced < n) {
		ifkp_place(ifkpRxPlaced, ifkp_rawvideo[ifkpRxStart + ifkpRxPlaced]);
		ifkpRxPlaced++;
	}
}

static void ifkp_align(long start)
{
	ifkpRxAligned = true;
	ifkpRxStart = start;
	ifkpRxPlaced = 0;
	ifkp_place_new();
	if (!ifkpRx || start == 0) return;
	// fldigi's receiver has taken n bytes, and counts the last (this is called from its
	// ifkp_updateRxPic()) once this returns: from here on it counts from the picture's start.
	const long u = std::max(0L, (long)ifkp_rawvideo.size() - start - 1);
	const int W = shimRxPicture()->width;
	if (shimRxPicture()->color) {
		ifkpRx->row = (int)(u / (3 * W));
		ifkpRx->rgb = (int)(u % (3 * W) / W);
		ifkpRx->col = (int)(u % W);
	} else {
		ifkpRx->row = (int)(u / W);
		ifkpRx->col = (int)(u % W);
	}
}

// The tone's length in bytes (fldigi takes one every IMAGEspp samples): send_image()'s 7 half
// symbols, send_avatar()'s 3.
static long ifkp_sync_len()
{
	return (shimRxPicture()->avatar ? 3L : 7L) * IFKP_SYMLEN / 2 / ifkp::IMAGEspp;
}

// The best end of the tone among those with some bytes after them, and its score: the zeros in a
// tone's length before it less those in as many after (or in what there is of either, scaled).
static long ifkp_best_end(long &score)
{
	const long n = (long)ifkp_rawvideo.size(), L = ifkp_sync_len(), A = std::min(L, 128L);
	std::vector<long> zeros(n + 1, 0);           // zeros[i]: zero bytes before i
	for (long i = 0; i < n; i++) zeros[i + 1] = zeros[i] + (ifkp_rawvideo[i] == 0);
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

static void ifkp_try_align(bool end)
{
	const long n = (long)ifkp_rawvideo.size(), L = ifkp_sync_len();
	if (!end && n < 2 * L && n < ifkp_total()) return;
	if (n >= ifkp_total()) end = true;          // fldigi stops after this byte: now or never
	long score;
	long t = ifkp_best_end(score);
	if (score >= 6 * L / 10 && ifkpRxSeen < 0) ifkpRxSeen = n;
	// Half a tone's length more after it was first seen, so the best is among those looked at.
	if (ifkpRxSeen >= 0 && (n >= ifkpRxSeen + L / 2 || end)) { ifkp_align(t); return; }
	// None (fldigi started at the tone's end, or the tone was lost in the noise): from the start.
	if (end || n >= 8 * L) ifkp_align(0);
}

static void ifkp_rx_byte(unsigned char data)
{
	ifkp_rawvideo.push_back(data);
	if (ifkpRxAligned) ifkp_place_new();
	else if (ifkp_rawvideo.size() % 16 == 0 || (long)ifkp_rawvideo.size() >= ifkp_total()) ifkp_try_align(false);
}

static void ifkp_start_rx(int W, int H, bool color, bool avatar)
{
	picture &p = *shimRxPicture();
	p.size(W, H);
	p.color = color;
	p.avatar = avatar;
	ifkp_rawvideo.clear();
	ifkpRxAligned = false;
	ifkpRxStart = 0;
	ifkpRxPlaced = 0;
	ifkpRxSeen = -1;
}

// fldigi's sizes for each header letter (ifkp::parse_pic): upper case colour, lower case grey,
// and F (640 x 480 grey, fldigi's "fax"). fldigi's own window has no 't' (it shows a 59 x 74 grey
// picture in a 320 x 240 window); here it is 59 x 74, as its receiver takes it.
static void ifkp_showRxViewer(char itype)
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
	ifkp_start_rx(W, H, itype >= 'A' && itype <= 'Z' && itype != 'F', false);
}

// ifkp.cxx gives each byte's place in the picture: three for a grey pixel (the same byte), one in
// colour. Only the order counts here (see above).
static void ifkp_updateRxPic(unsigned char data, int pos)
{
	if (shimRxPicture()->color || pos % 3 == 0) ifkp_rx_byte(data);
}

// The end of a picture or avatar (fldigi then lets its phase and slant be corrected, and saves it).
static void ifkp_enableshift()
{
	if (!shimRxPicture()->active) return;
	if (!ifkpRxAligned) ifkp_try_align(true);
	shimRxPicture()->finish();
}

// fldigi's Reset button (progStatus.ifkp_rx_abort): the picture is cut short.
static void ifkp_clear_rximage()
{
	picture &p = *shimRxPicture();
	if (p.active) {
		p.active = false;
		p.cut = true;
	}
}

// The other station's avatar, 59 x 74 in colour, comes as a picture of its own.
static void ifkp_clear_avatar() { ifkp_start_rx(59, 74, true, true); }
static void ifkp_update_avatar(unsigned char data, int pos) { ifkp_updateRxPic(data, pos); }

static void ifkp_deleteTxViewer() {}
static void ifkp_deleteRxViewer() {}
static void activate_ifkp_image_item(bool) {}

// ---------------------------------------------------------------- sending
// The transmit window: "shown" while a picture waits to go (send_image() sends only then), and
// its size choice, fldigi's order: 0 59x74, 1 120x150, 2 240x300, 3 160x120, 4 320x240, 5 640x480.
static bool ifkpTxReady = false;
static int ifkpTxSize = 1;
static std::vector<unsigned char> ifkpxmtimg;

struct IfkpPicWindow {
	bool visible() const { return ifkpTxReady; }
	void hide() { ifkpTxReady = false; }
};
struct IfkpPicChoice {
	int value() const { return ifkpTxSize; }
};
static IfkpPicWindow ifkppicTxWinShim;
static IfkpPicChoice selifkppicSizeShim;
static IfkpPicWindow *ifkppicTxWin = &ifkppicTxWinShim;
static IfkpPicChoice *selifkppicSize = &selifkppicSizeShim;

// The header letter as fldigi's Xmt button picks it (cb_ifkppicTransmit): upper case in colour,
// lower case grey, F for 640 x 480 grey.
char ifkpPicSetImage(const unsigned char *rgb, int w, int h, bool color)
{
	static const int dims[6][2] = { { 59, 74 }, { 120, 150 }, { 240, 300 }, { 160, 120 }, { 320, 240 }, { 640, 480 } };
	static const char COLOUR[] = "TMPSLV", GREY[] = "tmpslF";
	ifkpTxReady = false;
	for (int i = 0; i < 6; i++) {
		if (dims[i][0] != w || dims[i][1] != h) continue;
		ifkpTxSize = i;
		ifkpxmtimg.assign(rgb, rgb + (size_t)w * h * 3);
		ifkpTxReady = true;
		return color ? COLOUR[i] : GREY[i];
	}
	return 0;
}

static int ifkppic_TxGetPixel(int pos, int color)
{
	size_t i = 3 * (size_t)pos + color;
	return i < ifkpxmtimg.size() ? ifkpxmtimg[i] : 0;
}

// fldigi shows the picture going out; the page shows it itself.
static void ifkp_clear_tximage() {}
static void ifkp_updateTxPic(unsigned char, int) {}

std::string ifkp::imageheader;
std::string ifkp::avatarheader;

// ---------------------------------------------------------------- the avatar we send
// ifkp.cxx's m_ifkp_send_avatar() (fldigi's ^A in the transmit text) loads a file; there are no
// files here (my_avatar_img stays empty, so it sends nothing): the core gives the avatar instead.
static Fl_Shared_Image *my_avatar_img = (Fl_Shared_Image *)0;
static unsigned char avatar[59 * 74 * 3];
static unsigned char tux_img[59 * 74 * 3];   // tux.cxx's default avatar (fldigi's Tux), here blank
static int ifkp_get_avatar_pixel(int pos, int color) { return avatar[3 * pos + color]; }

void ifkpPicSetAvatar(const unsigned char *rgb) { memcpy(avatar, rgb, sizeof(avatar)); }
