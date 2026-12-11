// The radio's dial over time, so a period's decodes are reported on the dial the period was heard
// on, not the one the radio is on when its decode finishes (FT8/FT4 and WSPR, for PSK Reporter
// and WSPRnet). Pure: tested by node web/test/dial-track.test.mjs. Times are whatever clock the
// caller keeps (FT8 and WSPR use their corrected clock), in milliseconds.
export class DialTrack {
  constructor(keepMs = 15 * 60000) { this.changes = []; this.keepMs = keepMs; }

  // The dial is hz from time t on (0: not known). Repeats of the same dial are not changes.
  set(hz, t) {
    hz = Number(hz) || 0;
    const last = this.changes.at(-1);
    if (last && last.hz === hz) return;
    this.changes.push({ t, hz });
    // Drop what is too old to matter, keeping the change in force at the oldest time kept.
    while (this.changes.length > 1 && this.changes[1].t <= t - this.keepMs) this.changes.shift();
  }

  // The dial at time t: 0 if not known then.
  at(t) {
    let hz = 0;
    for (const c of this.changes) { if (c.t <= t) hz = c.hz; else break; }
    return hz;
  }

  // A period heard from start to end: {hz, steady}. hz: the dial at its start; steady: the dial was
  // known at the start and didn't change until the end, so its decodes may be reported on hz.
  period(start, end) {
    const hz = this.at(start);
    const known = this.changes.length > 0 && this.changes[0].t <= start;
    const moved = this.changes.some((c) => c.t > start && c.t <= end);
    return { hz, steady: known && hz > 0 && !moved };
  }
}
