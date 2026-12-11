#pragma once
#include <QString>
#include "appglobal.h"
// Only the settings the modem itself reads. Defined in src/globals.cpp.
extern QString rxDRMImagesPath;
#ifdef HAMDRM_SAFE_RX_JOIN
#include "rxpath.h"
#define rxDRMImagesPath (::hamdrm::detail::RxDir{})   // see rxpath.h
#endif
extern QString myCallsign;
extern bool enableHybridRx;
extern bool enableHybridNotify;
extern int hybridFtpPort;
extern QString hybridFtpRemoteHost;
extern QString hybridFtpRemoteDirectory;
extern QString hybridFtpLogin;
extern QString hybridFtpPassword;
extern QString hybridFtpHybridFilesDirectory;
#include "soundbase.h"
extern QString hybridNotifyDir;
extern soundBase::edataSrc soundRoutingInput;
