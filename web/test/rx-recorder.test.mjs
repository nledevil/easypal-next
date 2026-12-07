// Replay RX's recorder:  node web/test/rx-recorder.test.mjs
// Feeds blocks with a made-up sync flag and checks what the recorder keeps.
import { RxRecorder, int16ToFloat } from '../modes/easypal/rx-recorder.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const SR = 1000, BLOCK = 100;   // a small rate keeps the numbers readable: 10 blocks a second
// Blocks of a constant value, so the recording shows which blocks it kept.
const feed = (rec, seconds, sync, value) => {
  for (let i = 0; i < seconds * SR / BLOCK; i++) rec.push(new Float32Array(BLOCK).fill(value), sync);
};
// The runs of values in a recording: [0.1, 0.5, 0.1] for noise, signal, noise.
const values = (pcm) => [...int16ToFloat(pcm)].map((v) => Math.round(v * 10) / 10).filter((v, i, a) => i === 0 || v !== a[i - 1]);

console.log('Recording a reception');
{
  const rec = new RxRecorder({ sampleRate: SR, preRoll: 2, tail: 3, maxSeconds: 60 });
  feed(rec, 10, false, 0.1);   // noise before
  check(!rec.active && rec.last === null, 'nothing recorded without sync');
  feed(rec, 20, true, 0.5);    // the transmission
  check(rec.active, 'sync starts a recording');
  feed(rec, 2, false, 0.2);
  check(rec.active, 'a 2 s drop in sync does not end it');
  feed(rec, 1, true, 0.5);
  feed(rec, 5, false, 0.3);    // after the transmission
  check(!rec.active && rec.last !== null, 'ends 3 s after sync is lost');
  check(rec.lastSeconds === 2 + 20 + 2 + 1 + 3, `keeps 2 s before, the transmission, and 3 s after (${rec.lastSeconds} s)`);
  check(values(rec.last).join() === '0.1,0.5,0.2,0.5,0.3', 'in order, with the right audio');
  check(!rec.truncated, 'not cut short');
  feed(rec, 30, false, 0.1);
  check(rec.lastSeconds === 28, 'noise afterwards leaves the last reception alone');
  feed(rec, 4, true, 0.7); feed(rec, 3, false, 0.1);
  check(rec.lastSeconds === 2 + 4 + 3 && values(rec.last).join() === '0.1,0.7,0.1', 'the next reception replaces it');
}

console.log('False sync');
{
  const rec = new RxRecorder({ sampleRate: SR, preRoll: 2, tail: 3, minSync: 3 });
  feed(rec, 5, false, 0.1); feed(rec, 10, true, 0.5); feed(rec, 4, false, 0.1);
  feed(rec, 1, true, 0.9); feed(rec, 4, false, 0.1);   // a 1 s blip of sync in noise
  check(!rec.active && values(rec.last).join() === '0.1,0.5,0.1', 'a 1 s blip does not replace the last reception');
  const fresh = new RxRecorder({ sampleRate: SR, preRoll: 2, tail: 3, minSync: 3 });
  feed(fresh, 1, true, 0.2); feed(fresh, 4, false, 0.1);   // sync left over from a self-test
  check(fresh.last === null, 'nor is one kept when nothing came before');
}

console.log('Limits');
{
  const rec = new RxRecorder({ sampleRate: SR, preRoll: 2, tail: 3, maxSeconds: 10 });
  feed(rec, 1, false, 0.1);
  feed(rec, 30, true, 0.5);
  check(rec.lastSeconds === 10 && rec.truncated, 'a long reception stops at maxSeconds and says so');
  check(rec.active, 'and a new one starts while sync goes on');
  const clip = new RxRecorder({ sampleRate: SR, preRoll: 0, tail: 0.1, minSync: 0 });
  clip.push(new Float32Array([2, -2, 1, -1]), true); clip.push(new Float32Array(BLOCK), false);
  check(clip.last[0] === 32767 && clip.last[1] === -32768, 'samples over full scale are clipped, not wrapped');
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
