#pragma once
// QSSTV's supportfunctions.h is mostly Qt Widgets helpers the modem never calls.
// Only the timing helper is kept.
#include <QElapsedTimer>
class timingAnalyser {
public:
    void start() { tm.start(); }
    unsigned long result() { return static_cast<unsigned long>(tm.nsecsElapsed() / 1000); }
private:
    QElapsedTimer tm;
};
