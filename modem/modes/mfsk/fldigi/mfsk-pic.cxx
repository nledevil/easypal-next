// Stands in for fldigi's src/mfsk/mfsk-pic.cxx, MFSK pictures, which mfsk.cxx includes. fldigi's
// opens FLTK windows; this keeps the same names and does the same work without them: the receive
// window (picRx) is a picture buffer the core reads row by row for the page (showRxViewer() starts
// one, updateRxPic() sets its bytes, mfsk.cxx's save_png() call ends it), and the transmit side
// takes the picture from the core (mfskPicSetImage(), instead of load_image()'s file) and
// prepares it as fldigi's pic_TxSendColor() and pic_TxSendGrey() do: the bytes in sending order
// and the header ("\nSending Pic:WxH;", "C" for colour, "p4" or "p2" for the faster speeds),
// then startpic, which mfsk.cxx's transmitter sends at its next character.
//
// Licence: GPL-3.0-or-later, as fldigi. Names and the transmit preparation follow fldigi 4.2.13's
// mfsk-pic.cxx (Dave Freese, W1HKJ, from gmfsk by Tomi Manninen, OH2BNS).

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

mfsk *serviceme = 0;
int txSPP = 8;

// The windows are objects that do nothing; the pictures in them are buffers.
static Fl_Double_Window shimRxWin, shimTxWin;
static picture shimPicRx, shimPicTx;
static Fl_Button shimButtons[6];
static Fl_Shared_Image shimTxImg;
static std::vector<unsigned char> shimXmtimg, shimXmtpicbuff;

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

// The receiver heard a header and its picture starts: W x H, cleared.
void showRxViewer(int W, int H)
{
	if (!picRxWin) createRxViewer();
	picRx->size(W, H);
}

void updateRxPic(unsigned char data, int pos)
{
	picRx->pixel(data, pos);
}

// fldigi shows the picture going out; the page shows it itself.
void updateTxPic(unsigned char) {}

void setpicture_link(mfsk *me) { serviceme = me; }

// Instead of a file: the picture to send, W x H, three bytes a pixel (RGB).
void mfskPicSetImage(const unsigned char *rgb, int W, int H)
{
	shimXmtimg.assign(rgb, rgb + (size_t)W * H * 3);
	xmtimg = shimXmtimg.data();
	shimTxImg.w_ = W;
	shimTxImg.h_ = H;
	TxImg = &shimTxImg;
}

int load_image(const char *) { return 0; }   // no files: mfskPicSetImage() instead

// Each row as its red, then green, then blue bytes; the header with the size, colour and speed.
void pic_TxSendColor()
{
	int W = TxImg->w(), H = TxImg->h();
	shimXmtpicbuff.assign((size_t)W * H * 3, 0);
	xmtpicbuff = shimXmtpicbuff.data();
	unsigned char *outbuf = xmtpicbuff;
	unsigned char *inbuf = xmtimg;
	for (int iy = 0; iy < H; iy++) {
		int rowstart = iy * W * 3;
		for (int rgb = 0; rgb < 3; rgb++)
			for (int ix = 0; ix < W; ix++)
				outbuf[rowstart + rgb * W + ix] = inbuf[rowstart + rgb + ix * 3];
	}
	if (serviceme->TXspp == 8)
		snprintf(serviceme->picheader, PICHEADER, "\nSending Pic:%dx%dC;", W, H);
	else
		snprintf(serviceme->picheader, PICHEADER, "\nSending Pic:%dx%dCp%d;", W, H, serviceme->TXspp);
	serviceme->xmtbytes = W * H * 3;
	serviceme->color = true;
	serviceme->rgb = 0;
	serviceme->col = 0;
	serviceme->row = 0;
	serviceme->pixelnbr = 0;
	start_tx();
	serviceme->startpic = true;
}

// A byte a pixel: fldigi's mix of red, green and blue.
void pic_TxSendGrey()
{
	int W = TxImg->w(), H = TxImg->h();
	shimXmtpicbuff.assign((size_t)W * H, 0);
	xmtpicbuff = shimXmtpicbuff.data();
	unsigned char *outbuf = xmtpicbuff;
	unsigned char *inbuf = xmtimg;
	for (int i = 0; i < W * H; i++)
		outbuf[i] = (31 * inbuf[i * 3] + 61 * inbuf[i * 3 + 1] + 8 * inbuf[i * 3 + 2]) / 100;
	if (serviceme->TXspp == 8)
		snprintf(serviceme->picheader, PICHEADER, "\nSending Pic:%dx%d;", W, H);
	else
		snprintf(serviceme->picheader, PICHEADER, "\nSending Pic:%dx%dp%d;", W, H, serviceme->TXspp);
	serviceme->xmtbytes = W * H;
	serviceme->color = false;
	serviceme->col = 0;
	serviceme->row = 0;
	serviceme->pixelnbr = 0;
	start_tx();
	serviceme->startpic = true;
}
