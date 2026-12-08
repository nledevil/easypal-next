// Stand-in for QSSTV's rxWidget: it owns the picture being received. See ../build.sh.
#ifndef RXWIDGET_H
#define RXWIDGET_H
#include "imageviewer.h"
class rxWidget {
public:
  imageViewer *getImageViewerPtr() { return &image; }
  imageViewer image;
};
#endif
