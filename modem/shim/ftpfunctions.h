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

    // Called by hamdrm::Receiver when the app has finished (or failed) the download.
    static void finishPendingDownload(bool ok, const QString& localPath);

signals:
    void downloadDone(bool err, QString filename);

private:
    QString host_, user_, passwd_, directory_;
    int port_ = 21;
};
