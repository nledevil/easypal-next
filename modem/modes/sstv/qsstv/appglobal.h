// Stand-in for QSSTV's appglobal.h: only the globals the SSTV modem uses (the dispatcher, the RX
// and TX widgets that own the pictures, the log). Defined in ../sstv_shim.cpp. See ../build.sh.
#ifndef APPGLOBAL_H
#define APPGLOBAL_H
#include "qglobal_shim.h"
#include "QString"
#include "QObject"
#include "QApplication"
#include "QDebug"
#include "logging.h"
#include "appdefs.h"

class rxWidget;
class txWidget;
class dispatcher;
class soundBase;
class waterfallText;

extern dispatcher *dispatcherPtr;
extern rxWidget *rxWidgetPtr;
extern txWidget *txWidgetPtr;
extern soundBase *soundIOPtr;
extern waterfallText *waterfallPtr;
#endif
