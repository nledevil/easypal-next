// Definitions for the QSSTV application globals that the modem code references.
#include <QString>

#include "dispatcher.h"
#include "logbook.h"
#include "synthes.h"

QString rxDRMImagesPath;
QString myCallsign = "N0CALL";
bool enableHybridRx = false;
bool enableHybridNotify = false;
int hybridFtpPort = 21;
QString hybridFtpRemoteHost;
QString hybridFtpRemoteDirectory;
QString hybridFtpLogin;
QString hybridFtpPassword;
QString hybridFtpHybridFilesDirectory = "HybridFiles1";

static dispatcher g_dispatcher;
static logBook g_logBook;
static synthesizer g_synth;
dispatcher* dispatcherPtr = &g_dispatcher;
logBook* logBookPtr = &g_logBook;
synthesizer* synthesPtr = &g_synth;

#include "soundbase.h"
QString hybridNotifyDir;
soundBase::edataSrc soundRoutingInput = soundBase::SNDINCARD;

#include <cstdio>
#include <cstring>
void hamdrmLog(const char* file, int line, const QString& msg, int level)
{
    static const bool on = qEnvironmentVariableIsSet("HAMDRM_DEBUG");
    if (!on) return;
    const char* base = std::strrchr(file, '/');
    std::fprintf(stderr, "[log %d] %s:%d %s\n", level, base ? base + 1 : file, line, qPrintable(msg));
}
