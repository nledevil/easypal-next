// The code behind fldigi_shim.h and fldigi/modem.h: fldigi's modem base class, globals, waterfall
// measurements, string helpers and GUI calls, as much as its weather fax and NAVTEX modems need,
// with what they report collected for the core (shim_io.h).
//
// Licence: GPL-3.0-or-later, as fldigi. modem::set_freq and the waterfall's power follow fldigi
// 4.2.13 (src/trx/modem.cxx, src/waterfall/waterfall.cxx).
#include "fldigi/modem.h"
#include "gfft.h"
#include "shim_io.h"

#include <cctype>

namespace shim {
double metric = 0;
double snrDb = -99;
std::string state;
std::string rxText;
std::vector<NavtexMessage> messages;
}

int IMAGE_WIDTH = 4000;
ShimModeInfo shim_mode_info[NUM_MODES];
configuration progdefaults;
status progStatus;
cQsoDb qsodb;
cAdifIO adifFile;
std::string logbook_filename;

namespace {
// fldigi's names (globals.cxx) for the modes of this build.
struct ModeNames {
	ModeNames()
	{
		shim_mode_info[MODE_WEFAX_576] = { "WEFAX-IOC576", "FAX" };
		shim_mode_info[MODE_WEFAX_288] = { "WEFAX-IOC288", "FAX" };
		shim_mode_info[MODE_NAVTEX] = { "NAVTEX", "NAVTEX" };
		shim_mode_info[MODE_SITORB] = { "SITORB", "SITORB" };
	}
} modeNames;
}

// ---------------------------------------------------------------- the GUI
void put_rx_char(unsigned int data, int) { shim::rxText.push_back((char)data); }
void put_echo_char(unsigned int, int) {}
void put_status(const char *msg, double, status_timeout)
{
	// NAVTEX's receiver state (SYNC_SETUP, SYNC, READ_DATA); wefax.cxx's own put_status calls are
	// the transmitter's progress and an empty one at the end of a picture.
	if (msg && *msg && strncmp(msg, "Transmission", 12) != 0) shim::state = msg;
}
void put_Status1(const char *msg, double, status_timeout)
{
	double snr;
	if (msg && sscanf(msg, "s/n %lf", &snr) == 1) shim::snrDb = snr;   // WEFAX
}
void put_Status2(const char *msg, double, status_timeout)
{
	double snr;
	if (!msg) return;
	if (sscanf(msg, "s/n %lf", &snr) == 1) shim::snrDb = snr;          // NAVTEX
	else shim::state = msg;                                           // WEFAX: "APT start", "Rx  Image"...
}
void put_MODEstatus(trx_mode) {}
void set_scope_mode(Digiscope::scope_mode) {}
void activate_wefax_image_item(bool) {}
int get_tx_char() { return GET_TX_CHAR_NODATA; }
void start_tx() {}
void loadBrowser(bool) {}
void fl_alert(const char *, ...) {}

// NAVTEX logs each message as it ends (ccir_message::display, with NVTX_AdifLog on): the page
// takes it from here.
QsoHelper::~QsoHelper()
{
	if (mode_ == MODE_NAVTEX || mode_ == MODE_SITORB)
		shim::messages.push_back({ rec_.getField(NAME), rec_.getField(NOTES), shim::rxText.size() });
}

// ---------------------------------------------------------------- strutil.h
std::string strformat(const char *fmt, ...)
{
	va_list ap;
	va_start(ap, fmt);
	char buf[1024];
	vsnprintf(buf, sizeof buf, fmt, ap);
	va_end(ap);
	return buf;
}

std::string strreplace(const std::string &s, const std::string &from, const std::string &to)
{
	if (from.empty()) return s;
	std::string out;
	size_t i = 0, j;
	while ((j = s.find(from, i)) != std::string::npos) {
		out.append(s, i, j - i);
		out += to;
		i = j + from.size();
	}
	out.append(s, i, std::string::npos);
	return out;
}

std::string ucasestr(const std::string &s)
{
	std::string out(s);
	for (char &c : out) c = (char)toupper((unsigned char)c);
	return out;
}

size_t levenshtein(const std::string &a, const std::string &b)
{
	std::vector<size_t> prev(b.size() + 1), cur(b.size() + 1);
	for (size_t j = 0; j <= b.size(); j++) prev[j] = j;
	for (size_t i = 1; i <= a.size(); i++) {
		cur[0] = i;
		for (size_t j = 1; j <= b.size(); j++)
			cur[j] = std::min({ prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] == b[j - 1] ? 0 : 1) });
		prev.swap(cur);
	}
	return prev[b.size()];
}

bool read_until_delim(char delim, std::istream &is)
{
	std::string s;
	return (bool)std::getline(is, s, delim);
}
bool read_until_delim(char delim, std::istream &is, std::string &out) { return (bool)std::getline(is, out, delim); }
bool read_until_delim(char delim, std::istream &is, double &out)
{
	std::string s;
	if (!std::getline(is, s, delim)) return false;
	out = atof(s.c_str());
	return true;
}
bool read_until_delim(char delim, std::istream &is, char &out)
{
	std::string s;
	if (!std::getline(is, s, delim) || s.empty()) return false;
	out = s[0];
	return true;
}
bool read_until_delim(char delim, std::istream &is, CoordinateT::Angle &out)
{
	std::string s;
	if (!std::getline(is, s, delim)) return false;
	std::istringstream in(s);
	in >> out;
	return true;
}

