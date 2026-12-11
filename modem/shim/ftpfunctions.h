#pragma once
// Replaces QSSTV's FTP helper (Qt Network + QMessageBox). Hybrid-mode downloads are
// handed to the app through hamdrm::Receiver::onHybridRequest instead, so the browser
// can fetch through a relay and the desktop app over real FTP.
#include <QByteArray>
#include <QObject>
#include <QString>

class ftpFunctions : public QObject {
    Q_OBJECT
public:
    ftpFunctions();
    ~ftpFunctions() override;
    void setupFtp(QString name, QString host, int port, QString user, QString passwd, QString directory);
    void downloadFile(QString source, QString destination, bool wait, bool closeWhenDone);
    void uploadData(QByteArray, QString, bool, bool) {}
    void mremove(QString, bool, bool) {}
    void changePath(QString, bool) {}
    void changeThreadName(QString) {}
    void disconnectFtp() {}
    // sourceDecoder::slotDownloadDone calls ff->disconnect() after each hybrid download, meaning
    // the FTP connection. That reached QObject::disconnect(), which dropped every connection of
    // ff, downloadDone -> slotDownloadDone included: no later hybrid download was ever delivered.
    // This hides it (and QObject's other disconnect overloads, which nothing calls through ff).
    void disconnect() {}

    // Each download gets an id (HybridRequest::id): a second announcement can arrive while the
    // first download is still running. hamdrm::Receiver calls this when the app has finished (or
    // failed) download id; it tells the ftpFunctions that started it, with that download's path.
    // False if id is not an open download.
    static bool finishPendingDownload(unsigned id, bool ok);
    static unsigned oldestPendingDownload();   // 0 if none

signals:
    void downloadDone(bool err, QString filename);

private:
    QString host_, user_, passwd_, directory_;
    int port_ = 21;
};
