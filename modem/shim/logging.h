#pragma once
#include <QDebug>
#include <QString>
#include "loggingparams.h"
class logFile;
// QSSTV log calls print to stderr when HAMDRM_DEBUG is set.
void hamdrmLog(const char* file, int line, const QString& msg, int level);
#define addToLog(x, y) hamdrmLog(__FILE__, __LINE__, (x), (y))
#define errorOut() qDebug()
