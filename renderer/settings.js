'use strict';
const api = window.notch;
const $ = s => document.querySelector(s);
const NAMES = { league: 'League of Legends', music: 'Music', weather: 'Weather', messages: 'Messages', controls: 'Quick controls', calendar: 'Next event', timer: 'Focus timer', shelf: 'Shelf', todo: 'To Do' };
let S = null;
let DRAG = null;   // index of the tile row being dragged

const save = async patch => { S = await api.invoke('set-settings', patch); render(); };
const flash = id => { const e = $(id); e.classList.add('show'); setTimeout(() => e.classList.remove('show'), 1200); };

let DISPLAYS = [];
let UP = null;
function renderUpdate() {
  if (!UP) return;
  const t = $('#upText'), b = $('#upBtn');
  b.disabled = false; b.className = 'verbtn';
  if (!UP.packaged) { t.textContent = `Version ${UP.current} · updates only work in the installed app`; b.disabled = true; return; }
  switch (UP.state) {
    case 'checking': t.textContent = `Version ${UP.current} · checking…`; b.disabled = true; break;
    case 'downloading': t.textContent = `Downloading ${UP.version} · ${UP.percent}%`; b.disabled = true; break;
    case 'ready': t.textContent = `Version ${UP.version} is ready to install`; b.textContent = 'Restart now'; b.className = 'verbtn ready'; return;
    default: t.textContent = `Version ${UP.current}` + (UP.error ? ' · last check failed' : ' · up to date');
  }
  b.textContent = 'Check now';
}
function renderDisplays() {
  const sel = $('#display');
  const opts = [['secondary', 'Second screen'], ['primary', 'Main screen'], ['mouse', 'Screen with the mouse'], ...DISPLAYS.map(d => [d.id, d.name])];
  const cur = String(S.display || 'secondary');
  // only connected screens are listed; a remembered screen that's unplugged shows as Main screen
  // (that's where Notch is meanwhile) and comes back by itself when it's plugged in again
  sel.innerHTML = opts.map(([v, n]) => `<option value="${v}">${n.replace(/[<>&]/g, '')}</option>`).join('');
  sel.value = opts.some(o => o[0] === cur) ? cur : 'primary';
}

