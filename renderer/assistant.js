'use strict';
const api = window.notch;
const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const log = $('#log'), box = $('#box'), send = $('#send'), empty = $('#empty'), modelLabel = $('#model');
const history = [];
let typingEl = null;

function atBottom() { return log.scrollHeight - log.scrollTop - log.clientHeight < 60; }
function scroll() { log.scrollTop = log.scrollHeight; }
function clearEmpty() { if (empty) { empty.remove(); } }

function addMsg(cls, text) {
  clearEmpty();
  const stick = atBottom();
  const d = document.createElement('div');
  d.className = 'msg ' + cls;
  d.textContent = text;
  log.appendChild(d);
  if (stick) scroll();
  return d;
}

function fmtArgs(a) {
  if (!a) return '';
  if (a.path) return a.path;
  if (a.from) return a.from + ' → ' + a.to;
  return JSON.stringify(a);
}

function addApproval(id, action) {
  clearEmpty();
  const stick = atBottom();
  const card = document.createElement('div');
  card.className = 'approve';
  let what = '';
  if (action.type === 'make_dir') what = `Create folder <b>${esc(action.path)}</b>`;
  else if (action.type === 'move') what = `Move <b>${esc(action.from)}</b><br>→ <b>${esc(action.to)}</b>`;
  else if (action.type === 'trash') what = `Move to Recycle Bin:<br><b>${esc(action.path)}</b>`;
  else what = esc(JSON.stringify(action));
  card.innerHTML = `<div class="what">${what}</div><div class="btns"><button class="yes">Approve</button><button class="no">Deny</button></div>`;
  const done = ok => { card.classList.add('done'); card.querySelectorAll('button').forEach(b => (b.disabled = true)); api.send('assistant-approval', { id, ok }); };
  card.querySelector('.yes').onclick = () => done(true);
  card.querySelector('.no').onclick = () => done(false);
  log.appendChild(card);
  if (stick) scroll();
}

function setBusy(on) {
  send.disabled = on;
  if (on && !typingEl) { typingEl = document.createElement('div'); typingEl.className = 'typing'; typingEl.textContent = 'Working…'; log.appendChild(typingEl); scroll(); }
  else if (!on && typingEl) { typingEl.remove(); typingEl = null; }
}

function submit() {
  const text = box.value.trim();
  if (!text || send.disabled) return;
  addMsg('me', text);
  history.push({ role: 'user', content: text });
  api.send('assistant-run', { text, history: history.slice(0, -1) });
  box.value = ''; box.style.height = 'auto';
}

box.addEventListener('input', () => { box.style.height = 'auto'; box.style.height = Math.min(box.scrollHeight, 120) + 'px'; });
box.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } });
send.onclick = submit;
$('#cfg').onclick = () => api.send('open-settings');

api.on('assistant-msg', m => {
  if (!m) return;
  switch (m.kind) {
    case 'busy': setBusy(!!m.on); break;
    case 'tool': addMsg('tool', `${m.name} ${fmtArgs(m.args)}`); break;
    case 'tool-result': if (!m.ok && m.result) addMsg('tool', `⚠ ${m.result}`); break;
    case 'assistant': addMsg('ai', m.text); history.push({ role: 'assistant', content: m.text }); break;
    case 'approve': addApproval(m.id, m.action); break;
    case 'error': addMsg('err', m.text); break;
  }
});

api.invoke('get-settings').then(s => {
  document.documentElement.dataset.theme = s && s.theme === 'white' ? 'white' : 'dark';
  const a = (s && s.assistant) || {};
  modelLabel.textContent = a.model ? a.model : 'No model set — open Settings';
}).catch(() => {});
api.on('settings', s => {
  document.documentElement.dataset.theme = s && s.theme === 'white' ? 'white' : 'dark';
  const a = (s && s.assistant) || {};
  modelLabel.textContent = a.model ? a.model : 'No model set — open Settings';
});
box.focus();
