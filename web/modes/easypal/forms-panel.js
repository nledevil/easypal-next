// EasyPal's Send Form panel (forms.js has the file format).
import { settings } from '../../settings.js';
import { FORMS, formByKey, formFileName, originTime, emptyValues, encodeForm } from '../../forms.js';
import { SAMPLE_RATE } from '../../audio.js';
import { sendAudio, transmitting } from '../../transmit.js';
import { $, setStatus, fmtTime, flash } from '../../ui.js';
import { t } from '../../i18n.js';
import { encode, txOptions, modeName, state } from './modem.js';

// EasyPal's Send Form (forms.js has the file format). What you type is kept per form in this
// browser, so a half-filled form survives a reload; a received form is shown in the same boxes,
// read-only, until "Back to my form".
const FORMS_KEY = 'easypal-next.forms';
const formState = (() => {
  try { return { kind: 'default', drafts: {}, ...JSON.parse(localStorage.getItem(FORMS_KEY)) }; } catch { return { kind: 'default', drafts: {} }; }
})();
const saveFormState = () => { try { localStorage.setItem(FORMS_KEY, JSON.stringify(formState)); } catch { /* private mode */ } };
export let formViewing = null;   // a received form on show: { form, values, name, callsign, time }

const formDraft = (key) => ({ ...emptyValues(key), ...(formState.drafts[key] || {}) });
export const formSummary = (form, v) => `${form.title}: ${[v.subject, v.to && 'to ' + v.to.split('\n')[0], v.message || v.text].find((x) => x && x.trim()) || '(empty)'}`;

function renderForm() {
  const form = formViewing?.form || formByKey(formState.kind);
  const values = formViewing?.values || formDraft(form.key);
  const box = $('form-fields');
  box.innerHTML = '';
  box.classList.toggle('readonly', !!formViewing);
  for (const f of form.fields) {
    if (f.section) box.append(Object.assign(document.createElement('h3'), { textContent: f.section }));
    const label = document.createElement('label');
    label.className = 'span' + (f.span || 4);
    label.append(f.label);
    const input = f.multi ? document.createElement('textarea') : document.createElement('input');
    if (f.multi) input.rows = f.rows || 3;
    input.value = values[f.id] || '';
    if (f.auto === 'origin' && !formViewing) input.placeholder = 'filled in when sent';
    input.readOnly = !!formViewing;
    input.dataset.field = f.id;
    input.spellcheck = f.multi;
    input.oninput = () => {
      formState.drafts[form.key] = { ...formDraft(form.key), [f.id]: input.value };
      saveFormState();
    };
    label.append(input);
    box.append(label);
  }
  $('form-kind').value = form.key;
  $('form-kind').disabled = !!formViewing;
  $('form-back').hidden = !formViewing;
  $('form-clear').hidden = !!formViewing;
  $('forms-panel').classList.toggle('viewing', !!formViewing);
  $('form-source').textContent = formViewing
    ? `Received ${formViewing.name} from ${formViewing.callsign || 'unknown'}, ${new Date(formViewing.time).toISOString().slice(0, 16).replace('T', ' ')}Z`
    : '';
  showFormSend();
}

export function showFormSend() {
  $('form-send').disabled = transmitting() || !state.ready || formViewing !== null;
}

export function viewForm(received) {
  formViewing = received;
  $('forms-panel').open = true;
  renderForm();
  flash('forms-panel');
}

$('form-kind').innerHTML = FORMS.map((f) => `<option value="${f.key}">${f.title}</option>`).join('');
$('form-kind').onchange = () => { formState.kind = $('form-kind').value; saveFormState(); renderForm(); };
$('form-back').onclick = () => { formViewing = null; renderForm(); };
$('form-clear').onclick = () => {
  if (!confirm(t('Clear every box of this form?'))) return;
  delete formState.drafts[formState.kind];
  saveFormState();
  renderForm();
};

async function sendForm() {
  if (transmitting() || formViewing) return;
  if (!settings.callsign) {
    setStatus('tx-status', 'Set your callsign in Station setup before transmitting.', 'bad');
    $('callsign').focus();
    return;
  }
  const form = formByKey(formState.kind);
  const values = formDraft(form.key);
  for (const f of form.fields) if (f.auto === 'origin' && !values[f.id].trim()) values[f.id] = originTime();
  const opts = { ...txOptions(), reedSolomon: 0 };   // a form is a few segments, like a message
  try {
    const name = formFileName(form.key);
    const { pcm } = await encode(encodeForm(form.key, values), name, opts);
    $('form-summary').textContent = `${name}: ${fmtTime(pcm.length / SAMPLE_RATE)} on air in ${modeName(opts)}`;
    await sendAudio({ pcm, seconds: pcm.length / SAMPLE_RATE, name, logName: name, kind: 'form', mode: modeName(opts), text: formSummary(form, values) });
  } catch (err) {
    setStatus('tx-status', `Could not send the form: ${err.message}`, 'bad');
  }
}
$('form-send').onclick = sendForm;
renderForm();

