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

// MC110-N, MC140-N and MC180-N are not sent: QSSTV builds them as wide RGB modes (sstvtx.cpp,
// syncprocessor.cpp: modeRGB with narrow off), so its transmitter sends them with the wide tones
// and only the low 8 bits of their 24-bit VIS code, and its receiver doesn't give back the picture
// its transmitter sent (the colours come out of place). Received as QSSTV does.
bool sendable(int m) { return m >= 0 && m < NUMSSTVMODES && !(m >= MC110N && m <= MC180N); }

// MR175's VIS code. QSSTV's table (sstvparam.cpp) gives MR175 MR140's code, 0x4A23, so an MR175
// picture was taken for MR140. MMSSTV's MR175 is 0x4C23: the MMSSTV 16-bit codes as listed in
// "Image Communication on Short Waves" (the SSTV Handbook, M. Bruchanov OK2MNM, ch. 5, table of
// mode specifications: MR140 0x4a23, MR175 0x4c23), which also fits MMSSTV's MP175 0x2C23
// (the low byte 0x23 marks a 16-bit code). lookupVIS reads the same table, so the receiver now
// names it MR175 too.
void fixTable()
{
  static bool done = false;
  if (done) return;
  done = true;
  SSTVTable[MR175].VISCode = 0x4C23;
}

// AVT, sent by our own code: QSSTV's AVT transmitter can't be used. Its receiver (modeavt.cpp)
// waits after the VIS for AVT's digital header, which the transmitter doesn't send; and the
// transmitter's line (txSetupLine: green, blue, red) places each scan by the receiver's positions
// (red, then green, then blue, each a third of the line), so green takes two thirds of the line,
// blue the rest, and red none. This sends what QSSTV's receiver reads:
// - the leader and the 8-bit VIS code, as sstvTx::sendPreamble and sendVIS do;
// - the header: 32 words of 5.3108/32 s, each a 1900 Hz start bit and 16 bits (MSB first, 2300 Hz
//   a 1, 1500 Hz a 0), all of one bit time (a word / 17). A word's high byte holds its number (0
//   to 31) in its low 5 bits, and its low byte is the high byte inverted; the receiver checks the
//   two and starts the picture 31 - n words after word n ends, so it can join at any word. The
//   top 3 bits, which QSSTV's receiver doesn't read, are 0;
// - the picture: each line the red, green and blue scans, a third of the line each (the mode's
//   line time), 1500 to 2300 Hz, no sync pulses (AVT has none; the receiver times the lines from
//   the header, so there is no slant correction).
const double AVT_WORD = 5.3108 / 32, AVT_BIT = AVT_WORD / 17;
void sendAvt(int mode, const QRgb *pixels)
{
  static const double leader[][2] = { {0.1, 1900}, {0.1, 1500}, {0.1, 1900}, {0.1, 1500}, {0.1, 2300}, {0.1, 1500},
    {0.1, 2300}, {0.1, 1500}, {0.3, 1900}, {0.01, 1200}, {0.3, 1900} };
  for (auto &t : leader) synthesPtr->sendTone(t[0], t[1], 0, true);
  unsigned vis = SSTVTable[mode].VISCode;
  synthesPtr->sendTone(0.030, 1200, 0, true);
  for (int i = 0; i < 8; i++) synthesPtr->sendTone(0.030, (vis >> i) & 1 ? 1100 : 1300, 0, true);
  synthesPtr->sendTone(0.030, 1200, 0, true);
  for (unsigned n = 0; n < 32; n++) {
    unsigned code = (n << 8) | (~n & 0xFF);
    synthesPtr->sendTone(AVT_BIT, 1900., 0, true);
    for (int b = 15; b >= 0; b--) synthesPtr->sendTone(AVT_BIT, (code >> b) & 1 ? 2300. : 1500., 0, true);
  }
  const sSSTVParam &p = SSTVTable[mode];
  const int w = (int)p.numberOfPixels;
  const double line = getLineLength((esstvMode)mode, txClock), scan = line / 3;
  long long at = 0;
  for (unsigned y = 0; y < p.numberOfDataLines; y++)
    for (int c = 0; c < 3; c++)
      for (int x = 0; x < w; x++) {
        QRgb px = pixels[(size_t)y * w + x];
        int v = c == 0 ? qRed(px) : c == 1 ? qGreen(px) : qBlue(px);
        double f = 1500 + v * 800 / 255.;
        long long end = std::llround(y * line + c * scan + (x + 1) * scan / w);
        for (; at < end; at++) synthesPtr->sendSample(f);
      }
}