function render() {
  document.documentElement.dataset.theme = S.theme === 'white' ? 'white' : 'dark';
  const name = 'Notch';
  document.querySelectorAll('.appname').forEach(e => { e.textContent = name; });
  document.title = name + ' settings';
  document.querySelectorAll('#taskbar button').forEach(b => b.classList.toggle('on', b.dataset.v === (S.taskbar || 'off')));
  $('#login').checked = !!S.launchAtLogin;
  document.querySelectorAll('#theme button').forEach(b => b.classList.toggle('on', b.dataset.v === (S.theme === 'white' ? 'white' : 'dark')));
  renderDisplays();
  $('#msgAll').checked = !!S.messageAllApps;
  const ov = S.overlay || { show: true, place: 'minimap' };
  $('#ovShow').checked = ov.show !== false;
  $('#ovTab').checked = ov.onTab !== false;
  if (document.activeElement !== $('#ovOpacity')) $('#ovOpacity').value = Math.round((1 - (ov.opacity == null ? 1 : ov.opacity)) * 100);
  $('#ovOpacityVal').textContent = $('#ovOpacity').value + '%';
  document.querySelectorAll('#ovPlace button').forEach(b => b.classList.toggle('on', b.dataset.v === (ov.place || 'minimap')));
  $('#ovCustom').hidden = ov.place !== 'custom';
  if (document.activeElement !== $('#city')) $('#city').value = S.city || '';
  if (document.activeElement !== $('#msgApps')) $('#msgApps').value = S.messageApps || '';

  // a feature's settings only show while its tile is on
  document.querySelectorAll('section[data-tile]').forEach(sec => {
    const tile = S.tiles.find(x => x.id === sec.dataset.tile);
    sec.hidden = !(tile && tile.show);
  });

  const box = $('#tiles');
  box.innerHTML = '';
  S.tiles.forEach((t, i) => {
    const row = document.createElement('div');
    row.className = 'row tilerow';
    row.draggable = true;
    row.dataset.i = i;
    row.innerHTML = `
      <span class="grip" title="Drag to reorder"><svg viewBox="0 0 10 16" width="10" height="16"><circle cx="2.5" cy="3" r="1.4"/><circle cx="7.5" cy="3" r="1.4"/><circle cx="2.5" cy="8" r="1.4"/><circle cx="7.5" cy="8" r="1.4"/><circle cx="2.5" cy="13" r="1.4"/><circle cx="7.5" cy="13" r="1.4"/></svg></span>
      <label class="switch"><input type="checkbox" ${t.show ? 'checked' : ''}><span></span></label>
      <span class="grow">${NAMES[t.id] || t.id}</span>
      ${t.show ? `<div class="seg">${[[1, 'Small'], [2, 'Medium'], [3, 'Big']].map(([n, l]) => `<button data-size="${n}" class="${t.size === n ? 'on' : ''}">${l}</button>`).join('')}</div>` : ''}`;
    row.querySelector('input').onchange = e => save({ tiles: S.tiles.map((x, j) => j === i ? { ...x, show: e.target.checked } : x) });
    row.querySelectorAll('[data-size]').forEach(b => b.onclick = () => save({ tiles: S.tiles.map((x, j) => j === i ? { ...x, size: +b.dataset.size } : x) }));
    // drag a row to reorder the tiles
    row.addEventListener('dragstart', e => { DRAG = i; row.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); });
    row.addEventListener('dragend', () => { DRAG = null; box.querySelectorAll('.tilerow').forEach(r => r.classList.remove('dragging', 'over-top', 'over-bottom')); });
    row.addEventListener('dragover', e => {
      if (DRAG === null) return;
      e.preventDefault();
      const r = row.getBoundingClientRect(), top = e.clientY < r.top + r.height / 2;
      box.querySelectorAll('.tilerow').forEach(x => x.classList.remove('over-top', 'over-bottom'));
      if (DRAG !== i) row.classList.add(top ? 'over-top' : 'over-bottom');
    });
    row.addEventListener('drop', e => {
      e.preventDefault();
      if (DRAG === null || DRAG === i) return;
      const r = row.getBoundingClientRect(), top = e.clientY < r.top + r.height / 2;
      const arr = S.tiles.slice();
      const [moved] = arr.splice(DRAG, 1);
      let to = i + (top ? 0 : 1);
      if (DRAG < to) to--;
      arr.splice(to, 0, moved);
      DRAG = null;
      save({ tiles: arr });
    });
    box.append(row);
  });
}

function bindText(id, key, savedId) {
  const input = $(id);
  const commit = () => { if ((S[key] || '') !== input.value.trim()) { save({ [key]: input.value.trim() }); flash(savedId); } };
  input.addEventListener('change', commit);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { commit(); input.blur(); } });
}

// Foldable sections (remembered on this PC).
let FOLDED = {};
try { FOLDED = JSON.parse(localStorage.getItem('folded') || '{}'); } catch { FOLDED = {}; }
document.querySelectorAll('section:not(.nofold) > h2').forEach(h => {
  const key = h.textContent.trim();
  if (FOLDED[key]) h.parentElement.classList.add('folded');
  h.onclick = () => {
    const f = h.parentElement.classList.toggle('folded');
    FOLDED[key] = f;
    try { localStorage.setItem('folded', JSON.stringify(FOLDED)); } catch { /* fine */ }
  };
});

