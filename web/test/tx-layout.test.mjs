// EasyPal's Transmit stays in a 1024 × 768 window once a picture is chosen:  node web/test/tx-layout.test.mjs
// Browser-free, so it checks the markup and the CSS that make it so, not pixels. Measured in a browser at
// 1024 × 768 (2026-12-08): Transmit's top at 565 px with no picture; 659 px (bottom 690) with a 320 × 240,
// 1600 × 1200 or 600 × 1200 picture; 724 px (bottom 755) with a picture, all 8 "Sent lately" pictures and the
// long-transmission warning. Before this layout it was 834 px with a picture.
// 1. index.html: the picker, "Sent lately", the preview and the summary are in div.tx-pick, in that
//    order (the tab order: file, recent pictures, Effects…, then Transmit), and Transmit comes after it.
// 2. style.css: from 561 px up the preview goes to the right of the rest and is capped at 160 px high,
//    and "Sent lately" is one row that scrolls sideways; under that (phones) nothing changes.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(join(web, f), 'utf8');
let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

const html = read('index.html');
const panel = html.slice(html.indexOf('<section id="tx-panel"'), html.indexOf('</section>', html.indexOf('<section id="tx-panel"')));
check(panel.length > 0, 'index.html has the EasyPal transmit panel');
const pickStart = panel.indexOf('<div class="tx-pick">');
const at = (id) => panel.indexOf(`id="${id}"`);
check(pickStart > 0, 'the panel has div.tx-pick');
// div.tx-pick ends at the first </div> after the summary (the summary is a <p>, the last thing in it).
const pickEnd = panel.indexOf('</div>', at('tx-summary'));
const order = ['tx-file', 'tx-recent', 'tx-preview', 'fx-open', 'tx-summary'].map(at);
check(order.every((i) => i > pickStart && i < pickEnd), 'the picker, Sent lately, the preview (with Effects…) and the summary are inside it');
check(order.every((i, n) => n === 0 || i > order[n - 1]), '... in that order');
check(at('transmit') > pickEnd && at('transmit') < at('tx-status'), 'Transmit comes right after it, before the status line');

const css = read('style.css');
const m = css.match(/@media \(min-width: 561px\) \{([\s\S]*?)\n\}/);
check(!!m, 'style.css has the side-by-side block for 561 px and up');
const wide = m ? m[1] : '';
check(/\.tx-pick:has\(> #tx-preview:not\(\[hidden\]\)\)\s*\{[^}]*display:\s*grid/.test(wide), 'the grid applies only while a preview is shown');
check(/#tx-preview\s*\{[^}]*grid-column:\s*2/.test(wide), 'the preview is in the second column');
const maxH = wide.match(/#tx-preview img\s*\{[^}]*max-height:\s*(\d+)px/);
check(!!maxH && Number(maxH[1]) <= 160, `the preview is at most 160 px high there (${maxH?.[1]} px)`);
check(/#tx-recent\s*\{[^}]*flex-wrap:\s*nowrap[^}]*overflow-x:\s*auto/.test(wide), '"Sent lately" is one row that scrolls sideways');
check(/@media \(min-width: 561px\)/.test(css) && /@media \(max-width: 560px\)/.test(css), 'the phone breakpoint (560 px) is the one below it');

console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
