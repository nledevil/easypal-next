// Callers waiting for the next file the receiver delivers (modem.js nextFile). Each waiter is
// settled exactly once, by a file, its timeout or cancel(), and is removed then: a waiter that
// timed out is not kept, nor called by a later file.
export class FileWaiters {
  constructor() { this.waiters = new Set(); }

  get size() { return this.waiters.size; }

  // Resolves with the next file from `source` ('air', 'recording', ...; any if not given), or
  // rejects after timeoutMs. The promise has cancel(), which rejects it now.
  next(timeoutMs, source) {
    let cancel;
    const promise = new Promise((resolve, reject) => {
      const w = { source };
      const settle = (fn, v) => { clearTimeout(w.timer); this.waiters.delete(w); fn(v); };
      w.resolve = (f) => settle(resolve, f);
      w.timer = setTimeout(() => settle(reject, new Error('no file decoded')), timeoutMs);
      cancel = () => { if (this.waiters.has(w)) settle(reject, new Error('cancelled')); };
      this.waiters.add(w);
    });
    promise.cancel = cancel;
    return promise;
  }

  // A file arrived: settle every waiter it is for.
  deliver(file) {
    for (const w of [...this.waiters]) if (!w.source || w.source === file.source) w.resolve(file);
  }
}
