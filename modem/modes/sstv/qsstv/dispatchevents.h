// Stand-in for QSSTV's dispatchevents.h: the events QSSTV's SSTV receiver posts to its GUI, which
// ../sstv_shim.cpp receives instead (QApplication::postEvent). See ../build.sh.
#ifndef DISPATCHEVENTS_H
#define DISPATCHEVENTS_H
#include "QString"
#include "imageviewer.h"
#include "sstvparam.h"

class QEvent {
public:
  virtual ~QEvent() {}
  void waitFor(bool *d) { done = d; }
  bool *done = nullptr;
};
class displaySyncEvent : public QEvent {
public:
  explicit displaySyncEvent(int q) : quality(q) {}
  int quality;
};
class rxSSTVStatusEvent : public QEvent {
public:
  explicit rxSSTVStatusEvent(const QString &s) : text(s) {}
  QString text;
};
class startImageRXEvent : public QEvent {
public:
  explicit startImageRXEvent(QSize s) : size(s) {}
  QSize size;
};
class lineDisplayEvent : public QEvent {
public:
  explicit lineDisplayEvent(unsigned int n) : lines(n) {}
  unsigned int lines;
};
class endImageSSTVRXEvent : public QEvent {
public:
  explicit endImageSSTVRXEvent(esstvMode m) : mode(m) {}
  esstvMode mode;
};
#endif