(async () => {
  S = await api.invoke('get-settings');
  DISPLAYS = await api.invoke('get-displays');
  render();
  $('#display').onchange = e => save({ display: e.target.value });
  $('#identify').onclick = () => api.send('identify-screens');
  api.on('displays', d => { DISPLAYS = d; renderDisplays(); });
  UP = await api.invoke('get-update'); renderUpdate();
  api.on('update', u => { UP = u; renderUpdate(); });
  $('#upBtn').onclick = () => api.send(UP && UP.state === 'ready' ? 'install-update' : 'check-updates');
  document.querySelectorAll('#taskbar button').forEach(b => b.onclick = () => save({ taskbar: b.dataset.v }));
  // TranslucentTB is installed by itself the first time you pick a look; only say something while
  // that happens, or if it didn't work
  const tbNote = st => {
    const n = $('#tbNote');
    if (st && st.installing) { n.hidden = false; n.textContent = 'Setting up the see-through taskbar (installing TranslucentTB from the Microsoft Store)…'; return; }
    if (st && st.failed) { n.hidden = false; n.innerHTML = 'Couldn\'t install TranslucentTB by itself. <button class="lnkbtn" id="tbGet">Get it from the Microsoft Store</button>'; $('#tbGet').onclick = () => api.send('taskbar-install'); return; }
    n.hidden = true;
  };
  api.invoke('taskbar-state').then(tbNote).catch(() => {});
  api.on('taskbar-state', tbNote);
  // your own icon above the title: click to pick any image (WALL-E saves it as icon.png), x to remove
  const appImg = $('#appIcon'), appPh = $('#appIconPh'), appClear = $('#appIconClear'), appBtn = $('#appIconBtn');
  // built-in logo follows the theme: black tile in dark, white tile in light
  const builtinLogo = () => document.documentElement.dataset.theme === 'white' ? '../assets/logo-light.png' : '../assets/icon.png';
  let iconR = null;
  const setIcon = r => {
    if (typeof r === 'string') r = { url: r && r !== 'error' ? r : '', custom: true };   // older shape
    iconR = r;
    const custom = !!(r && r.custom && r.url);
    appImg.src = custom ? r.url : builtinLogo();   // your own icon as-is, else the theme-aware built-in logo
    appImg.hidden = false; appPh.hidden = true;
    appClear.hidden = !custom;   // the × only when you set your own icon
    appBtn.classList.add('set');
  };
  // re-pick the built-in logo whenever the theme changes
  new MutationObserver(() => { if (!(iconR && iconR.custom && iconR.url)) appImg.src = builtinLogo(); })
    .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  api.invoke('app-icon').then(setIcon).catch(() => {});
  api.on('app-icon', setIcon);
  appBtn.onclick = e => { if (e.target === appClear) return; api.invoke('choose-icon').then(setIcon).catch(() => {}); };
  appClear.onclick = e => { e.stopPropagation(); api.invoke('clear-icon').then(() => api.invoke('app-icon')).then(setIcon).catch(() => {}); };
  document.querySelectorAll('#theme button').forEach(b => b.onclick = () => save({ theme: b.dataset.v }));
  $('#login').onchange = e => save({ launchAtLogin: e.target.checked });
  if ($('#uninstall')) $('#uninstall').onclick = () => api.invoke('uninstall').catch(() => {});
  // Assistant: OpenAI-compatible provider + editable rules, opens the chat window
  (() => {
    const url = $('#aiUrl'), key = $('#aiKey'), model = $('#aiModel'), rules = $('#aiRules'), saved = $('#aiSaved'), open = $('#aiOpen');
    if (!url) return;
    const a = S.assistant || {};
    url.value = a.baseUrl || ''; key.value = a.apiKey || ''; model.value = a.model || ''; rules.value = a.rules || '';
    let t;
    const commit = () => {
      save({ assistant: { baseUrl: url.value.trim(), apiKey: key.value, model: model.value.trim(), rules: rules.value } });
      if (saved) { saved.classList.add('show'); clearTimeout(t); t = setTimeout(() => saved.classList.remove('show'), 1200); }
    };
    [url, key, model, rules].forEach(el => el.addEventListener('change', commit));
    if (open) open.onclick = () => api.send('open-assistant');
  })();
  // App reinstaller (winget): scan & save your apps, then reinstall the ticked ones on a fresh PC
  (() => {
    const scan = $('#appsScan'), list = $('#appsList'), install = $('#appsInstall'),
      status = $('#appsStatus'), prog = $('#appsProg'), allBtn = $('#appsAll'), noneBtn = $('#appsNone');
    if (!scan || !list || !install) return;
    let apps = [];
    const render = () => {
      list.innerHTML = '';
      if (allBtn) allBtn.hidden = noneBtn.hidden = apps.length === 0;
      install.disabled = apps.length === 0;
      apps.forEach((id, i) => {
        const row = document.createElement('label');
        row.className = 'row'; row.style.cssText = 'min-height:30px;gap:8px;cursor:pointer';
        const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = true; cb.dataset.i = i;
        const span = document.createElement('span'); span.className = 'grow'; span.textContent = id;
        span.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px';
        row.append(cb, span); list.appendChild(row);
      });
    };
    const checkedIds = () => [...list.querySelectorAll('input:checked')].map(cb => apps[+cb.dataset.i]).filter(Boolean);
    api.invoke('apps-saved').then(r => {
      if (r && Array.isArray(r.apps) && r.apps.length) { apps = r.apps; render(); status.textContent = `${apps.length} saved${r.saved ? ' · ' + new Date(r.saved).toLocaleDateString() : ''}`; }
    }).catch(() => {});
    scan.onclick = async () => {
      scan.disabled = true; status.textContent = 'Scanning…';
      try {
        const r = await api.invoke('apps-scan');
        if (r && r.ok) { apps = r.apps; render(); status.textContent = `${apps.length} apps found and saved`; }
        else { status.textContent = (r && r.error) || 'Scan failed'; }
      } catch { status.textContent = 'Scan failed'; }
      scan.disabled = false;
    };
    if (allBtn) allBtn.onclick = () => list.querySelectorAll('input').forEach(cb => (cb.checked = true));
    if (noneBtn) noneBtn.onclick = () => list.querySelectorAll('input').forEach(cb => (cb.checked = false));
    install.onclick = () => {
      const ids = checkedIds(); if (!ids.length) return;
      install.disabled = true; scan.disabled = true; prog.textContent = `Installing 0/${ids.length}…`;
      api.send('apps-install', ids);
    };
    api.on('apps-progress', p => {
      if (!p) return;
      if (p.phase === 'installing') prog.textContent = `Installing ${p.done + p.failed + 1}/${p.total}: ${p.id}…`;
      else if (p.phase === 'done') { prog.textContent = `Done — ${p.done} installed${p.failed ? ', ' + p.failed + ' failed' : ''}.`; install.disabled = false; scan.disabled = false; }
    });
  })();
  $('#msgAll').onchange = e => save({ messageAllApps: e.target.checked });
  $('#ovShow').onchange = e => save({ overlay: { ...(S.overlay || {}), show: e.target.checked } });
  $('#ovTab').onchange = e => save({ overlay: { ...(S.overlay || {}), onTab: e.target.checked } });
  // 0% is solid, higher lets the game show through (up to 80%); saved while you slide
  $('#ovOpacity').oninput = e => { $('#ovOpacityVal').textContent = e.target.value + '%'; save({ overlay: { ...(S.overlay || {}), opacity: 1 - +e.target.value / 100 } }); };
  document.querySelectorAll('#ovPlace button').forEach(b => b.onclick = () => save({ overlay: { ...(S.overlay || {}), place: b.dataset.v } }));
  bindText('#city', 'city', '#citySaved');
  bindText('#msgApps', 'messageApps', '#appsSaved');
  api.on('settings', s => { S = s; render(); });
  // Microsoft To Do
  let TD = await api.invoke('todo-state').catch(() => null);
  const tdLists = async () => {
    const lists = await api.invoke('todo-lists').catch(() => []);
    const sel = $('#tdList');
    $('#tdListRow').hidden = !lists.length;
    if (!lists.length) return;
    const cur = (S.todo && S.todo.listId) || (lists.find(l => l.isDefault) || lists[0]).id;
    sel.innerHTML = lists.map(l => `<option value="${l.id}">${l.name.replace(/[<>&]/g, '')}</option>`).join('');
    sel.value = cur;
  };
  const tdRender = () => {
    const st = (TD && TD.status) || 'signedout';
    const btn = $('#tdSign');
    // once connected, the client ID and the setup steps aren't needed any more
    const connected = st !== 'signedout' && st !== 'pending';
    $('#tdClientRow').hidden = connected;
    $('#tdSteps').hidden = connected;
    $('#tdClient').value = document.activeElement === $('#tdClient') ? $('#tdClient').value : ((S.todo && S.todo.clientId) || '');
    if (st === 'signedout') { $('#tdStatus').textContent = (TD && TD.error) || 'Not connected'; btn.textContent = 'Sign in'; btn.className = 'btn primary'; btn.disabled = false; $('#tdListRow').hidden = true; }
    else if (st === 'pending') { $('#tdStatus').textContent = `Paste code ${TD.code} on Microsoft's page (it's on your clipboard)`; btn.textContent = 'Cancel'; btn.className = 'btn'; }
    else { $('#tdStatus').textContent = st === 'error' ? (TD.error || 'Could not reach To Do') : `Connected${TD.list ? ' · ' + TD.list.name : ''} · ${(TD.tasks || []).filter(t => !t.done).length} open`; btn.textContent = 'Sign out'; btn.className = 'btn'; }
  };
  api.on('todo', d => { const was = TD && TD.status; TD = d; tdRender(); if (d.status === 'ok' && was !== 'ok') tdLists(); });
  $('#tdSign').onclick = async () => {
    const st = (TD && TD.status) || 'signedout';
    if (st === 'signedout') {
      $('#tdSign').disabled = true;
      const r = await api.invoke('todo-signin');
      $('#tdSign').disabled = false;
      if (!r.ok) { $('#tdStatus').textContent = r.error; if (/client ID/i.test(r.error)) $('#tdSteps').open = true; }
    } else await api.invoke('todo-signout');
  };
  const commitClient = () => { const v = $('#tdClient').value.trim(); if (v !== ((S.todo && S.todo.clientId) || '')) { save({ todo: { ...(S.todo || {}), clientId: v } }); flash('#tdSaved'); } };
  $('#tdClient').addEventListener('change', commitClient);
  $('#tdClient').addEventListener('keydown', e => { if (e.key === 'Enter') { commitClient(); e.target.blur(); } });
  $('#tdList').onchange = e => save({ todo: { ...(S.todo || {}), listId: e.target.value } });
  document.querySelectorAll('a[data-ext]').forEach(a => a.onclick = e => { e.preventDefault(); api.send('open-url', a.href); });
  tdRender();
  if (TD && TD.status === 'ok') tdLists();
})();

