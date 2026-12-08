// The code behind fldigi_shim.h and fldigi/modem.h: fldigi's modem base class, globals and GUI
// calls, as much as its MT63 modem needs, with the GUI calls collected for the core (shim_io.h).
//
// Licence: GPL-3.0-or-later, as fldigi. modem::set_freq follows fldigi 4.2.13 (src/trx/modem.cxx).
#include "fldigi/modem.h"
#include "shim_io.h"

namespace shim {
std::string rxText;
double metric = 0;
double snrDb = -99;
double offsetHz = 0;
std::deque<int> txQueue;
std::vector<double> txOut;
double txFrequency = 1500;
bool txIdle = false;
std::vector<size_t> txTaken;
}

configuration progdefaults;
status progStatus;

// ---------------------------------------------------------------- the GUI
void put_rx_char(unsigned int data, int) { shim::rxText.push_back((char)data); }
void put_echo_char(unsigned int, int) {}   // the core knows what it sent (shim::txTaken)
void put_Status1(const char *msg, double, status_timeout)
{
	double snr;
	if (msg && sscanf(msg, "s/n %lf", &snr) == 1) shim::snrDb = snr;
}
void put_Status2(const char *msg, double, status_timeout)
{
	double fo;
	if (msg && sscanf(msg, "f/o %lf", &fo) == 1) shim::offsetHz = fo;
}
void put_MODEstatus(trx_mode) {}
void set_scope_mode(Digiscope::scope_mode) {}

int get_tx_char()
{
	if (shim::txQueue.empty()) return shim::txIdle ? GET_TX_CHAR_NODATA : GET_TX_CHAR_ETX;
	int c = shim::txQueue.front();
	shim::txQueue.pop_front();
	shim::txTaken.push_back(shim::txOut.size());
	return c;
}

// ---------------------------------------------------------------- modem
double modem::frequency = 1500;
double modem::tx_frequency = 1500;
bool modem::freqlock = false;

modem::modem()
	: mode(MODE_MT63_1000L), stopflag(false), fragmentsize(512), samplerate(8000), reverse(false),
	  bandwidth(0), metric(0), cap(CAP_RX | CAP_TX)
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

double modem::get_txfreq() const { return shim::txFrequency; }
double modem::get_txfreq_woffset() const { return shim::txFrequency - progdefaults.TxOffset; }

void modem::display_metric(double m)
{
	set_metric(m);
	shim::metric = m;
}

void modem::ModulateXmtr(double *buffer, int len)
{
	shim::txOut.insert(shim::txOut.end(), buffer, buffer + len);
}

// ---------------------------------------------------------------- waterfall
static waterfall theWaterfall;
waterfall *wf = &theWaterfall;
