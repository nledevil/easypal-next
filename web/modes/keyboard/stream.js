// A keyboard mode's transmission as it streams: the text is taken from the TX box a piece at a
// time while the transmission plays (transmit.js's sendAudio({ more })), so what is typed during
// an over goes out in the same over. No page, so test/keyboard.test.mjs runs it in Node.
//
//   const tx = new TxFeeder({ take, encode, idleHoldMs });
//   const pcm = await tx.first();                // the first piece (null: the box is empty)
//   sendAudio({ pcm, ..., more: () => tx.more() });
//   tx.due(sample)                               // the text whose audio has started by then (the echo)
//   tx.end()                                     // finish once the box is empty (Send again, "End")
//   tx.unsent()                                  // taken but not yet on the air (after Stop: back to the box)
//
// take(): the next piece of the box to send ('' if there is none), already taken out of it.
// encode(text, { finish }): -> { pcm: Int16Array 48 kHz, starts?, lead? } or null
//   text '' and finish false: the mode's idle, to fill a gap while the typist is behind (PSK:
//   phase reversals, RTTY: LTRS), or empty audio for silence (CW); finish true: the end of the
//   transmission (PSK's postamble, RTTY's CR LF), or null for nothing more.
//   starts[i]: the sample in pcm where character i of text starts going out (-1: with the one
//   before); without starts each piece is shown as soon as it is taken. lead: samples of
//   something else at the start of pcm (RTTY's waterfall text), which starts are counted after.
// The transmission ends when the box has been empty for idleHoldMs, or at once when it is empty
// after end().
export class TxFeeder {
  constructor({ take, encode, idleHoldMs = 3000, now = () => performance.now() }) {
    Object.assign(this, { take, encode, idleHoldMs, now });
    this.samples = 0;       // audio handed out so far
    this.pending = [];      // [{ at, ch }]: taken, not yet shown, in order (at: the sample it starts at)
    this.shown = '';        // the text shown as sent (what has gone out)
    this.idleSince = null;  // when the box was found empty, while it stays empty
    this.ending = false;    // end() called
    this.done = false;      // the end has been handed out
  }

  // The audio of one piece; notes where its characters start.
  piece(text, r) {
    if (!r) return null;
    const lead = r.lead || 0;
    let at = -1;
    for (let i = 0; i < text.length; i++) {
      if (r.starts) at = r.starts[i] >= 0 ? this.samples + lead + r.starts[i] : Math.max(at, this.samples + lead);
      this.pending.push({ at, ch: text[i] });
    }
    this.samples += r.pcm.length;
    return r.pcm;
  }

  async first() {
    const text = this.take();
    if (!text) return null;
    return this.piece(text, await this.encode(text, { finish: false }));
  }

  // transmit.js asks for more while less than a second of audio is left: the next piece typed,
  // else idle, else (the box empty long enough, or end() called) the end, then null.
  async more() {
    if (this.done) return null;
    const text = this.take();
    if (text) {
      this.idleSince = null;
      return this.piece(text, await this.encode(text, { finish: false }));
    }
    this.idleSince ??= this.now();
    if (this.ending || this.now() - this.idleSince >= this.idleHoldMs) {
      this.done = true;
      return this.piece('', await this.encode('', { finish: true }));
    }
    return this.piece('', await this.encode('', { finish: false }));
  }

  end() { this.ending = true; }

  // The text whose audio has started by this sample (Infinity: all of it), now shown.
  due(sample) {
    let n = 0;
    while (n < this.pending.length && this.pending[n].at <= sample) n++;
    const s = this.pending.splice(0, n).map((p) => p.ch).join('');
    this.shown += s;
    return s;
  }

  unsent() { return this.pending.map((p) => p.ch).join(''); }
}