// ---------------------------------------------------------------- modem
double modem::frequency = 1000;
double modem::tx_frequency = 1000;
bool modem::freqlock = false;

modem::modem()
	: mode(MODE_NAVTEX), stopflag(false), fragmentsize(512), samplerate(11025), reverse(false),
	  bandwidth(0), metric(0), cap(CAP_RX)
{
}

void modem::init()
{
	stopflag = false;
	reverse = wf->Reverse() ^ !wf->USB();
}

int modem::tx_process() { return 0; }

void modem::set_freq(double freq)
{
	frequency = CLAMP(freq, progdefaults.LowFreqCutoff + bandwidth / 2,
		progdefaults.HighFreqCutoff - bandwidth / 2);
	if (!freqlock) tx_frequency = frequency;
	wf->setCarrier((int)(frequency + 0.5));   // fldigi's waterfall cursor follows the modem
}

void modem::set_reverse(bool on) { reverse = on ^ (!wf->USB()); }

void modem::display_metric(double m)
{
	set_metric(m);
	shim::metric = m;
}

// ---------------------------------------------------------------- waterfall
static waterfall theWaterfall;
waterfall *wf = &theWaterfall;

waterfall::waterfall()
{
	circ_ = new double[FFTLEN]();
	window_ = new double[FFTLEN];
	pwr_ = new double[IMAGE_WIDTH + 1]();
	// Blackman, fldigi's default waterfall window.
	for (int i = 0; i < FFTLEN; i++)
		window_[i] = 0.42 - 0.5 * cos(2 * M_PI * i / (FFTLEN - 1)) + 0.08 * cos(4 * M_PI * i / (FFTLEN - 1));
}

waterfall::~waterfall()
{
	delete[] circ_;
	delete[] window_;
	delete[] pwr_;
}

void waterfall::clear()
{
	std::fill(circ_, circ_ + FFTLEN, 0.0);
	std::fill(pwr_, pwr_ + IMAGE_WIDTH + 1, 0.0);
	fill_ = 0;
}

void waterfall::feed(const double *buf, int len)
{
	while (len > 0) {
		int n = std::min(len, BLOCK - fill_);
		memmove(circ_, circ_ + n, (FFTLEN - n) * sizeof(double));
		memcpy(circ_ + FFTLEN - n, buf, n * sizeof(double));
		buf += n;
		len -= n;
		fill_ += n;
		if (fill_ == BLOCK) {
			fill_ = 0;
			compute();
			frames_++;
		}
	}
}

void waterfall::compute()
{
	static g_fft<double> fft(FFTLEN);
	static std::complex<double> data[FFTLEN];
	const double vscale = 2.0 / FFTLEN;
	for (int i = 0; i < FFTLEN; i++) data[i] = std::complex<double>(window_[i] * circ_[i] * vscale, 0);
	fft.ComplexFFT(data);
	const double scale = FFTLEN / 8000.0;
	for (int i = 0; i <= IMAGE_WIDTH; i++) {
		int n = (int)round(scale * i);
		pwr_[i] = n < FFTLEN / 2 ? std::norm(data[n]) : 0;
	}
}

// WFdisp::powerDensity
double waterfall::powerDensity(double f0, double bw)
{
	double pwrdensity = 0.0;
	int flower = (int)((f0 - bw / 2)), fupper = (int)((f0 + bw / 2));
	if (flower < 0 || fupper > IMAGE_WIDTH) return 0.0;
	for (int i = flower; i <= fupper; i++) pwrdensity += pwr_[i];
	return pwrdensity / (bw + 1);
}

// WFdisp::powerDensityMaximum: the frequency of the most power in the bands given (Hz around the
// cursor), weighted by each band's power. Used for AFC.
double waterfall::powerDensityMaximum(int bw_nb, const int (*bw)[2]) const
{
	const int carrierfreq = carrier_;
	if (bw_nb < 1) return carrierfreq;
	std::vector<int> fmax(bw_nb, carrierfreq);
	std::vector<double> pnbw(bw_nb, 0.0);
	for (int i = 0; i < bw_nb; i++) {
		int f_lowest = carrierfreq + bw[i][0];
		if (f_lowest <= 0) f_lowest = 0;
		int f_highest = carrierfreq + bw[i][1];
		if (f_highest > IMAGE_WIDTH) f_highest = IMAGE_WIDTH;
		double max_pwr = 0;
		pnbw[i] = 0;
		for (int n = f_lowest; n < f_highest; n++) {
			if (pwr_[n] > max_pwr) {
				max_pwr = pwr_[n];
				fmax[i] = n;
			}
			pnbw[i] += pwr_[n];
		}
		if (pnbw[i] == 0) return carrierfreq;
	}
	int fmid = 0;
	double total_pwr = 0;
	for (int i = 0; i < bw_nb; i++) total_pwr += pnbw[i];
	for (int i = 0; i < bw_nb; i++) fmid += fmax[i] * pnbw[i] / total_pwr;
	return fmid;
}
