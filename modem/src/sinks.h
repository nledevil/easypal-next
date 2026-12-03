#pragma once
#include <QString>
#include <cstdint>
#include <functional>
#include <vector>
#include "hamdrm/modem.h"

namespace hamdrm::detail {
std::vector<int16_t>& txCapture();
void setReceiveCallbacks(std::function<void(const ReceivedFile&)> file,
                         std::function<void(const QString&)> status,
                         std::function<bool(const HybridRequest&)> hybrid,
                         std::function<void(const QByteArray&)> bsr);
bool requestHybridDownload(const HybridRequest& req);
}
