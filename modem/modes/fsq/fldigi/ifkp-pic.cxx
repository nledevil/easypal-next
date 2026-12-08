// Stands in for fldigi's src/ifkp/ifkp-pic.cxx, IFKP's picture and avatar windows, which ifkp.cxx
// includes into itself. EasyPal Next leaves IFKP pictures out, so this holds only the names
// ifkp.cxx uses: ifkp's static members, the transmit window (never shown, so send_image() returns
// at once), the avatar (never loaded, so none is sent) and the receive window's updates, which do
// nothing. A received "pic%" header still switches ifkp's receiver to picture mode for the
// picture's length, as in fldigi; the picture is not shown.
//
// Licence: GPL-3.0-or-later, as fldigi. Names follow fldigi 4.2.13's ifkp-pic.cxx and tux.cxx.
static ShimWidget ifkppicTxWinShim, selifkppicSizeShim;
static ShimWidget *ifkppicTxWin = &ifkppicTxWinShim;
static ShimWidget *selifkppicSize = &selifkppicSizeShim;

std::string ifkp::imageheader;
std::string ifkp::avatarheader;

static Fl_Shared_Image *my_avatar_img = (Fl_Shared_Image *)0;
static unsigned char avatar[59 * 74 * 3];
static unsigned char tux_img[59 * 74 * 3];   // tux.cxx's default avatar, here blank

static void ifkp_updateRxPic(unsigned char, int) {}
static void ifkp_updateTxPic(unsigned char, int) {}
static void ifkp_update_avatar(unsigned char, int) {}
static void ifkp_showRxViewer(char) {}
static void ifkp_clear_avatar() {}
static void ifkp_enableshift() {}
static void ifkp_clear_rximage() {}
static void ifkp_clear_tximage() {}
static void ifkp_deleteTxViewer() {}
static void ifkp_deleteRxViewer() {}
static void activate_ifkp_image_item(bool) {}
static int ifkppic_TxGetPixel(int, int) { return 0; }
static int ifkp_get_avatar_pixel(int pos, int color) { return avatar[3 * pos + color]; }
