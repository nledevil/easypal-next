// Stand-in for QSSTV's imageViewer: a plain 32-bit picture (QRgb, 0xAARRGGBB) the modes read
// (transmit) and write (receive) a line at a time. The receiver's notes which lines were written
// since the last look, so the page gets only those. See ../build.sh.
#ifndef IMAGEVIEWER_H
#define IMAGEVIEWER_H
#include "QString"
#include <vector>

typedef unsigned int QRgb;
inline QRgb qRgb(int r, int g, int b) { return 0xff000000u | ((r & 0xffu) << 16) | ((g & 0xffu) << 8) | (b & 0xffu); }
inline int qRed(QRgb c) { return (c >> 16) & 0xff; }
inline int qGreen(QRgb c) { return (c >> 8) & 0xff; }
inline int qBlue(QRgb c) { return c & 0xff; }
inline int qGray(QRgb c) { return (qRed(c) * 11 + qGreen(c) * 16 + qBlue(c) * 5) / 32; }   // Qt's formula

struct QSize {
  QSize(int w = 0, int h = 0) : wd(w), ht(h) {}
  int width() const { return wd; }
  int height() const { return ht; }
  int wd, ht;
};
struct QColor {
  QColor(int r = 0, int g = 0, int b = 0) : rgb(qRgb(r, g, b)) {}
  QRgb rgb;
};

class imageViewer {
public:
  void createImage(QSize s, QColor fill, bool = false)
  {
    w = s.width(); h = s.height();
    pixels.assign((size_t)w * h, fill.rgb);
    scratch.assign((size_t)(w > 0 ? w : 1), fill.rgb);
    valid = w > 0 && h > 0;
    clearDirty();
  }
  // Out-of-range lines go to a scratch line rather than outside the picture.
  QRgb *getScanLineAddress(int line)
  {
    if (line < 0 || line >= h) return scratch.data();
    if (line < dirtyFrom) dirtyFrom = line;
    if (line > dirtyTo) dirtyTo = line;
    return &pixels[(size_t)line * w];
  }
  bool hasValidImage() const { return valid; }
  void setValidImage(bool v) { valid = v; }
  void setParam(QString, bool, int, int) {}
  void clear() {}
  void displayImage() {}
  void clearDirty() { dirtyFrom = 1 << 30; dirtyTo = -1; }

  int w = 0, h = 0;
  std::vector<QRgb> pixels;
  std::vector<QRgb> scratch;
  bool valid = false;
  int dirtyFrom = 1 << 30, dirtyTo = -1;
};
#endif
