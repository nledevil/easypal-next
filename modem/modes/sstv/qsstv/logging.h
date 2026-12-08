// Stand-in for QSSTV's logging.h: its debug log is dropped (addToLog's arguments are not even
// evaluated). See ../build.sh.
#ifndef LOGGING_H
#define LOGGING_H
#include "QString"
#define addToLog(...) ((void)0)
class logFile {
public:
  template <class T> void addToAux(const T &) {}
};
extern logFile *logFilePtr;
#endif
