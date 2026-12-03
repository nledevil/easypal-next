#pragma once
#include <QObject>
#include "dispatchevents.h"
// Receives the events QSSTV's modem posts. Implemented in src/sinks.cpp.
class dispatcher : public QObject {
public:
    void customEvent(QEvent* e) override;
};
