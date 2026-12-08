// Stand-in for the bits of Qt's qglobal.h that QSSTV's SSTV code uses: the fixed-size integer
// types, Q_UNUSED and the moc keywords. Part of EasyPal Next's plain-emcc (no Qt) build of QSSTV's
// SSTV modem; see ../build.sh.
#ifndef SSTV_QGLOBAL_SHIM_H
#define SSTV_QGLOBAL_SHIM_H
#include <stdint.h>
#include <unistd.h>
#include <math.h>

typedef uint8_t quint8;
typedef int16_t qint16;
typedef uint16_t quint16;
typedef int32_t qint32;
typedef uint32_t quint32;
typedef int64_t qint64;
typedef uint64_t quint64;
typedef unsigned int uint;
typedef unsigned long ulong;

#define Q_UNUSED(x) (void)(x);
// No moc: signals are ordinary member functions, defined by hand in sstv_shim.cpp.
#define Q_OBJECT
#define signals public
#define slots
#define emit
#define SIGNAL(a) "2" #a
#define SLOT(a) "1" #a

#ifndef QT_NO_DEBUG
#define QT_NO_DEBUG
#endif
#endif