// Two of QSSTV's receivers place the picture a little late, so it comes out a few pixels to the
// left of what was sent (measured on QSSTV's own transmissions, with no noise):
// - AVT about 2.2 ms: modeavt.cpp finds the end of a header word's start bit 10 samples (at 12
//   kHz) after it and then adds 15 more, and AVT has no line syncs to put it right;
// - MP-N about 3.0 ms: the narrow modes' 1900 Hz sync pulses go through a filter of their own
//   (sstvRx's 1900 Hz detector), but the sync position gets the wide modes' correction for the
//   1200 Hz filter's delay (FILTERDELAYCORRECTION). QSSTV's narrow transmitter keeps the wide
//   modes' timing (modePD with the narrow tones), and the wide MP modes come out in place.
// The rows of such a picture are moved back right by that much (the first pixel repeated).
void rxShift(int mode, std::vector<uint32_t> &px, int w)
{
  if (w <= 0) return;
  const sSSTVParam &p = SSTVTable[mode < 0 || mode >= NUMSSTVMODES ? NUMSSTVMODES : mode];
  double line = p.numberOfDataLines ? p.imageTime / p.numberOfDataLines : 0, late, scan;
  if (mode >= AVT24 && mode <= AVT94) { late = 0.0022; scan = line / 3; }                   // R, G, B
  else if (mode >= MP73N && mode <= MP140N) { late = 0.0030; scan = (line - p.sync - p.bp) / 4; }   // Y, R-Y, B-Y, Y
  else return;
  int s = (int)std::lround(late / scan * w);
  for (size_t row = 0; row + w <= px.size(); row += w)
    for (int x = w - 1; x >= 0; x--) px[row + x] = px[row + std::max(0, x - s)];
}

}  // namespace

SstvCore::SstvCore()
{
  fixTable();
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
  fixTable();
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
  userMode_ = (int)m;
  if (m != sstvModeIndexRx || locked_) {
    locked_ = false;
    sstvModeIndexRx = m;
    reset();
  }
}

void SstvCore::reset()
{
  unlock();
  avtAt_ = -1;
  vis_.reset();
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
  int found = -1;
  if (!replaying_)
    for (int i = 0; i < DOWNSAMPLESIZE; i++) {
      int m = vis_.push(block[i]);
      if (m >= 0) found = m;
    }
  std::vector<short> tmp(block, block + DOWNSAMPLESIZE);
  down->downSample4(tmp.data());
  rx->run(down->filteredDataPtr(), down->getVolumePtr());
  const size_t KEEP = (size_t)(40.0 * BASESAMPLERATE / DOWNSAMPLESIZE);   // 40 s
  history_.emplace_back(block, block + DOWNSAMPLESIZE);
  if (history_.size() > KEEP) history_.erase(history_.begin());
  fed_++;
  watchVis();
  if (replaying_) return;
  watchAvt();
  if (found < 0) return;
  // A VIS found by VisFinder (see sstv_core.h). In auto, an MP-N or AVT mode holds the receiver to
  // that mode (as QSSTV's slotVisCodeDetected does for a wide VIS in its range) until a picture
  // starts; watchVis lets go if none does. MC-N is only reported (see sendable()).
  if (found >= AVT24 && found <= AVT94 && !rx->isBusy()) { avtAt_ = fed_; avtMode_ = found; avtAborted_ = sstvShim.aborted; }
  if ((found >= MP73N && found <= MP140N) || (found >= AVT24 && found <= AVT94))
    lockTo(found, 2);   // from the audio of the VIS's end on: this block and the one before
  watchAvt();
  sstvShim.visMode = found;
}

// QSSTV's AVT receiver (modeavt.cpp) gives up the picture on the first word of the header it
// can't read (a start bit not 9 to 11 ms long), and waits for the header for ever if it hears
// none. So while the header lasts, a picture given up is started again from the audio of the
// last block (the next words; not counted as a picture given up), and once it is over with no
// picture, the receiver is reset.
void SstvCore::watchAvt()
{
  if (avtAt_ < 0) return;
  if (rx->isBusy() && sstvShim.lines > 0) { avtAt_ = -1; return; }   // the picture is under way
  double since = (fed_ - avtAt_) * (double)DOWNSAMPLESIZE / BASESAMPLERATE;
  if (since > 32 * AVT_WORD + 1) {
    avtAt_ = -1;
    if (rx->isBusy()) { rx->init(); down->init(); }
    return;
  }
  if (!rx->isBusy()) {
    sstvShim.aborted = avtAborted_;
    lockTo(avtMode_, 1);
  }
}

