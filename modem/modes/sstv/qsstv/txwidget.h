// Stand-in for QSSTV's txWidget: it owns the picture to send. See ../build.sh.
#ifndef TXWIDGET_H
#define TXWIDGET_H
#include "imageviewer.h"
class txWidget {
public:
  imageViewer *getImageViewerPtr() { return &image; }
  imageViewer image;
};
#endif
