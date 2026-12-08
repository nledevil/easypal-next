// The code behind fldigi_shim.h and fldigi/modem.h: fldigi's modem base class, globals and GUI
// calls, as much as its Hell modem needs, with the GUI calls collected for the core (shim_io.h).
//
// Licence: GPL-3.0-or-later, as fldigi. modem::set_freq and set_reverse follow fldigi 4.2.13
// (src/trx/modem.cxx).
#include "fldigi/modem.h"
#include "shim_io.h"

namespace shim {
std::vector<uint8_t> columns;
int columnLength = 0;
double metric = 0;
std::deque<int> txQueue;
bool txIdle = false;
std::vector<double> txOut;
size_t txBase = 0;
std::vector<size_t> txTaken;
}

configuration progdefaults;
status progStatus;

static Raster theRaster;
Raster *FHdisp = &theRaster;
static Fl_Value_Slider2 theSlider;
Fl_Value_Slider2 *sldrHellBW = &theSlider;

// ---------------------------------------------------------------- the GUI
void put_rx_data(int *data, int len)
{
	for (int i = 0; i < len; i++) shim::columns.push_back((uint8_t)CLAMP(data[i], 0, 255));
	shim::columnLength = len;
}
void put_MODEstatus(trx_mode) {}
void set_scope_mode(Digiscope::scope_mode) {}

int get_tx_char()
{
	if (shim::txQueue.empty()) return shim::txIdle ? GET_TX_CHAR_NODATA : GET_TX_CHAR_ETX;
	int c = shim::txQueue.front();
	shim::txQueue.pop_front();
	shim::txTaken.push_back(shim::txBase + shim::txOut.size());
	return c;
}

// ---------------------------------------------------------------- modem
double modem::frequency = 1500;
double modem::tx_frequency = 1500;
bool modem::freqlock = false;

static waterfall theWaterfall;
waterfall *wf = &theWaterfall;

modem::modem()
	: mode(MODE_FELDHELL), stopflag(false), samplerate(8000), reverse(false), bandwidth(0), metric(0),
	  cap(CAP_RX | CAP_TX)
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
}

// The transmitter's frequency is the core's, apart from the receiver's (modem::frequency, which
// fldigi's modems share).
static double txFrequencyHz = 1500;
void shimSetTxFrequency(double hz) { txFrequencyHz = hz; }
double modem::get_txfreq() const { return txFrequencyHz; }
double modem::get_txfreq_woffset() const { return txFrequencyHz - progdefaults.TxOffset; }

void modem::set_reverse(bool on) { reverse = on ^ (!wf->USB()); }

void modem::display_metric(double m)
{
	set_metric(m);
	shim::metric = m;
}

// fldigi's Hell sets no soft start or stop: the samples go straight to the core.
void modem::ModulateXmtr(double *buffer, int len)
{
	shim::txOut.insert(shim::txOut.end(), buffer, buffer + len);
}