// In auto (or with the mode set to it), hold QSSTV's receiver to `mode` (as if it had been
// chosen) and give it the last `blocks` blocks again; watchVis lets go when the picture starts, or
// if none does. For AVT the receiver is also told of the VIS (it starts an AVT picture only on
// one), and looks for AVT's header from there.
void SstvCore::lockTo(int mode, size_t blocks)
{
  if ((userMode_ != 0 && userMode_ != mode + 1) || rx->isBusy()) return;
  if (locked_ && (int)sstvModeIndexRx != mode + 1) return;
  if (userMode_ == 0) {
    sstvModeIndexRx = (esstvMode)(mode + 1);
    locked_ = true;
  }
  visAt_ = fed_;
  visMode_ = mode;
  replay(blocks, mode >= AVT24 && mode <= AVT94 ? mode : -1);
}

// Start QSSTV's receiver again and give it the last `blocks` blocks heard (having told it of an
// AVT VIS first, if avtVis is one).
void SstvCore::replay(size_t blocks, int avtVis)
{
  size_t from = history_.size() > blocks ? history_.size() - blocks : 0;
  std::vector<std::vector<int16_t>> again(history_.begin() + from, history_.end());
  rx->init();
  down->init();
  history_.clear();
  if (avtVis >= 0) {
    // sstvRx::process starts an AVT picture at the sync processor's syncPosition, which nothing
    // sets for AVT (no syncs): left from an earlier picture, it is past the start of the replay.
    // 0 makes it the start of the replay; AVT's header is looked for from there.
    rx->syncWideProc.syncPosition = 0;
    rx->syncWideProc.slotVisCodeDetected(avtVis, 0);
  }
  bool was = replaying_;
  replaying_ = true;
  for (auto &b : again) feed(b.data());
  replaying_ = was;
}

// Back to the mode configured after a narrow VIS's hold. QSSTV reads it when it next looks for a
// picture (syncProcessor::init), so a picture under way goes on in the mode it was found in.
void SstvCore::unlock()
{
  if (!locked_) return;
  locked_ = false;
  sstvModeIndexRx = (esstvMode)userMode_;
}

// See sstv_core.h: a VIS code with no picture after it.
void SstvCore::watchVis()
{
  if (sstvShim.ignoreVis) return;
  if (sstvShim.visMode >= 0 && visAt_ < 0 && !rx->isBusy()) { visAt_ = fed_; visMode_ = sstvShim.visMode; }
  if (visAt_ < 0) return;
  if (rx->isBusy()) { visAt_ = -1; unlock(); return; }
  // QSSTV takes a mode after 3 lines that match it (4 sync pulses); allow 8 lines, at least 3 s.
  double line = SSTVTable[visMode_].imageTime / SSTVTable[visMode_].numberOfDataLines;
  double wait = std::max(3.0, 8 * line);
  if ((fed_ - visAt_) * (double)DOWNSAMPLESIZE / BASESAMPLERATE < wait) return;
  size_t blocks = (size_t)(fed_ - visAt_ + 2);
  visAt_ = -1;
  unlock();
  sstvShim.ignoreVis = true;
  replay(blocks);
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
    rxShift(sstvShim.startedMode, r.rows, iv->w);
  }
  iv->clearDirty();
  r.done = std::move(sstvShim.done);
  for (auto &p : r.done) {
    for (auto &c : p.pixels) c = toRgba(c);
    rxShift(p.mode, p.pixels, p.width);
  }
  r.aborted = sstvShim.aborted;
  r.call = sstvShim.call;
  r.vis = sstvShim.visMode;
  r.quality = sstvShim.syncQuality;
  sstvShim.started = false;
  sstvShim.done.clear();
  sstvShim.aborted = 0;
  avtAborted_ = 0;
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
  if (mode >= AVT24 && mode <= AVT94) {
    sendAvt(mode, iv->getScanLineAddress(0));
  } else {
    tx->init();
    tx->applyTemplate(QString(), false, iv);   // sets up the mode: sstvTx::create(sstvModeIndexTx, txClock)
    tx->sendImage(iv);
  }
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
  double t;
  if (mode == FAX480) {
    t = 1220 * 2 * 0.00205;   // FAX480's phasing in place of leader and VIS (sstvTx::sendImage)
  } else {
    t = 1.41;   // leader (sstvTx::sendPreamble)
    t += ((p.VISCode & 0xFF) == 0x23 ? 18 : 10) * 0.03;   // VIS, as sstvTx::calcTxTime counts it
    if (mode >= STARTNARROW && mode <= ENDNARROW) t += 0.3 + 0.1 + 0.022 * 25 - 10 * 0.03;
  }
  if (mode >= AVT24 && mode <= AVT94) t += 32 * AVT_WORD;   // sendAvtHeader
  t += p.imageTime;
  if (!call.empty()) t += 0.522 + (call.size() + 3) * 0.022 * 6;   // FSK ID (sstvTx::FSKIDTime)
  return t;
}

