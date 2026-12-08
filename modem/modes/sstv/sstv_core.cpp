// See sstv_core.h.
#include "sstv_core.h"
#include <algorithm>
#include "appglobal.h"
#include "configparams.h"
#include "rxwidget.h"
#include "txwidget.h"
#include "sstvparam.h"
#include "sstvrx.h"
#include "sstvtx.h"
#include "synthes.h"
#include "downsamplefilter.h"
#include <cmath>
#include <cctype>
#include <algorithm>

namespace {

sstvRx *rx = nullptr;
sstvTx *tx = nullptr;
downsampleFilter *down = nullptr;

// QRgb 0xAARRGGBB -> RGBA bytes, packed little-endian (R in the low byte).
inline uint32_t toRgba(uint32_t c) { return 0xff000000u | ((c & 0xff) << 16) | (c & 0xff00) | ((c >> 16) & 0xff); }

// The FSK ID after a picture: QSSTV's txFunctions::sendFSKID and sendFSKChar (by DL3YAP), from
// mainwidgets/txfunctions.cpp, which is QSSTV's GUI and not built here.
void sendFSKChar(int idChar)
{
  for (int i = 0; i < 6; i++) {
    int bit = idChar & 0x01;
    idChar >>= 1;
    synthesPtr->sendTone(0.022, bit ? 1900. : 2100., 0, true);
  }
}
void sendFSKID(const std::string &call)
{
  if (call.empty()) return;
  synthesPtr->sendTone(0.3, 1500., 0, false);
  synthesPtr->sendTone(0.1, 2100., 0, true);
  synthesPtr->sendTone(0.022, 1900., 0, true);
  sendFSKChar(0x2A);
  int checksum = 0;
  for (size_t i = 0; i < call.size(); i++) {
    int c = toupper((unsigned char)call[i]) - 0x20;
    checksum ^= c;
    sendFSKChar(c);
  }
  sendFSKChar(0x01);
  sendFSKChar(checksum & 0x3F);
  synthesPtr->sendTone(0.1, 1900., 0, true);
}

bool sendable(int m) { return m >= 0 && m < NUMSSTVMODES && m != FAX480 && !(m >= AVT24 && m <= AVT94); }

}  // namespace

SstvCore::SstvCore()
{
  rxClock = txClock = BASESAMPLERATE;
  autoSlantAdjust = true;
  autoSave = true;
  sensitivity = 1;
  minCompletion = 25;
  sstvModeIndexRx = (esstvMode)0;   // 0: auto (QSSTV keeps mode + 1 here)
  if (!synthesPtr) synthesPtr = new synthesizer(txClock);
  if (!down) down = new downsampleFilter(DOWNSAMPLESIZE, true);
  if (!rx) rx = new sstvRx;
  if (!tx) tx = new sstvTx;
  rx->init();
  down->init();
}

SstvCore::~SstvCore() {}

std::vector<SstvModeInfo> SstvCore::modes()
{
  std::vector<SstvModeInfo> out;
  for (int i = 0; i < NUMSSTVMODES; i++) {
    const sSSTVParam &p = SSTVTable[i];
    out.push_back({ i, p.name.toStdString(), p.shortName.toStdString(), p.imageTime, (int)p.numberOfPixels,
      (int)p.numberOfDisplayLines, (unsigned)p.VISCode, i >= STARTNARROW && i <= ENDNARROW });
  }
  return out;
}

void SstvCore::configure(int sens, bool autoSlant, int minComp, int mode)
{
  sensitivity = std::max(0, std::min(3, sens));
  autoSlantAdjust = autoSlant;
  minCompletion = std::max(0, std::min(100, minComp));
  esstvMode m = (mode >= 0 && mode < NUMSSTVMODES) ? (esstvMode)(mode + 1) : (esstvMode)0;
  if (m != sstvModeIndexRx) {
    sstvModeIndexRx = m;
    reset();
  }
}

void SstvCore::reset()
{
  rx->init();
  down->init();
  pending_.clear();
  history_.clear();
  visAt_ = -1;
  sstvShim = SstvShimState();
}

// One block of QSSTV's sound input (DOWNSAMPLESIZE samples at 48 kHz) through its down-sampler
// to the receiver, as soundBase::capture and rxFunctions::run do.
void SstvCore::feed(const int16_t *block)
{
  std::vector<short> tmp(block, block + DOWNSAMPLESIZE);
  down->downSample4(tmp.data());
  rx->run(down->filteredDataPtr(), down->getVolumePtr());
  const size_t KEEP = (size_t)(40.0 * BASESAMPLERATE / DOWNSAMPLESIZE);   // 40 s
  history_.emplace_back(block, block + DOWNSAMPLESIZE);
  if (history_.size() > KEEP) history_.erase(history_.begin());
  fed_++;
  watchVis();
}

// See sstv_core.h: a VIS code with no picture after it.
void SstvCore::watchVis()
{
  if (sstvShim.ignoreVis) return;
  if (sstvShim.visMode >= 0 && visAt_ < 0 && !rx->isBusy()) { visAt_ = fed_; visMode_ = sstvShim.visMode; }
  if (visAt_ < 0) return;
  if (rx->isBusy()) { visAt_ = -1; return; }
  // QSSTV takes a mode after 3 lines that match it (4 sync pulses); allow 8 lines, at least 3 s.
  double line = SSTVTable[visMode_].imageTime / SSTVTable[visMode_].numberOfDataLines;
  double wait = std::max(3.0, 8 * line);
  if ((fed_ - visAt_) * (double)DOWNSAMPLESIZE / BASESAMPLERATE < wait) return;
  long long from = std::max(0LL, (long long)history_.size() - (fed_ - visAt_) - 2);
  std::vector<std::vector<int16_t>> again(history_.begin() + from, history_.end());
  visAt_ = -1;
  rx->init();
  down->init();
  history_.clear();
  sstvShim.ignoreVis = true;
  for (auto &b : again) feed(b.data());
  sstvShim.ignoreVis = false;
}

