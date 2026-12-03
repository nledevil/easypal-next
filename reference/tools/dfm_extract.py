"""Extract Delphi DFM form resources (TPF0) from a PE file and convert them to text DFM."""
import struct, sys, os
import pefile


class R:
    def __init__(self, b):
        self.b, self.p = b, 0
    def u8(self):
        v = self.b[self.p]; self.p += 1; return v
    def peek(self):
        return self.b[self.p]
    def n(self, k):
        v = self.b[self.p:self.p + k]; self.p += k; return v
    def ss(self):
        return self.n(self.u8()).decode('latin-1')
    def i(self, fmt):
        sz = struct.calcsize(fmt); return struct.unpack('<' + fmt, self.n(sz))[0]


def ext80(b):
    mant = int.from_bytes(b[:8], 'little'); se = int.from_bytes(b[8:10], 'little')
    sign = -1 if se & 0x8000 else 1; e = se & 0x7FFF
    if e == 0 and mant == 0:
        return 0.0
    return sign * mant * 2.0 ** (e - 16383 - 63)


def q(s):
    out, plain = '', False
    for ch in s:
        if 32 <= ord(ch) < 127 and ch != "'":
            if not plain: out += "'"; plain = True
            out += ch
        else:
            if plain: out += "'"; plain = False
            out += '#%d' % ord(ch)
    if plain: out += "'"
    return out or "''"


def value(r, ind):
    t = r.u8()
    if t == 0: return 'nil'
    if t == 1:
        items = []
        while r.peek() != 0: items.append(value(r, ind + 2))
        r.u8(); return '(\n' + '\n'.join(' ' * (ind + 2) + x for x in items) + ')'
    if t == 2: return str(r.i('b'))
    if t == 3: return str(r.i('h'))
    if t == 4: return str(r.i('i'))
    if t == 5: return repr(ext80(r.n(10)))
    if t in (6, 7):
        s = r.ss(); return s if t == 7 else q(s)
    if t == 8: return 'False'
    if t == 9: return 'True'
    if t == 10:
        d = r.n(r.i('i')); h = d.hex().upper()
        return '{\n' + '\n'.join(' ' * (ind + 2) + h[k:k + 64] for k in range(0, len(h), 64)) + '}'
    if t == 11:
        s = []
        while True:
            x = r.ss()
            if not x: break
            s.append(x)
        return '[' + ', '.join(s) + ']'
    if t == 12: return q(r.n(r.i('i')).decode('latin-1'))
    if t == 13: return 'nil'
    if t == 14:
        out = '<'
        while r.peek() != 0:
            idx = ''
            if r.peek() in (2, 3, 4): idx = ' [' + value(r, ind) + ']'
            out += '\n' + ' ' * (ind + 2) + 'item' + idx
            while True:
                name = r.ss()
                if not name: break
                out += '\n' + ' ' * (ind + 4) + name + ' = ' + value(r, ind + 4)
            out += '\n' + ' ' * (ind + 2) + 'end'
        r.u8(); return out + '>'
    if t == 15: return repr(r.i('f'))
    if t == 16: return str(r.i('q') / 10000)
    if t == 17: return repr(r.i('d'))
    if t == 18: return q(r.n(r.i('i') * 2).decode('utf-16-le'))
    if t == 19: return str(r.i('q'))
    if t == 20: return q(r.n(r.i('i')).decode('utf-8', 'replace'))
    if t == 21: return repr(r.i('d'))
    raise ValueError('unknown value type %d at %d' % (t, r.p))


def obj(r, ind, out):
    kw = 'object'
    if (r.peek() & 0xF0) == 0xF0:
        f = r.u8() & 0x0F
        if f & 1: kw = 'inherited'
        if f & 4: kw = 'inline'
        if f & 2: value(r, ind)
    cls = r.ss(); name = r.ss()
    out.append(' ' * ind + f'{kw} {name}: {cls}' if name else ' ' * ind + f'{kw} {cls}')
    while True:
        p = r.ss()
        if not p: break
        out.append(' ' * (ind + 2) + p + ' = ' + value(r, ind + 2))
    while r.peek() != 0:
        obj(r, ind + 2, out)
    r.u8()
    out.append(' ' * ind + 'end')


def main(path, outdir):
    pe = pefile.PE(path)
    os.makedirs(outdir, exist_ok=True)
    for t in pe.DIRECTORY_ENTRY_RESOURCE.entries:
        for e in t.directory.entries:
            name = str(e.name) if e.name else str(e.id)
            for l in e.directory.entries:
                d = pe.get_data(l.data.struct.OffsetToData, l.data.struct.Size)
                if not d.startswith(b'TPF0'):
                    continue
                r = R(d); r.p = 4; out = []
                try:
                    obj(r, 0, out); ok = ''
                except Exception as ex:
                    ok = f'  (PARSE ERROR: {ex})'
                with open(os.path.join(outdir, name + '.dfm'), 'w') as f:
                    f.write('\n'.join(out) + '\n')
                print(name, len(out), 'lines' + ok)


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
