// EasyPal's text messages (Send Text, .chat files). They are kept in the station log (kind
// 'message'); this shows the last 100 as a conversation.
import { settings } from '../../settings.js';
import { chatFileName, encodeMessage } from './messages-format.js';
import { SAMPLE_RATE } from '../../audio.js';
import { sendAudio, transmitting } from '../../transmit.js';
import { onLogChange } from '../../log.js';
import { $, setStatus } from '../../ui.js';
import { encode, txOptions, modeName, state } from './modem.js';

function renderMessages(logEntries) {
  const box = $('messages');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
  const list = logEntries.filter((e) => e.kind === 'message').slice(-100);
  box.innerHTML = list.length ? '' : '<p class="hint">No messages yet.</p>';
  for (const e of list) {
    const div = document.createElement('div');
    div.className = 'msg ' + e.dir;
    div.innerHTML = '<div class="meta"><b></b> <span></span></div><div class="body"></div>';
    div.querySelector('b').textContent = e.dir === 'tx' ? (settings.callsign || 'me') : (e.callsign || '?');
    const t = new Date(e.time).toISOString().slice(11, 16) + 'Z';
    div.querySelector('span').textContent = [t, e.snr != null ? `${e.snr} dB` : '', e.note || ''].filter(Boolean).join(' · ');
    div.querySelector('.body').textContent = e.text || '';
    box.append(div);
  }
  if (atBottom || list.at(-1)?.dir === 'tx') box.scrollTop = box.scrollHeight;
}

async function sendMessage() {
  const text = $('message-text').value.trim();
  if (!text || transmitting()) return;
  if (!settings.callsign) {
    setStatus('tx-status', 'Set your callsign in Station setup before transmitting.', 'bad');
    $('callsign').focus();
    return;
  }
  // Same mode as pictures, without Reed-Solomon: a message is a few segments.
  const opts = { ...txOptions(), reedSolomon: 0 };
  try {
    const name = chatFileName();
    const { pcm } = await encode(encodeMessage(settings.callsign, text), name, opts);
    const item = { pcm, seconds: pcm.length / SAMPLE_RATE, name: 'message', logName: name, kind: 'message', mode: modeName(opts), text };
    if (await sendAudio(item)) {
      $('message-text').value = '';
      showMessageSend();
    }
  } catch (err) {
    setStatus('tx-status', 'Could not send the message: ' + err.message, 'bad');
  }
}

$('message-send').onclick = sendMessage;
export function showMessageSend() {
  $('message-send').disabled = transmitting() || !state.ready || !$('message-text').value.trim();
}
$('message-text').oninput = showMessageSend;
onLogChange(renderMessages);
$('message-text').onkeydown = (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); sendMessage(); }
};

