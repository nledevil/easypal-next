#include "ftpfunctions.h"

#include <map>

#include "sinks.h"

namespace {
// Downloads the app has been asked for and not yet finished, by id (oldest first).
struct PendingDownload {
    ftpFunctions* owner;
    QString destination;
};
std::map<unsigned, PendingDownload> g_pending;
unsigned g_nextId = 1;
}  // namespace

ftpFunctions::ftpFunctions() {}
ftpFunctions::~ftpFunctions()
{
    for (auto it = g_pending.begin(); it != g_pending.end();) {
        if (it->second.owner == this) it = g_pending.erase(it);
        else ++it;
    }
}

void ftpFunctions::setupFtp(QString, QString host, int port, QString user, QString passwd, QString directory)
{
    host_ = host; port_ = port; user_ = user; passwd_ = passwd; directory_ = directory;
}

void ftpFunctions::downloadFile(QString source, QString destination, bool, bool)
{
    const unsigned id = g_nextId++;
    if (g_nextId == 0) g_nextId = 1;   // 0 means "none"
    g_pending[id] = {this, destination};
    hamdrm::HybridRequest req;
    req.host = host_;
    req.port = port_;
    req.user = user_;
    req.password = passwd_;
    req.directory = directory_;
    req.remoteName = source;
    req.localPath = destination;
    req.id = id;
    if (!hamdrm::detail::requestHybridDownload(req)) finishPendingDownload(id, false);
}

bool ftpFunctions::finishPendingDownload(unsigned id, bool ok)
{
    const auto it = g_pending.find(id);
    if (it == g_pending.end()) return false;
    const PendingDownload p = it->second;
    g_pending.erase(it);
    emit p.owner->downloadDone(!ok, p.destination);
    return true;
}

unsigned ftpFunctions::oldestPendingDownload()
{
    return g_pending.empty() ? 0 : g_pending.begin()->first;
}
