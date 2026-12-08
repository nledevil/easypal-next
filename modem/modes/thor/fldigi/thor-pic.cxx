// Stands in for fldigi's src/thor/thor-pic.cxx, THOR's picture and avatar windows, which thor.cxx
// includes into itself. EasyPal Next leaves THOR pictures out, so this holds only the names
// thor.cxx uses: thor's static members, the transmit window (never shown, so send_image() returns
// at once) and the avatar (never loaded). Received picture headers ("pic%...") switch thor's
// receiver to picture mode as in fldigi; its REQ() updates of the picture window do nothing.
//
// Licence: GPL-3.0-or-later, as fldigi. Names and types follow fldigi 4.2.13's thor-pic.cxx.
#include "FL/Fl_Shared_Image.H"

struct ThorPicWindow {
	bool visible() const { return false; }
	void hide() {}
};
struct ThorPicChoice {
	int value() const { return 0; }
};
static ThorPicWindow thorpicTxWinShim;
static ThorPicChoice selthorpicSizeShim;
static ThorPicWindow *thorpicTxWin = &thorpicTxWinShim;
static ThorPicChoice *selthorpicSize = &selthorpicSizeShim;

std::string thor::imageheader;
std::string thor::avatarheader;
int thor::IMAGEspp = THOR_IMAGESPP;

static Fl_Shared_Image *my_avatar_img = (Fl_Shared_Image *)0;
static unsigned char avatar[59 * 74 * 3];

static int thorpic_TxGetPixel(int, int) { return 0; }
static int thor_get_avatar_pixel(int pos, int color) { return avatar[3 * pos + color]; }
static void activate_thor_image_item(bool) {}