SstvRxResult SstvCore::push(const float *x, size_t n)
{
  SstvRxResult r;
  // A slow AGC: the RMS over about a second sets the gain so the signal sits where QSSTV's
  // sound input usually is (as loud as its own transmitter: a sine of peak 8000).
  const double TARGET = 8000 / std::sqrt(2.0), MAXGAIN = 3000;
  double sum = 0;
  for (size_t i = 0; i < n; i++) sum += (double)x[i] * x[i];
  if (n) {
    double rms = std::sqrt(sum / n);
    double a = std::min(1.0, (double)n / 48000);
    if (!agcSet_) { agcRms_ = rms; levelRms_ = rms; agcSet_ = true; }
    else { agcRms_ += a * (rms - agcRms_); levelRms_ += std::min(1.0, 4 * a) * (rms - levelRms_); }
    gain_ = agcRms_ > TARGET / MAXGAIN / 32768 ? TARGET / 32768 / agcRms_ : MAXGAIN;
  }
  r.level = levelRms_ > 0 ? 20 * std::log10(levelRms_) : -200;
  for (size_t i = 0; i < n; i++) {
    double v = x[i] * 32768.0 * gain_;
    pending_.push_back((int16_t)std::max(-32767.0, std::min(32767.0, std::round(v))));
    if (pending_.size() == DOWNSAMPLESIZE) { feed(pending_.data()); pending_.clear(); }
  }

  imageViewer *iv = rxWidgetPtr->getImageViewerPtr();
  r.busy = rx->isBusy();
  r.started = sstvShim.started;
  if (sstvShim.started || r.busy) {
    r.mode = sstvShim.startedMode;
    r.width = iv->w;
    r.height = iv->h;
    r.lines = sstvShim.lines;
  }
  if (iv->dirtyTo >= iv->dirtyFrom && iv->w > 0) {
    r.rowsFrom = iv->dirtyFrom;
    r.rowsTo = iv->dirtyTo;
    r.rows.resize((size_t)(r.rowsTo - r.rowsFrom + 1) * iv->w);
    const uint32_t *src = &iv->pixels[(size_t)r.rowsFrom * iv->w];
    for (size_t i = 0; i < r.rows.size(); i++) r.rows[i] = toRgba(src[i]);
  }
  iv->clearDirty();
  r.done = std::move(sstvShim.done);
  for (auto &p : r.done) for (auto &c : p.pixels) c = toRgba(c);
  r.aborted = sstvShim.aborted;
  r.call = sstvShim.call;
  r.vis = sstvShim.visMode;
  r.quality = sstvShim.syncQuality;
  sstvShim.started = false;
  sstvShim.done.clear();
  sstvShim.aborted = 0;
  sstvShim.call.clear();
  sstvShim.callReset = false;
  sstvShim.visMode = -1;
  return r;
}

std::vector<float> SstvCore::encode(int mode, const uint8_t *rgba, int width, int height, const std::string &call, double peak)
{
  if (!sendable(mode)) return {};
  const sSSTVParam &p = SSTVTable[mode];
  int w = (int)p.numberOfPixels, h = (int)p.numberOfDisplayLines;
  imageViewer *iv = txWidgetPtr->getImageViewerPtr();
  iv->createImage(QSize(w, h), QColor(0, 0, 0));
  // Nearest pixel, if the page sent another size.
  for (int y = 0; y < h; y++) {
    QRgb *line = iv->getScanLineAddress(y);
    int sy = height > 0 ? std::min(height - 1, y * height / h) : 0;
    for (int xx = 0; xx < w; xx++) {
      int sx = width > 0 ? std::min(width - 1, xx * width / w) : 0;
      const uint8_t *s = rgba && width > 0 && height > 0 ? rgba + ((size_t)sy * width + sx) * 4 : nullptr;
      line[xx] = s ? qRgb(s[0], s[1], s[2]) : qRgb(128, 128, 128);
    }
  }
  iv->setValidImage(true);

  sstvModeIndexTx = (esstvMode)mode;
  sstvTxOut.clear();
  delete synthesPtr;
  synthesPtr = new synthesizer(txClock);
  tx->init();
  tx->applyTemplate(QString(), false, iv);   // sets up the mode: sstvTx::create(sstvModeIndexTx, txClock)
  tx->sendImage(iv);
  sendFSKID(call);
  std::vector<float> out;
  out.swap(sstvTxOut);
  float k = (float)(peak / 8000.0);
  for (auto &s : out) s *= k;
  return out;
}

double SstvCore::airtime(int mode, const std::string &call)
{
  if (!sendable(mode)) return 0;
  const sSSTVParam &p = SSTVTable[mode];
  double t = 1.41;   // leader (sstvTx::sendPreamble)
  t += ((p.VISCode & 0xFF) == 0x23 ? 18 : 10) * 0.03;   // VIS, as sstvTx::calcTxTime counts it
  if (mode >= STARTNARROW && mode <= ENDNARROW) t += 0.3 + 0.1 + 0.022 * 25 - 10 * 0.03;
  t += p.imageTime;
  if (!call.empty()) t += 0.522 + (call.size() + 3) * 0.022 * 6;   // FSK ID (sstvTx::FSKIDTime)
  return t;
}
