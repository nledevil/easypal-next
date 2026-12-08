// Stand-ins for the parts of QSSTV that its SSTV modem calls but that belong to QSSTV's GUI, sound
// card and settings: the globals, the signals moc would have written, the events posted to the
// dispatcher, the synthesizer's output and the CW identifier. QSSTV's own files are compiled
// unchanged (../../../third_party/qsstv; build.sh lists them).
#include "sstv_shim.h"
#include "appglobal.h"
#include "configparams.h"
#include "dispatcher.h"
#include "rxwidget.h"
#include "txwidget.h"
#include "sstvrx.h"
#include "syncprocessor.h"
#include "visfskid.h"
#include "synthes.h"
#include "cw.h"
#include <map>

SstvShimState sstvShim;
std::vector<float> sstvTxOut;

// ---------------------------------------------------------------- globals (appglobal, config)
static dispatcher theDispatcher;
static rxWidget theRxWidget;
static txWidget theTxWidget;
static logFile theLog;
dispatcher *dispatcherPtr = &theDispatcher;
rxWidget *rxWidgetPtr = &theRxWidget;
txWidget *txWidgetPtr = &theTxWidget;
soundBase *soundIOPtr = nullptr;
waterfallText *waterfallPtr = nullptr;
logFile *logFilePtr = &theLog;

double rxClock = BASESAMPLERATE;
double txClock = BASESAMPLERATE;
bool useVOX = false;
bool useCW = false;
QString cwText;
QString myCallsign;
QColor imageBackGroundColor(0, 0, 0);
bool pttToneOtherChannel = false;
bool swapChannel = false;

// ---------------------------------------------------------------- QObject and the signals
// connect(sender, SIGNAL, SLOT) in syncprocessor.cpp: the sender's signal goes to this object.
static std::map<const QObject *, QObject *> listeners;
QObject::~QObject()
{
  for (auto it = listeners.begin(); it != listeners.end();) {
    if (it->first == this || it->second == this) it = listeners.erase(it); else ++it;
  }
}
bool QObject::connect(const QObject *sender, const char *, const char *)
{
  listeners[sender] = this;
  return true;
}
QObject *QObject::listener() const
{
  auto it = listeners.find(this);
  return it == listeners.end() ? nullptr : it->second;
}

// What moc would generate: each signal calls the slot connected to it.
void fskIdDecoder::callReceived(QString call)
{
  if (auto *p = dynamic_cast<syncProcessor *>(listener())) p->slotNewCall(call);
}
void visDecoder::visCodeWideDetected(int mode, uint at)
{
  if (sstvShim.ignoreVis) return;
  sstvShim.visMode = mode;
  if (auto *p = dynamic_cast<syncProcessor *>(listener())) p->slotVisCodeDetected(mode, at);
}
void visDecoder::visCodeNarrowDetected(int mode, uint at)
{
  if (sstvShim.ignoreVis) return;
  sstvShim.visMode = mode;
  if (auto *p = dynamic_cast<syncProcessor *>(listener())) p->slotVisCodeDetected(mode, at);
}
// QSSTV's rxWidget shows these; here they go to the page.
void syncProcessor::callReceived(QString call)
{
  if (!call.isEmpty()) sstvShim.call = call.toStdString();
}
void sstvRx::resetCall() { sstvShim.callReset = true; }

// ---------------------------------------------------------------- the dispatcher's events
void QApplication::postEvent(dispatcher *, QEvent *e)
{
  imageViewer *iv = rxWidgetPtr->getImageViewerPtr();
  if (auto *s = dynamic_cast<startImageRXEvent *>(e)) {
    iv->createImage(s->size, QColor(0, 0, 0));
    sstvShim.started = true;
    sstvShim.startedMode = rxSSTVParam.mode;
    sstvShim.lines = 0;
  } else if (auto *l = dynamic_cast<lineDisplayEvent *>(e)) {
    sstvShim.lines = (int)l->lines;
  } else if (auto *d = dynamic_cast<endImageSSTVRXEvent *>(e)) {
    if (d->mode == NOTVALID) {
      sstvShim.aborted++;
    } else {
      SstvPicture p;
      p.mode = d->mode;
      p.width = iv->w;
      p.height = iv->h;
      p.lines = sstvShim.lines;
      p.pixels = iv->pixels;
      sstvShim.done.push_back(std::move(p));
    }
  } else if (auto *q = dynamic_cast<displaySyncEvent *>(e)) {
    sstvShim.syncQuality = q->quality;
  } else if (auto *t = dynamic_cast<rxSSTVStatusEvent *>(e)) {
    sstvShim.status = t->text.toStdString();
  }
  if (e->done) *e->done = true;
  delete e;
}

// ---------------------------------------------------------------- the synthesizer
// QSSTV's synthesizer (dsp/synthes.cpp) writes 16-bit frames into the sound card's buffer; this one
// keeps its samples (the same phase-continuous sine table, synthes.h's nextSample) as floats.
// The timing is synthes.cpp's: sendTone carries the rounding of each tone's length into the next.
synthesizer *synthesPtr = nullptr;

synthesizer::synthesizer(double txSmpClock)
{
  txSamplingClock = txSmpClock;
  for (int i = 0; i < SINTABLEN; i++) sineTable[i] = sin(((double)i * M_PI * 2.) / SINTABLEN) * 8000.;
  for (int i = 0; i < TONEBUFLEN; i++) toneBuffer[i] = 0;
  oldAngle = 0.;
  adjust = 0.;
  pttToneCounter = 0;
}
synthesizer::~synthesizer() {}

void synthesizer::sendTone(double duration, double lowerFrequency, double upperFrequency, bool concat)
{
  if (upperFrequency != 0) { sendSweep(duration, lowerFrequency, upperFrequency); return; }
  if (!concat) adjust = 0.;
  unsigned int ns = (unsigned int)((duration + adjust) * txSamplingClock + 0.5);
  adjust += duration - ((double)ns) / txSamplingClock;
  sendSamples(ns, lowerFrequency);
}
void synthesizer::sendSamples(unsigned int numSamples, double frequency)
{
  for (unsigned int i = 0; i < numSamples; i++) sendSample(frequency);
}
void synthesizer::sendSweep(unsigned int duration, double lowerFrequency, double upperFrequency)
{
  unsigned int numSamples = duration * txSamplingClock;
  double deltaFreq = (upperFrequency - lowerFrequency) / numSamples;
  for (unsigned int i = 0; i < numSamples; i++) sendSample(lowerFrequency + deltaFreq * i);
}
void synthesizer::sendSilence(double duration)
{
  unsigned int ns = (uint)(duration * txSamplingClock + 0.5);
  for (unsigned int i = 0; i < ns; i++) write(0);
}
void synthesizer::sendSample(double freq)
{
  sample = nextSample(freq);
  write(sample);
}
void synthesizer::write(double s) { sstvTxOut.push_back((float)s); }

// ---------------------------------------------------------------- CW
// sstvtx.cpp's airtime estimate asks for the CW identifier's length; the page sends its own CW ID
// (transmit.js), so QSSTV's (sstv/cw.cpp) is not built and the modem always uses the FSK ID.
void initCW(QString) {}
float getCWDuration() { return 0; }