// ---------------------------------------------------------------- VisFinder (sstv_core.h)
static const double visTones[VisFinder::TONES] = { 1100, 1200, 1300, 1900, 2100 };
enum { T1100, T1200, T1300, T1900, T2100 };

VisFinder::VisFinder()
{
  for (int k = 0; k < TONES; k++) step[k] = std::polar(1.0, 2 * M_PI * visTones[k] / BASESAMPLERATE);
  reset();
}

void VisFinder::reset()
{
  for (int k = 0; k < TONES; k++) {
    lo[k] = 1;
    acc[k] = 0;
    for (int i = 0; i < RING; i++) ring[k][i] = 0;
  }
  n = 0;
  ms = holdUntil = 0;
}

int VisFinder::push(double x)
{
  for (int k = 0; k < TONES; k++) {
    acc[k] += x * std::conj(lo[k]);
    lo[k] *= step[k];
  }
  if (++n < MS) return -1;
  n = 0;
  for (int k = 0; k < TONES; k++) {
    lo[k] /= std::abs(lo[k]);
    ring[k][ms % RING] = acc[k];
    acc[k] = 0;
  }
  int m = -1;
  if (ms >= holdUntil && ms >= 1000) {
    m = narrow(ms);
    if (m < 0) m = avt(ms);
    if (m >= 0) holdUntil = ms + 600;
  }
  ms++;
  return m;
}

// The power at one tone over the `len` milliseconds ending with `end` (the local oscillators run
// on from one millisecond to the next, so the sums add up as one longer one).
double VisFinder::power(int tone, long long end, int len) const
{
  std::complex<double> s = 0;
  for (int k = 0; k < len; k++) s += ring[tone][(end - k) % RING];
  return std::norm(s);
}

// A narrow VIS ending with millisecond t? Each 22 ms bit is judged on its middle 16 ms, so the
// code is found within a few milliseconds of its end.
int VisFinder::narrow(long long t)
{
  const int B = 22, W = 16, E = 3;
  const long long bits0 = t - 24 * B;   // the start bit's last millisecond
  if (!louder(T1900, T2100, bits0 - E, W, 1)) return -1;
  for (int k = 0; k < 4; k++) if (!louder(T2100, T1900, bits0 - B - 5 - 22 * k, W, 2)) return -1;   // 100 ms of 2100 Hz
  for (int k = 0; k < 8; k++) if (!louder(T1900, T2100, bits0 - B - 100 - 5 - 22 * k, W, 2)) return -1;   // 1900 Hz before
  unsigned c = 0;
  for (int i = 0; i < 24; i++) if (louder(T1900, T2100, bits0 + (i + 1) * B - E, W, 1)) c |= 1u << i;
  if ((c & 0xFFF) != 0x56D) return -1;
  if ((((c >> 12) & 0x3F) ^ 0x15) != ((c >> 18) & 0x3F)) return -1;
  esstvMode m = lookupVIS(c);
  return m >= STARTNARROW && m <= ENDNARROW ? (int)m : -1;
}

// An AVT VIS ending with millisecond t (its stop bit's last)?
int VisFinder::avt(long long t)
{
  // Each tone must stand clear of the others near it (the receiver's own VIS decoder only looks
  // at the frequency, and lines of a picture are full of 1100-1300 Hz and 1900 Hz).
  const int B = 30, W = 24, E = 3;
  auto clear = [&](int tone, long long end, int len) {
    double p = power(tone, end, len);
    for (int k = 0; k < TONES; k++) if (k != tone && p <= 3 * power(k, end, len)) return false;
    return true;
  };
  if (!clear(T1200, t - E, W) || !clear(T1200, t - 9 * B - E, W)) return -1;   // stop and start bits
  for (int k = 0; k < 8; k++) if (!clear(T1900, t - 10 * B - 5 - 22 * k, 16)) return -1;   // 1900 Hz before
  unsigned c = 0;
  for (int i = 0; i < 8; i++) {
    long long end = t - (8 - i) * B - E;
    if (clear(T1100, end, W)) c |= 1u << i;
    else if (!clear(T1300, end, W)) return -1;
  }
  for (int m = AVT24; m <= AVT94; m++) if (SSTVTable[m].VISCode == c) return m;
  return -1;
}