// Rounded dropdowns: Windows draws a <select>'s open list itself (square corners), so each select
// gets WALL-E's own menu on top. The <select> stays as the source of truth (its options, value and
// change event), so the rest of this file doesn't change.
function roundSelect(sel) {
  const wrap = document.createElement('div');
  wrap.className = 'rsel ' + sel.className;
  if (sel.id) wrap.id = sel.id + 'Box';
  sel.parentNode.insertBefore(wrap, sel);
  wrap.appendChild(sel);
  sel.hidden = true;
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'rsel-btn';
  btn.innerHTML = '<span class="rsel-label"></span><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';
  const menu = document.createElement('div');
  menu.className = 'rsel-menu'; menu.hidden = true;
  wrap.append(btn, menu);
  const label = () => { const o = sel.options[sel.selectedIndex]; btn.querySelector('.rsel-label').textContent = o ? o.textContent : ''; };
  const close = () => { menu.hidden = true; wrap.classList.remove('open'); };
  btn.onclick = e => {
    e.stopPropagation();
    if (!menu.hidden) return close();
    document.querySelectorAll('.rsel.open').forEach(w => { w.classList.remove('open'); w.querySelector('.rsel-menu').hidden = true; });
    menu.innerHTML = '';
    [...sel.options].forEach(o => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'rsel-item' + (o.value === sel.value ? ' on' : '');
      b.textContent = o.textContent;
      b.onclick = ev => { ev.stopPropagation(); close(); if (sel.value !== o.value) { sel.value = o.value; label(); sel.dispatchEvent(new Event('change')); } };
      menu.appendChild(b);
    });
    menu.hidden = false; wrap.classList.add('open');
  };
  document.addEventListener('click', close);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  new MutationObserver(label).observe(sel, { childList: true, subtree: true, attributes: true });
  setInterval(label, 400);   // the value is also set from code
  label();
  // keep "hidden" on the select's row working
  return wrap;
}
document.querySelectorAll('select').forEach(roundSelect);
