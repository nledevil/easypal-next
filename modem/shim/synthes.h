#pragma once
#include <QtGlobal>
// TX sample sink; QSSTV's CSoundOut calls writeBuffer with interleaved stereo int16 frames.
class synthesizer {
public:
    void writeBuffer(quint32* buffer, int len);
};
extern synthesizer* synthesPtr;
