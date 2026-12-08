// Stand-in for QSSTV's utils/buffermanag.h: the same ring buffer (power-of-two size, read pointer
// that can be rewound) without QMutex, as the modem runs on one thread.
//
// One change: QSSTV sizes every buffer of the SSTV receiver 2^22 entries (349 s at 12 kHz). That is
// 136 MB with its four double-precision buffers, too much for a Web Worker. Only the demodulated
// video (quint16, 8 MB) is rewound to a picture's start (slant correction re-reads the picture so
// far), so it keeps 2^22. The others (sync and input volume, 8 bytes an entry) are only rewound by
// a few lines after a lost sync, so they keep 2^20 (87 s). See ../build.sh.
#ifndef BUFFERMANAG_H
#define BUFFERMANAG_H
#include <string.h>

template <class T, unsigned int N> class buffer
{
  static const unsigned int B = (sizeof(T) > 2 && N > 20) ? 20 : N;
  static const unsigned int MASK = (1u << B) - 1;
public:
  buffer() { memblock = new T[1u << B](); reset(); }
  ~buffer() { delete [] memblock; }
  buffer(const buffer &) = delete;
  buffer &operator=(const buffer &) = delete;

  unsigned int count() { return (writeIndex - readIndex) & MASK; }
  unsigned int spaceLeft() { return (1u << B) - count() - 1; }
  unsigned int getBufferSize() { return 1u << B; }
  bool get(T &v)
  {
    if (writeIndex == readIndex) return false;
    v = memblock[readIndex++];
    readIndex &= MASK;
    return true;
  }
  bool put(T v)
  {
    if (((writeIndex + 1) & MASK) == readIndex) return false;
    memblock[writeIndex++] = v;
    writeIndex &= MASK;
    return true;
  }
  void putNoCheck(T *cp, unsigned int len)   // no boundary check, as QSSTV's (len divides the size)
  {
    memcpy(&memblock[writeIndex], cp, len * sizeof(T));
    writeIndex += len;
    writeIndex &= MASK;
  }
  void reset() { readIndex = 0; writeIndex = 0; }
  T *readPointer() { return &memblock[readIndex]; }
  T *writePointer() { return &memblock[writeIndex]; }
  unsigned int getReadIndex() { return readIndex; }
  unsigned int getWriteIndex() { return writeIndex; }
  bool skip(unsigned int s)
  {
    if (s > count()) return false;
    readIndex += s;
    readIndex &= MASK;
    return true;
  }
  bool rewind(unsigned int s)
  {
    if (s > spaceLeft()) return false;
    readIndex -= s;
    readIndex &= MASK;
    return true;
  }
  void setReadIndex(unsigned int idx) { readIndex = idx & MASK; }
  void copyNoCheck(T *dst, int len)
  {
    memcpy(dst, &memblock[readIndex], len * sizeof(T));
    readIndex += len;
    readIndex &= MASK;
  }
private:
  T *memblock;
  unsigned int readIndex;
  unsigned int writeIndex;
};
#endif
