// Stands in for fldigi's src/mfsk/mfsk-pic.cxx, MFSK pictures, which mfsk.cxx includes: the
// pictures are left out here, so this keeps only the names mfsk.cxx uses, inert. No picture is
// ever sent: get_tx_char() never gives 0x05, the byte that starts one (the core drops it, and the
// page sends text only). A picture header ("Pic:WxH;") received in the text still puts fldigi's
// receiver into its picture state for the picture's length, as fldigi does; what it receives is
// not shown, and save_png() keeps nothing.
//
// Licence: GPL-3.0-or-later, as fldigi. Names follow fldigi 4.2.13's mfsk-pic.cxx.

Fl_Double_Window *picRxWin = 0;
picture *picRx = 0;
Fl_Double_Window *picTxWin = 0;
picture *picTx = 0;
Fl_Button *btnpicTxSPP = 0;
Fl_Button *btnpicTxSendColor = 0;
Fl_Button *btnpicTxSendGrey = 0;
Fl_Button *btnpicTxSendAbort = 0;
Fl_Button *btnpicTxLoad = 0;
Fl_Button *btnpicTxClose = 0;

Fl_Shared_Image *TxImg = 0;
unsigned char *xmtimg = 0;
unsigned char *xmtpicbuff = 0;

int txSPP = 8;

// The windows are "created" as objects that do nothing, so the calls on them are safe.
static Fl_Double_Window shimRxWin, shimTxWin;
static picture shimPicRx, shimPicTx;
static Fl_Button shimButtons[6];

void createRxViewer()
{
	picRxWin = &shimRxWin;
	picRx = &shimPicRx;
}

void createTxViewer()
{
	picTxWin = &shimTxWin;
	picTx = &shimPicTx;
	btnpicTxSPP = &shimButtons[0];
	btnpicTxSendColor = &shimButtons[1];
	btnpicTxSendGrey = &shimButtons[2];
	btnpicTxSendAbort = &shimButtons[3];
	btnpicTxLoad = &shimButtons[4];
	btnpicTxClose = &shimButtons[5];
}

void showRxViewer(int, int) {}
void updateRxPic(unsigned char, int) {}
void updateTxPic(unsigned char) {}
int load_image(const char *) { return 0; }
void pic_TxSendColor() {}
void pic_TxSendGrey() {}
void setpicture_link(mfsk *) {}
