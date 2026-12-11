#pragma once
// Where QSSTV saves a received file: it joins the name from the air to the receive directory as
// rxDRMImagesPath + "/" + name (sourcedecoder.cpp, reedsolomoncoder.cpp), so a name such as
// "../x" would point outside it. Those two files are compiled with HAMDRM_SAFE_RX_JOIN, which
// makes configparams.h define rxDRMImagesPath as RxDir{} for them: RxDir{} + "/" + name then
// calls operator+ below, which joins the real directory with hamdrm::safeFileName(name).
// Any other use of rxDRMImagesPath in those files fails to compile, rather than slipping by.
#include <QString>

namespace hamdrm::detail {
struct RxDirSep { const char* sep; };
struct RxDir {};
inline RxDirSep operator+(RxDir, const char* sep) { return {sep}; }
QString operator+(RxDirSep dir, const QString& name);   // modem.cpp
}
