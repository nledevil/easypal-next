#include "ftpfunctions.h"

#include "sinks.h"

static ftpFunctions* g_pending = nullptr;
static QString g_pendingDest;

ftpFunctions::ftpFunctions() {}
ftpFunctions::~ftpFunctions()
{
    if (g_pending == this) g_pending = nullptr;
}

void ftpFunctions::setupFtp(QString, QString host, int port, QString user, QString passwd, QString directory)
{
    host_ = host; port_ = port; user_ = user; passwd_ = passwd; directory_ = directory;
}

void ftpFunctions::downloadFile(QString source, QString destination, bool, bool)
{
    g_pending = this;
    g_pendingDest = destination;
    hamdrm::HybridRequest req{host_, port_, user_, passwd_, directory_, source, destination};
    if (!hamdrm::detail::requestHybridDownload(req)) finishPendingDownload(false, destination);
}

void ftpFunctions::finishPendingDownload(bool ok, const QString& localPath)
{
    if (!g_pending) return;
    ftpFunctions* f = g_pending;
    g_pending = nullptr;
    emit f->downloadDone(!ok, localPath.isEmpty() ? g_pendingDest : localPath);
}
