/* Nobitex Panel — frontend */
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const state = { token: localStorage.getItem('nx_token') || '', me: null, accounts: [], current: null, wallets: [], orders: [], alerts: [], notifs: [], chart: null, connected: false, connMsg: '', focus: localStorage.getItem('nx_focus') || 'BTCUSDT' };
if (window.Chart) { Chart.defaults.font.family = "'Inter',system-ui,sans-serif"; Chart.defaults.color = '#94A3B8'; }

function toast(msg, isErr = false) {
  const d = document.createElement('div');
  d.className = 'toast' + (isErr ? ' err' : '');
  d.textContent = msg;
  $('#toasts').appendChild(d);
  setTimeout(() => d.remove(), 4200);
}
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function fmt(n) { const x = Number(n); if (!isFinite(x)) return '–'; return x.toLocaleString('en-US'); }
let inflight = 0;
function netBar(d) { inflight = Math.max(0, inflight + d); const b = $('#netBar'); if (b) b.classList.toggle('on', inflight > 0); }
function api(p, opts = {}) {
  const quiet = opts.quiet; delete opts.quiet;
  if (!quiet) netBar(1);
  return fetch(p, { ...opts, headers: { 'Content-Type': 'application/json', ...(state.token ? { Authorization: 'Bearer ' + state.token } : {}), ...(opts.headers || {}) } })
    .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(j.error || `Bad. Try again. (error ${r.status})`), { status: r.status }); return j; })
    .finally(() => { if (!quiet) netBar(-1); });
}
const coinColor = (c) => ({ BTC: '#f7931a', ETH: '#8ca3ff', USDT: '#26a17b', RLS: '#22c55e', DOGE: '#d3b755', XRP: '#9aa4ff', TRX: '#ff3b3b' }[c] || '#94a3b8');

// ---------- login ----------
$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#loginErr').classList.remove('show');
  try {
    const j = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: $('#liUser').value.trim(), password: $('#liPass').value }) });
    state.token = j.token; localStorage.setItem('nx_token', j.token);
    toast('Hello! Login is ok. Welcome. 🎉');
    await boot();
  } catch (err) { const el = $('#loginErr'); el.textContent = err.message; el.classList.add('show'); }
});
$('#logoutBtn').onclick = () => { localStorage.removeItem('nx_token'); location.reload(); };
$('#menuBtn').onclick = () => $('#sidebar').classList.toggle('open');

// ---------- nav (page survives F5 via #hash) ----------
const TITLES = { dashboard: ['Dashboard', 'Account overview and research workflow'], positions: ['Positions', 'Spot balances for the selected account'], orders: ['Orders', 'Exchange order history'], alerts: ['Alerts', 'Price monitoring and Telegram notifications'], paper: ['Paper Agent', 'Virtual trades and strategy experiments'],
  live: ['Live Agent', 'Real margin positions and account controls'],
  backtest: ['Backtest', 'Historical strategy comparison'],
  access: ['Access', 'Account connections and panel users'],
  settings: ['Settings', 'Notifications, security, and watchlist'] };
function showPage(name) {
  const b = document.querySelector(`#mainNav button[data-page="${name}"]`);
  if (!b || b.style.display === 'none' || !TITLES[name] || !$('#page-' + name)) return false;
  $$('#mainNav button').forEach(x => x.classList.remove('active')); b.classList.add('active');
  $$('.page').forEach(p => p.classList.remove('show'));
  $('#page-' + name).classList.add('show');
  $('#pageTitle').textContent = TITLES[name][0];
  $('#pageSub').textContent = TITLES[name][1];
  $('#sidebar').classList.remove('open');
  try { history.replaceState(null, '', '#' + name); } catch {}
  if (name === 'backtest') loadBacktest();
  if (PIPE_PAGES.includes(name)) pollProgress();
  window.scrollTo({ top: 0, behavior: 'auto' });
  return true;
}
$$('#mainNav button').forEach(b => b.onclick = () => showPage(b.dataset.page));
document.addEventListener('click', e => {
  const nav = e.target.closest('[data-go-page]');
  if (nav) { showPage(nav.dataset.goPage); return; }
  const jump = e.target.closest('.hero-jumps a[href^="#"], .paper-nav a[href^="#"]');
  if (jump) { e.preventDefault(); document.getElementById(jump.getAttribute('href').slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
});

async function boot() {
  if (!state.token) return;
  try {
    const me = await api('/api/auth/me');
    state.me = me.user;
  } catch { localStorage.removeItem('nx_token'); return; }
  $('#loginView').style.display = 'none';
  $('#appView').style.display = 'grid';
  $('#meName').textContent = state.me.name;
  $('#meSub').textContent = '@' + state.me.username + ' · ' + state.me.role;
  $('#roleLine').textContent = state.me.role + ' account';
  const isAdmin = state.me.role === 'admin';
  const canResearch = isAdmin || !!state.me.canResearch;
  $('#navAccess').style.display = isAdmin ? '' : 'none';
  $('#adminNavHeading').style.display = isAdmin ? '' : 'none';
  document.querySelector('#mainNav [data-page="settings"]').style.display = isAdmin ? '' : 'none';
  document.querySelectorAll('.research-only').forEach(el => { el.style.display = canResearch ? '' : 'none'; });
  $('#liveAdminSettingsCard').style.display = isAdmin ? '' : 'none';
  $('#liveUserLeverageCard').style.display = isAdmin ? 'none' : '';
  $('#liveToggle').disabled = !isAdmin;
  $('#pauseBtn').style.display = isAdmin ? '' : 'none';
  $('#forceCloseLive').style.display = isAdmin ? '' : 'none';
  $('#liveTrackerCard').style.display = canResearch ? '' : 'none';
  $('#paperReset').style.display = isAdmin ? '' : 'none';
  $('#adminSettings').style.display = isAdmin ? '' : 'none';
  $('#watchCard').style.display = isAdmin ? '' : 'none';
  $('#btRun').style.display = canResearch ? '' : 'none';
  await loadAccounts();
  await refreshAll();
  showPage((location.hash || '').replace('#', '')) || showPage('dashboard');
  setInterval(() => { if (state.current) loadWalletsOrders(true); }, 60000);
}

async function loadAccounts() {
  state.accounts = await api('/api/accounts');
  const sel = $('#acctSelect'); sel.innerHTML = '';
  const list = state.me.role === 'admin' ? state.accounts : state.accounts.slice(0, 1);
  list.forEach(a => { const o = document.createElement('option'); o.value = a.id; o.textContent = `${a.name} (@${a.panel_username})`; sel.appendChild(o); });
  const saved = Number(localStorage.getItem('nx_acct') || 0);
  if (saved && list.find(a => a.id === saved)) state.current = list.find(a => a.id === saved);
  else if (!state.current || !list.find(a => a.id === state.current.id)) state.current = list[0] || null;
  if (state.current) { sel.value = state.current.id; try { localStorage.setItem('nx_acct', String(state.current.id)); } catch {} }
  sel.disabled = state.me.role !== 'admin';
}
$('#acctSelect').onchange = (e) => { state.current = state.accounts.find(a => a.id == e.target.value); try { localStorage.setItem('nx_acct', String(state.current.id)); } catch {} liveSetTouched = false; refreshAll(); };

async function refreshAll() {
  if (!state.current) return;
  $('#dashAcctPill').textContent = state.current.name;
  await Promise.all([loadWalletsOrders(false), loadAlerts(), loadNotifs(), loadAgent()]);
  if (state.me.role === 'admin') loadAccess();
  loadMySettings();
}

async function loadWalletsOrders(quiet) {
  const id = state.current.id;
  try {
    const [w, o] = await Promise.all([
      api(`/api/accounts/${id}/wallets`),
      api(`/api/accounts/${id}/orders`)
    ]);
    state.connected = !!(w.connected && o.connected);
    state.connMsg = w.message || o.message || '';
    state.wallets = w.wallets || [];
    state.orders = o.orders || [];
    renderDashboard();
    renderPositions();
    renderOrders();
  } catch (e) { if (!quiet) toast(e.message, true); }
}

function totalIRT() { return state.wallets.reduce((s, w) => s + (Number(w.value_irt) || Number(w.balance) * Number(w.price_irt || 0) || 0), 0); }

function renderDashboard() {
  const live = state.connected;
  const openOrders = state.orders.filter(o => ['Active', 'New', 'Inactive'].includes(o.status)).length;
  if (!live) {
    $('#kpiTotal').textContent = '—';
    $('#kpiTotalSub').textContent = state.connMsg || 'Need API';
    $('#kpiCoins').textContent = '—';
    $('#kpiOrders').textContent = '—';
    $('#kpiAlerts').textContent = state.alerts.filter(a => a.is_active && !a.is_triggered).length;
  } else {
    const total = totalIRT();
    $('#kpiTotal').textContent = fmt(Math.round(total)) + ' IRT';
    $('#kpiTotalSub').textContent = 'live from Nobitex ✓';
    $('#kpiCoins').textContent = state.wallets.length;
    $('#kpiOrders').textContent = openOrders;
    $('#kpiAlerts').textContent = state.alerts.filter(a => a.is_active && !a.is_triggered).length;
  }
  $('#connNote').textContent = live ? 'Live data from Nobitex.' : (state.connMsg || 'No connection yet.');
  const dot = $('#liveDot');
  dot.textContent = live ? 'API connected' : 'API unavailable';
  dot.parentElement.className = 'pill ' + (live ? 'green' : '');
  // table
  $('#dashTable').innerHTML = live
    ? (state.wallets.slice(0, 6).map(w => `<tr><td><div class="coin"><div class="coin-ic" style="background:${coinColor(w.currency)}22;color:${coinColor(w.currency)};border:1px solid ${coinColor(w.currency)}55">${(w.currency || '?').slice(0, 3)}</div><b>${w.currency}</b></div></td><td class="mono">${w.balance}</td><td class="mono">${fmt(w.value_irt || 0)}</td><td><span class="pill green">spot</span></td></tr>`).join('') || '<tr><td colspan=4>Wallet is empty. Nothing in it yet.</td></tr>')
    : `<tr><td colspan=4 style="text-align:center;color:var(--muted);padding:22px">No data — connect your Nobitex API first. ${state.me.role === 'admin' ? '<button class="btn btn-primary btn-sm" onclick="goAccess()">Connect API →</button>' : 'Ask admin to add your API.'}</td></tr>`;
  // chart — only with real numbers, fixed round shape
  if (state.chart) { state.chart.destroy(); state.chart = null; }
  const box = document.querySelector('.chart-box');
  const empty = $('#chartEmpty');
  if (live && state.wallets.length) {
    box.style.display = ''; empty.style.display = 'none';
    const labels = state.wallets.map(w => w.currency);
    const vals = state.wallets.map(w => Number(w.value_irt) || 0);
    state.chart = new Chart($('#mixChart'), {
      type: 'doughnut',
      data: { labels, datasets: [{ data: vals, backgroundColor: labels.map(coinColor), borderColor: '#0E1223', borderWidth: 3, hoverOffset: 6 }] },
      options: { responsive: true, maintainAspectRatio: false, cutout: '64%',
        plugins: { legend: { position: 'bottom', labels: { usePointStyle: true, pointStyle: 'circle', boxWidth: 6, boxHeight: 6, padding: 14, font: { size: 12, weight: '600' } } },
          tooltip: { callbacks: { label: (c) => ` ${c.label}: ${fmt(c.parsed)} IRT` } } } }
    });
  } else {
    box.style.display = 'none'; empty.style.display = 'flex';
    $('#chartEmptyMsg').textContent = live ? 'Wallet is empty. Nothing to show.' : (state.connMsg || 'Connect your Nobitex API to see real numbers.');
    $('#goAccessBtn').style.display = state.me.role === 'admin' ? '' : 'none';
  }
}
window.goAccess = () => { document.querySelector('[data-page="access"]')?.click(); };

function renderPositions() {
  const q = ($('#posSearch').value || '').toUpperCase();
  const rows = state.wallets.filter(w => !q || (w.currency || '').toUpperCase().includes(q));
  const total = totalIRT() || 1;
  const pm = $('#posMode');
  pm.textContent = state.connected ? 'LIVE from Nobitex' : (state.connMsg || 'NO API');
  pm.className = 'pill ' + (state.connected ? 'green' : '');
  if (!state.connected) {
    $('#posCards').innerHTML = '';
    $('#posTable').innerHTML = `<tr><td colspan=5 style="text-align:center;color:var(--muted);padding:22px">No data — connect your Nobitex API first.</td></tr>`;
    return;
  }
  $('#posCards').innerHTML = rows.slice(0, 4).map(w => `<div class="card grid-item"><h3>${w.currency} · spot</h3><div class="big">${w.balance}</div><div class="delta up">≈ ${fmt(w.value_irt || 0)} IRT</div></div>`).join('') || '<div class="card">Wallet is empty.</div>';
  $('#posTable').innerHTML = rows.map(w => { const v = Number(w.value_irt) || 0; const share = Math.round(v / total * 100); return `<tr><td><div class="coin"><div class="coin-ic" style="background:${coinColor(w.currency)}22;color:${coinColor(w.currency)};border:1px solid ${coinColor(w.currency)}55">${(w.currency || '?').slice(0, 3)}</div><b>${w.currency}</b></div></td><td class="mono">${w.balance}</td><td class="mono">${fmt(w.price_irt || 0)}</td><td class="mono"><b>${fmt(v)}</b></td><td><div style="background:#1e293b;border-radius:8px;height:8px;min-width:80px"><div style="width:${share}%;height:8px;border-radius:8px;background:linear-gradient(90deg,#22c55e,#a3e635)"></div></div><small style="color:var(--muted)">${share}%</small></td></tr>`; }).join('') || '<tr><td colspan=5>No coins.</td></tr>';
}
$('#posSearch').oninput = renderPositions;
$('#refreshPos').onclick = () => loadWalletsOrders(false);

function renderOrders() {
  const f = $('#orderFilter').value;
  const rows = state.orders.filter(o => f === 'all' || o.status === f);
  $('#ordersCount').textContent = state.connected ? (rows.length + ' orders') : (state.connMsg || 'no connection');
  const pill = (s) => ['Active', 'New', 'Inactive'].includes(s) ? '<span class="pill green">open</span>' : s === 'Done' ? '<span class="pill blue">done</span>' : '<span class="pill red">' + String(s).toLowerCase() + '</span>';
  if (!state.connected) {
    $('#ordersTable').innerHTML = `<tr><td colspan=7 style="text-align:center;color:var(--muted);padding:22px">No data — connect your Nobitex API first.</td></tr>`;
    return;
  }
  const tstr = (t) => String(t || '').slice(0, 16).replace('T', ' ');
  $('#ordersTable').innerHTML = rows.map(o => `<tr><td class="mono">#${o.id}</td><td><b>${o.pair || o.symbol || '–'}</b></td><td>${o.side === 'sell' ? '<span style="color:#f87171">SELL ↓</span>' : '<span style="color:#4ade80">BUY ↑</span>'}</td><td class="mono">${fmt(o.price)}</td><td class="mono">${o.amount}</td><td>${pill(o.status)}</td><td style="color:var(--muted);font-size:12px">${tstr(o.time)}</td></tr>`).join('') || '<tr><td colspan=7 style="text-align:center;color:var(--muted)">No orders yet. All calm.</td></tr>';
}
$('#orderFilter').onchange = renderOrders;
$('#refreshOrders').onclick = () => loadWalletsOrders(false);

// ---------- alerts ----------
async function loadAlerts() {
  const q = state.me.role === 'admin' ? `?accountId=${state.current.id}` : '';
  state.alerts = await api('/api/alerts' + q);
  $('#kpiAlerts').textContent = state.alerts.filter(a => a.is_active && !a.is_triggered).length;
  $('#alertsList').innerHTML = state.alerts.map(a => `<div style="background:#0a1122;border:1px solid var(--border);border-radius:12px;padding:12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
    <div style="flex:1;min-width:160px"><b>${esc(a.symbol)}</b> <span style="color:var(--muted);font-size:12px">${esc(a.cond)} ${fmt(a.price)}</span><br><small style="color:var(--muted)">${esc(a.note || 'no note')}</small><br>${a.is_triggered ? '<span class="pill red">hit! ✓</span>' : a.is_active ? '<span class="pill green">watching…</span>' : '<span class="pill">off</span>'}</div>
    <div class="actions"><button class="btn btn-ghost btn-sm" onclick="toggleAlert(${a.id},${a.is_active ? 0 : 1})">${a.is_active ? 'Pause' : 'On'}</button><button class="btn btn-danger btn-sm" onclick="delAlert(${a.id})">Delete</button></div></div>`).join('') || '<div class="empty"><b>No alerts yet 🔔</b>Make one on the left. Bot will talk.</div>';
}
window.toggleAlert = async (id, v) => { await api('/api/alerts/' + id, { method: 'PUT', body: JSON.stringify({ is_active: !!v }) }); toast(v ? 'Alert is ON. We watch.' : 'Alert is OFF.'); loadAlerts(); };
window.delAlert = async (id) => { if (!confirm('Delete this alert?')) return; await api('/api/alerts/' + id, { method: 'DELETE' }); loadAlerts(); };
$('#addAlertBtn').onclick = async () => {
  try {
    await api('/api/alerts', { method: 'POST', body: JSON.stringify({ account_id: state.current.id, symbol: $('#alSymbol').value, cond: $('#alCond').value, price: $('#alPrice').value, note: $('#alNote').value }) });
    $('#alPrice').value = ''; $('#alNote').value = '';
    toast('Alert is ON! Bot will tell you. 🔔'); loadAlerts();
  } catch (e) { toast(e.message, true); }
};

// ---------- access (admin) ----------
async function loadAccess() {
  state.accounts = await api('/api/accounts');
  const openCounts = (await api('/api/agent/live/open-counts').catch(() => ({ counts: {} }))).counts || {};
  $('#accessTable').innerHTML = state.accounts.map(a => `<tr>
    <td><b>${esc(a.name)}</b><br><span class="badge-role ${esc(a.role)}">${esc(a.role)}</span></td>
    <td class="mono">@${esc(a.panel_username)}</td>
    <td><span class="mono masked" id="pw-${a.id}">••••••</span> <button class="btn btn-ghost btn-sm" onclick="showPw(${a.id})">see</button></td>
    <td class="mono" style="max-width:130px;overflow:hidden;text-overflow:ellipsis">${a.api_key_masked ? ('🔑 ' + a.api_key_masked + (a.api_secret_set ? ' +secret ✓' : '')) : (a.nobitex_token ? a.nobitex_token.slice(0, 8) + '…' + a.nobitex_token.slice(-4) : '<span style="color:var(--muted)">none</span>')}</td>
    <td class="mono" style="max-width:110px;overflow:hidden;text-overflow:ellipsis">${a.telegram_bot_token ? 'set ✓' : '<span style="color:var(--muted)">no</span>'}</td>
    <td class="mono">${a.telegram_chat_id || '<span style="color:var(--muted)">no</span>'}</td>
    <td>${a.role === 'admin' ? '<span class="pill green">Full access</span>' : `<button class="btn btn-ghost btn-sm" onclick="toggleResearch(${a.id},${a.can_view_research ? 0 : 1})" aria-label="${a.can_view_research ? 'Remove' : 'Give'} Paper and Backtest access for ${esc(a.name)}">${a.can_view_research ? 'Paper + Backtest on' : 'Paper + Backtest off'}</button>`}</td>
    <td><button class="switch ${a.is_active ? 'on' : ''}" onclick="toggleUser(${a.id},${a.is_active ? 0 : 1})" title="on/off"></button></td>
    <td><div class="actions"><button class="btn btn-ghost btn-sm" onclick="editAcct(${a.id})">Edit</button><button class="btn btn-ghost btn-sm" onclick="checkConn(${a.id})">Check ✓</button><button class="btn btn-ghost btn-sm" onclick="testBot(${a.id})">Test ✈</button>${openCounts[a.id] ? `<button class="btn btn-ghost btn-sm" style="border-color:#ef4444;color:#fca5a5" onclick="forceCloseAccount(${a.id})">Close ${openCounts[a.id]} live</button>` : ''}</div></td></tr>`).join('');
}
window.checkConn = async (id) => {
  toast('Checking Nobitex…');
  try {
    const w = await api(`/api/accounts/${id}/wallets`);
    toast(w.connected ? `Live! ${w.wallets.length} coins found. ✓` : (w.message || 'No connection.'), !w.connected);
  } catch (e) { toast(e.message, true); }
};
window.showPw = async (id) => { const a = state.accounts.find(x => x.id === id); const el = $('#pw-' + id); el.textContent = el.textContent.includes('•') ? (a.panel_password_plain || '(hidden — reset it)') : '••••••'; };
window.toggleUser = async (id, v) => { await api('/api/accounts/' + id, { method: 'PUT', body: JSON.stringify({ is_active: !!v }) }); toast(v ? 'User is ON.' : 'User is OFF.'); loadAccess(); };
window.toggleResearch = async (id, enabled) => {
  try { await api(`/api/accounts/${id}/research-access`, { method: 'PUT', body: JSON.stringify({ enabled: !!enabled }) }); toast(enabled ? 'Research pages enabled for this account.' : 'Research pages hidden for this account.'); loadAccess(); }
  catch (e) { toast(e.message, true); }
};
window.testBot = async (id) => { toast('Sending test…'); const r = await api(`/api/accounts/${id}/test-telegram`, { method: 'POST' }); toast(r.ok ? 'Test is sent! Check Telegram. ✈' : 'No bot yet. Add bot + chat first.', !r.ok); };
let editingId = null;
window.editAcct = (id) => {
  const a = state.accounts.find(x => x.id === id); editingId = id;
  $('#acctModalTitle').textContent = 'Edit: ' + a.name;
  $('#fName').value = a.name; $('#fToken').value = a.nobitex_token || ''; $('#fKey').value = a.api_key_masked ? '(saved — type to replace)' : ''; $('#fSecret').value = ''; $('#fUser').value = a.panel_username;
  $('#fPass').value = ''; $('#fBot').value = a.telegram_bot_token || ''; $('#fChat').value = a.telegram_chat_id || '';
  $('#oncePass').style.display = 'none'; $('#acctModal').classList.add('show');
};
$('#openAddAcct').onclick = () => { editingId = null; $('#acctModalTitle').textContent = 'Add Nobitex account'; ['fName', 'fToken', 'fKey', 'fSecret', 'fUser', 'fPass', 'fBot', 'fChat'].forEach(i => $('#' + i).value = ''); $('#oncePass').style.display = 'none'; $('#acctModal').classList.add('show'); };
$('#closeAcctModal').onclick = () => $('#acctModal').classList.remove('show');
$('#saveAcctBtn').onclick = async () => {
  $('#acctErr').classList.remove('show');
  try {
    if (editingId) {
      const keyVal = $('#fKey').value.trim();
      await api('/api/accounts/' + editingId, { method: 'PUT', body: JSON.stringify({ name: $('#fName').value, nobitexToken: $('#fToken').value, ...(keyVal && !keyVal.startsWith('(saved') ? { apiKey: keyVal } : {}), ...($('#fSecret').value.trim() ? { apiSecret: $('#fSecret').value.trim() } : {}), telegramBotToken: $('#fBot').value, telegramChatId: $('#fChat').value, ...( $('#fPass').value ? { panelPassword: $('#fPass').value } : {}) }) });
      toast('Saved! User got a Telegram news. ✓'); $('#acctModal').classList.remove('show'); loadAccounts(); loadAccess();
    } else {
      const j = await api('/api/accounts', { method: 'POST', body: JSON.stringify({ name: $('#fName').value, nobitexToken: $('#fToken').value, apiKey: $('#fKey').value.trim(), apiSecret: $('#fSecret').value.trim(), panelUsername: $('#fUser').value, panelPassword: $('#fPass').value, telegramBotToken: $('#fBot').value, telegramChatId: $('#fChat').value }) });
      const el = $('#oncePass'); el.style.display = 'block'; el.innerHTML = `New user is ready! 🎉<br>Username: <b>${j.account.panel_username}</b><br>Password: <b>${j.oncePassword}</b><br>Write it down now.`;
      toast('New user is made! 🎉'); loadAccounts(); loadAccess();
    }
  } catch (e) { const el = $('#acctErr'); el.textContent = e.message; el.classList.add('show'); }
};

// ---------- trading agent (paper + live) ----------
let agentData = null;
async function loadAgent() {
  if (!state.current) return;
  try {
    agentData = await api('/api/agent/status?accountId=' + state.current.id + '&market=' + encodeURIComponent(state.focus));
    state.focus = agentData.market || state.focus;
    renderDashboardTrading(agentData);
    if (state.me?.role === 'admin' || state.me?.canResearch) renderPaper();
    renderLive();
  } catch (e) { /* market may nap; keep old numbers */ }
}
function renderDashboardTrading(d) {
  if (!d || !$('#dashLiveState')) return;
  const live = d.live || {}, paper = d.paper || {};
  $('#dashLiveState').textContent = live.paused ? 'Paused' : live.enabled ? 'Running' : 'Off';
  $('#dashLiveState').dataset.tone = live.paused ? 'warn' : live.enabled ? 'good' : 'neutral';
  $('#dashLiveDetail').textContent = live.paused ? (live.pausedWhy || 'New entries paused') : live.enabled ? `${(d.watchlist || []).length} watched coins` : 'New entries disabled';
  $('#dashLiveOpen').textContent = String((live.opens || []).filter(p => p.wallet === 'margin').length);
  $('#dashPaperBalance').textContent = paper.total != null && Number.isFinite(Number(paper.total)) ? `${Number(paper.total).toFixed(2)} USDT` : '–';
}
// live view: refresh agent pages every 60s so open trades appear by themselves
setInterval(() => {
  if (!state.token || !state.current) return;
  const paperShown = $('#page-paper')?.classList.contains('show');
  const liveShown = $('#page-live')?.classList.contains('show');
  if (paperShown || liveShown) loadAgent();
}, 60000);
function gradeBadge(a) {
  if (a.grade === 'A+') return `<span class="pill ${a.bias === 'Long' ? 'green' : 'red'}">A+ ${a.bias.toUpperCase()}</span>`;
  return `<span class="pill">SKIP · ${a.bias}</span>`;
}
function opensHtml(opens) {
  if (!opens || !opens.length) return '<div style="color:var(--muted);font-size:13px">no trade now</div>';
  return opens.map(o => {
    const coin = (o.market || 'BTCUSDT').replace('USDT', '');
    const rem = o.remaining_btc || o.size_btc;
    const cur = o.px > 0 ? o.px : o.entry_price;
    const pnl = o.side === 'buy' ? rem * (cur - o.entry_price) : rem * (o.entry_price - cur);
    const mins = Math.max(0, Math.round((Date.now() - new Date(String(o.opened_at).replace(' ', 'T') + 'Z').getTime()) / 60000)); // DB time is UTC
    const tag = o.tp1_done ? ' · WIN-1' : '';
    const brain = (o.ml_pwin === null || o.ml_pwin === undefined) ? '' : ` · 🧠${Math.round(o.ml_pwin * 100)}%`;
    const col = pnl >= 0 ? '#4ade80' : '#f87171';
    const chk = o.exch_pos_id ? ` <button class="btn btn-ghost btn-sm" data-receipt="${o.id}" title="Nobitex position #${o.exch_pos_id}">🔍</button>` : '';
    return `<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;background:#0a1122;border:1px solid var(--border);border-radius:10px;padding:8px 12px;font-size:13px"><b>${o.side === 'buy' ? 'BUY' : 'SELL'} ${coin}</b><span class="mono">${rem.toFixed(6)}</span><span style="color:var(--muted)">in ${fmt(o.entry_price)} · ${mins}m</span><b style="color:${col}">${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)}</b><small style="color:var(--muted)">${tag}${brain}</small>${chk}</div>`;
  }).join('');
}
// ---- Real history: closed live trades, full width. Every number here is the stored row
// (PNL straight from Nobitex at close), so the table and the chart always agree. ----
const HIST_SKIP = new Set(['reset', 'not-filled', 'no-protection']);
function histJson(s) { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } }
const histDate = (s) => {
  if (!s) return null;
  const d = new Date(String(s).replace(' ', 'T') + (/Z|[+]/.test(String(s)) ? '' : 'Z'));
  return isNaN(d) ? null : d;
};
const histTz = (d, o) => d ? d.toLocaleString('en-GB', { timeZone: 'Asia/Tehran', ...o }) : '–';
const histUTC = (d, o) => d ? d.toLocaleString('en-GB', { timeZone: 'UTC', ...o }) : '–';
const hhmm = { hour: '2-digit', minute: '2-digit', hour12: false };
function heldFor(a, b) {
  const A = histDate(a), B = histDate(b);
  if (!A || !B) return '–';
  const m = Math.round((B - A) / 60000);
  if (m < 1) return '<1m';
  return m < 60 ? m + 'm' : (m / 60).toFixed(m < 600 ? 1 : 0).replace('.0', '') + 'h';
}
const signed = (v, d = 3) => (v >= 0 ? '+' : '') + Number(v).toFixed(d);
function strategyLabel(key) { return ({ auto: 'Auto · baseline exit', dip: 'Dip · TP 1 / SL 4', dip_bal: 'Dip · Balanced', dip_wide: 'Dip · Wide', rally_short: 'Rally Short', rally: 'Rally Short' })[key] || stagedCatalog?.find(x => x.key === key)?.label || key || 'Unknown'; }
const pctSigned = (v) => (v >= 0 ? '+' : '') + Number(v).toFixed(2) + '%';
function tradesHtml(rows) {
  const pnlOf = (r) => Number(r.pnl_usdt != null ? r.pnl_usdt : (histJson(r.exch_json).pnl || 0));
  const feesOf = (r) => Number(histJson(r.exch_json).fees || 0);
  const closed = rows.filter(r => r.status !== 'open' && !HIST_SKIP.has(String(r.close_reason || '')));
  const openRows = rows.filter(r => r.status === 'open');
  const net = closed.reduce((s, r) => s + pnlOf(r), 0);
  const wins = closed.filter(r => pnlOf(r) > 0).length;
  const fees = closed.reduce((s, r) => s + feesOf(r), 0);
  const holds = closed.map(r => { const A = histDate(r.opened_at), B = histDate(r.closed_at); return A && B ? (B - A) / 60000 : 0; }).filter(m => m > 0);
  const avgMin = holds.length ? holds.reduce((a, b) => a + b, 0) / holds.length : null;
  const avgHold = avgMin == null ? null : (avgMin < 60 ? Math.round(avgMin) + 'm' : (avgMin / 60).toFixed(1).replace('.0', '') + 'h');
  const chip = (label, value, color) => `<span class="hist-chip">${label} <b${color ? ` style="color:${color}"` : ''}>${value}</b></span>`;
  if ($('#liveHistKpis')) $('#liveHistKpis').innerHTML = [
    chip('Trades', String(closed.length)),
    chip('Won', closed.length ? `${wins} / ${closed.length}` : '–', closed.length ? (wins * 2 >= closed.length ? '#86efac' : '#fca5a5') : null),
    chip('Total', closed.length ? `${signed(net)} USDT` : '–', net >= 0 ? '#4ade80' : '#f87171'),
    chip('Fees', fees ? fees.toFixed(3) + ' USDT' : '–'),
    chip('Avg hold', avgHold || '–'),
    openRows.length ? chip('Open now', String(openRows.length), '#7dd3fc') : '',
  ].join('');
  if ($('#liveHistSub')) $('#liveHistSub').textContent = closed.length
    ? `${closed.length} closed trade${closed.length === 1 ? '' : 's'} · every one opened by the agent on your margin wallet · total ${signed(net)} USDT`
    : 'No closed live trade yet — the first one appears here the moment it closes.';
  if (!rows.length) return '<tr><td class="hist-empty" colspan="9"><b>No live trade yet</b>The agent opens a real trade only when the setup is A+. When it closes, the full record lands here with its Nobitex position id.</td></tr>';
  return rows.map(r => {
    const x = histJson(r.exch_json);
    const coin = String(r.market || 'BTCUSDT').replace('USDT', '');
    const open = r.status === 'open';
    const skip = HIST_SKIP.has(String(r.close_reason || ''));
    const d = histDate(open ? r.opened_at : (r.closed_at || r.opened_at));
    const entry = Number(r.entry_price) || 0;
    const exit = x.exit != null ? Number(x.exit) : null;
    const qty = Number(r.size_btc || 0);
    const notional = entry * qty;
    const lev = Number(r.leverage || x.leverage || 1) || 1;
    const pnl = open ? null : (r.pnl_usdt != null ? Number(r.pnl_usdt) : (x.pnl != null ? Number(x.pnl) : 0));
    const pct = open ? null : (x.pnlPct != null ? Number(x.pnlPct) : (notional > 0 ? pnl / (notional / lev) * 100 : null));
    const col = skip ? 'var(--muted)' : (pnl == null ? 'var(--muted)' : (pnl >= 0 ? '#4ade80' : '#f87171'));
    const reason = String(r.close_reason || (open ? 'running' : '–')).replace(/-/g, ' ');
    const badge = open ? '<span class="hist-badge open">● OPEN</span>'
      : skip ? `<span class="hist-badge skip">${esc(reason.toUpperCase())}</span>`
        : pnl > 0 ? '<span class="hist-badge win">▲ WIN</span>'
          : pnl < 0 ? '<span class="hist-badge loss">▼ LOSS</span>'
            : '<span class="hist-badge skip">FLAT</span>';
    const moveTxt = (exit != null && entry > 0) ? pctSigned((exit / entry - 1) * 100) + ' price' : (open ? 'running' : '–');
    return `<tr>`
      + `<td><div class="hist-when">${histTz(d, { day: '2-digit', month: 'short' })} · ${histTz(d, hhmm)}</div><div class="hist-sm">Tehran · ${histUTC(d, hhmm)} UTC</div></td>`
      + `<td><div class="hist-coin">${coin}</div><div class="hist-sm"><span class="hist-side ${r.side === 'sell' ? 'sell' : 'buy'}">${r.side === 'sell' ? 'SHORT' : 'LONG'}</span> · ${lev}x</div></td>`
      + `<td><b>${esc(strategyLabel(r.variant || r.strategy))}</b><div class="hist-sm">1h signal</div></td>`
      + `<td><div class="mono">${fmt(entry)}${exit != null ? ' → ' + fmt(exit) : ''}</div><div class="hist-sm">${moveTxt}</div></td>`
      + `<td><div class="mono">${notional.toFixed(2)} USDT</div><div class="hist-sm">${qty.toFixed(2)} ${coin} · margin ${(notional / lev).toFixed(2)}</div></td>`
      + `<td><div>${open ? 'open' : heldFor(r.opened_at, r.closed_at)}</div><div class="hist-sm">from ${histTz(histDate(r.opened_at), hhmm)}</div></td>`
      + `<td class="ta-r"><div class="hist-pnl" style="color:${col}">${pnl == null ? 'running…' : signed(pnl, 4) + ' USDT'}</div><div class="hist-sm">${pct == null ? 'unrealized' : pctSigned(pct) + ' on margin'}</div></td>`
      + `<td>${badge}<div class="hist-sm">${esc(reason)}</div></td>`
      + `<td class="ta-r">${r.exch_pos_id ? `<button class="hist-proof" data-receipt="${r.id}" title="Read it from Nobitex: position #${r.exch_pos_id}">🔍</button><div class="hist-sm mono">#${r.exch_pos_id}</div>` : '<span class="hist-sm">–</span>'}</td>`
      + `</tr>`;
  }).join('');
}
// ---- Nobitex receipt: what the exchange itself says about a live trade (read-only) ----
// Nobitex times are UTC in the API; the owner's clock is Tehran (UTC+3:30).
const tehran = (iso) => {
  if (!iso) return '–';
  const d = new Date(String(iso).replace(' ', 'T') + (String(iso).includes('Z') || /[+]/.test(String(iso)) ? '' : 'Z'));
  if (isNaN(d)) return String(iso);
  return d.toLocaleString('en-GB', { timeZone: 'Asia/Tehran', hour12: false }) + ' Tehran';
};
let rcptId = null;
async function showReceipt(id) {
  rcptId = id;
  $('#rcptBody').innerHTML = '<span style="color:var(--muted)">asking Nobitex…</span>';
  $('#rcptModal').classList.add('show');
  try {
    const d = await api(`/api/agent/receipt/${id}?accountId=${state.current.id}`);
    renderReceipt(d);
  } catch (e) {
    $('#rcptBody').innerHTML = `<div class="err">${esc(e.message)}</div>`;
  }
}
function renderReceipt(d) {
  const t = d.trade, x = d.exchange, s = d.stored || {};
  const pnl = x && x.status !== 'Open' ? x.pnl : Number(t.pnl || 0);
  const pct = x && x.pnlPct ? x.pnlPct : (s.pnlPct || 0);
  const col = pnl >= 0 ? '#4ade80' : '#f87171';
  const coin = (t.market || '').replace('USDT', '');
  $('#rcptTitle').innerHTML = `${coin} margin ${t.side === 'sell' ? 'SHORT' : 'LONG'} · Nobitex position <span class="mono">#${t.exch_pos_id}</span>`;
  const row = (k, v) => `<tr><td style="color:var(--muted);padding:3px 10px 3px 0;white-space:nowrap">${k}</td><td class="mono">${v}</td></tr>`;
  const fills = (d.fills && d.fills.length)
    ? `<div style="margin-top:10px"><b>Fills on Nobitex (${d.fills.length})</b><div style="overflow:auto;max-height:200px;margin-top:6px"><table><thead><tr><th>Time (UTC)</th><th>Side</th><th>Price</th><th>Amount</th><th>Total USDT</th><th>Fee USDT</th><th>Trade ID</th></tr></thead><tbody>`
      + d.fills.map(f => `<tr><td class="mono">${String(f.at || '').slice(0, 19).replace('T', ' ')}</td><td>${f.side === 'buy' ? '<span style="color:#4ade80">BUY</span>' : '<span style="color:#f87171">SELL</span>'}</td><td class="mono">${f.px}</td><td class="mono">${f.amount}</td><td class="mono">${f.total}</td><td class="mono">${f.feeUsdt}</td><td class="mono">${f.id}</td></tr>`).join('')
      + `</tbody></table></div><small style="color:var(--muted)">Fees on these fills: ${d.feeTotal || 0} USDT (Nobitex charges a buy's fee in coin and a sell's fee in USDT).</small></div>`
    : '<div style="margin-top:10px;color:var(--muted)">Nobitex did not return the individual fills for this trade (too old for the fills list, or the API is busy). The position record above is still Nobitex\'s own.</div>';
  const wallet = (t.wallet_before > 0 || t.wallet_after > 0 || d.wallet != null)
    ? `<tr><td style="color:var(--muted);white-space:nowrap">Margin wallet</td><td class="mono">${t.wallet_before > 0 ? Number(t.wallet_before).toFixed(2) + ' USDT before' : '–'} → ${t.wallet_after > 0 ? Number(t.wallet_after).toFixed(2) + ' USDT after' : '–'}${d.wallet != null ? ` <small style="color:var(--muted)">(now ${Number(d.wallet).toFixed(2)})</small>` : ''}</td></tr>`
    : '';
  $('#rcptBody').innerHTML = `
    <div class="big" style="color:${col};margin:2px 0 10px">${pnl >= 0 ? '+' : ''}${Number(pnl).toFixed(4)} USDT${pct ? ` <small style="color:var(--muted);font-size:13px">(${pct > 0 ? '+' : ''}${pct}% on the margin)</small>` : ''}</div>
    <table style="font-size:13px">
      ${row('Panel entry / exit', `${fmt(x ? x.entry : t.entry)} → ${x && x.exit ? fmt(x.exit) : '–'}`)}
      ${row('Closed by', esc(t.reason || (x && x.status) || '–'))}
      ${row('Margin put in', x && x.collateral ? `${x.collateral} USDT × ${x.leverage}x = ${(x.collateral * x.leverage).toFixed(2)} USDT notional` : (s.collateral ? `${s.collateral} USDT × ${s.leverage}x` : '–'))}
      ${row('Opened', tehran(x ? x.openedAt : (s.openedAt || t.opened_at)))}
      ${row('Closed', tehran(x ? x.closedAt : (s.closedAt || t.closed_at)))}
      ${wallet}
      ${row('Nobitex status now', x ? `<b>${esc(x.status)}</b>` : '<span style="color:#fca5a5">not readable right now</span>')}
      ${row('OCO order IDs', esc(t.oco_ids || '–'))}
    </table>
    ${fills}
    <div style="margin-top:10px;color:var(--muted);font-size:12px">Asked Nobitex at ${tehran(d.at)}. ${x ? 'This position is the exchange\'s own record — it is there even if this panel is off.' : ''}</div>`;
}
document.addEventListener('click', (e) => {
  const id = e.target?.dataset?.receipt;
  if (id) showReceipt(Number(id));
});
if ($('#closeRcpt')) $('#closeRcpt').onclick = () => $('#rcptModal').classList.remove('show');
if ($('#rcptRefresh')) $('#rcptRefresh').onclick = () => { if (rcptId) showReceipt(rcptId); };

async function agentTrades(mode) {
  try { return await api(`/api/agent/trades?accountId=${state.current.id}&mode=${mode}`); }
  catch { return []; }
}
function levelsHtml(a) {
  if (a.grade !== 'A+') return `<small style="color:var(--muted)">${a.reason || 'No setup. Rules say wait.'}</small>`;
  return `<div class="mono" style="font-size:12.5px;line-height:1.9">in ≈ <b>${fmt(+a.entry.toPrecision(6))}</b> · stop <b style="color:#f87171">${fmt(+a.sl.toPrecision(6))}</b><br>target <b style="color:#4ade80">${fmt(+a.tp1.toPrecision(6))}</b> · max 48h<br><span style="color:var(--muted)">${a.setup === 'panic' ? 'Panic Dip — sell-off bounce (max 2x)' : 'Trend Dip — RSI dip in uptrend'} (levels re-set from real entry)</span></div>`;
}
function checksHtml(a) {
  if (!a.checks || !a.checks.length) return '<small style="color:var(--muted)">waiting market…</small>';
  return a.checks.map(c => `<div style="display:flex;gap:8px;align-items:center"><span style="flex:1">${c.name}</span><span style="color:${c.ok ? '#4ade80' : '#f87171'}">${c.ok ? '✓' : '✗'}</span></div>`).join('');
}
function fillMarkets(sel, watchlist, current) {
  const el = $(sel);
  el.innerHTML = (watchlist && watchlist.length ? watchlist : ['BTCUSDT']).map(m => `<option value="${m}">${m.replace('USDT', '')} / USDT</option>`).join('');
  el.value = current;
}
let labBusy = false;
function labRulesText(v) {
  const r = v.rules || {};
  if (v.id === 'short') return `1h · coin + BTC below EMA200/1200 · RSI > ${r.rsiAbove} · TP ${r.takeProfitAtr} ATR / SL ${r.stopLossAtr} ATR · ${r.maxHold}`;
  if (v.id === 'downdip') return `1h · coin + BTC below EMA200/1200 · RSI ${r.rsiFrom}–${r.rsiBelow} · TP ${r.takeProfitAtr} ATR / SL ${r.stopLossAtr} ATR · ${r.maxHold}`;
  if (v.id === 'mr15') return `15m · above EMA${r.ema} · below BB(${r.bollinger}) · RSI < ${r.rsiBelow} · ADX < ${r.adxBelow} · TP ${r.takeProfitPct}% / SL ${r.stopLossPct}%`;
  if (v.id === 'grid15') return `15m · above EMA${r.ema} · ${r.spacing} spacing · ${r.maxLevels} levels × ${r.capitalPerLevelPct}% · TP ${r.takeProfitPct}% / stop ${r.catastrophicStopPct}%`;
  return `1h · trend: above EMA200/1200 + RSI < ${r.trend} · panic: RSI < ${r.panic || 'OFF'} · TP ${r.takeProfitAtr} ATR / SL ${r.stopLossAtr} ATR · ${r.maxHold}`;
}
function labScopeText(v, pipe) {
  if (['base', 'bal', 'wide'].includes(v.id)) return '<span class="pill">Paper</span> <span class="pill blue">Backtest</span> <span class="pill green">Built-in Live</span>';
  if (v.id === 'short') return '<span class="pill">Paper</span> <span class="pill blue">Backtest</span> <span class="pill green">Live when Shorts ON</span>';
  const p = pipe?.find(x => x.id === v.id);
  return `<span class="pill">Paper</span> ${p ? '<span class="pill blue">Backtest</span>' : ''} ${p?.liveReady ? '<span class="pill green">Available for selected Live accounts</span>' : '<span class="pill">Not Live</span>'}`;
}
async function loadLab() {
  if (labBusy || !$('#labBoard')) return;
  labBusy = true;
  try {
    const L = await api('/api/lab', { quiet: true });
    const last = L.last ? `last scan ${String(L.last.at).slice(11, 16)} UTC · ${L.last.coins} coins` : 'first scan within a few minutes of start';
    $('#labHead').textContent = `${L.enabled ? 'ON' : 'OFF'} · ${last} · ${L.totals.n || 0} lab trades (${L.totals.open || 0} open) · ${L.lessons} real lessons for Trade Man`;
    const admin = state.me && state.me.role === 'admin';
    $('#labBoard').innerHTML = L.variants.map(v => `<tr><td><b>${esc(v.label)}</b><small class="lab-rule-summary">${esc(labRulesText(v))}</small></td><td><div class="lab-scope">${labScopeText(v, L.pipeline)}</div></td><td>${v.n}</td><td>${v.open}</td><td>${v.winRate == null ? '–' : v.winRate.toFixed(0) + '%'}</td>`
      + `<td style="color:${posCol(v.avgPct)}">${v.n ? (v.avgPct >= 0 ? '+' : '') + v.avgPct.toFixed(2) + '%' : '–'}</td><td style="color:${posCol(v.sumPct)}">${v.n ? (v.sumPct >= 0 ? '+' : '') + v.sumPct.toFixed(1) + '%' : '–'}</td>`
      + `<td style="color:${v.better ? '#4ade80' : /worse/.test(v.verdict) ? '#f87171' : 'var(--muted)'}">${esc(v.verdict)}</td>`
      + `<td><div class="lab-actions">${['base', 'bal', 'wide', 'short'].includes(v.id) ? `<button class="btn btn-ghost btn-sm" data-lab-backtest="${v.id}">Open in Backtest</button>` : L.pipeline?.some(p => p.id === v.id) ? `<button class="btn btn-ghost btn-sm" data-lab-backtest="${v.id}">Open in Backtest</button><span class="pill ${L.pipeline.find(p => p.id === v.id)?.liveReady ? 'green' : 'blue'}">${L.pipeline.find(p => p.id === v.id)?.liveReady ? 'Live-approved' : L.pipeline.find(p => p.id === v.id)?.backtestId ? 'Backtested' : 'Staged only'}</span>` : admin ? `<button class="btn btn-ghost btn-sm" data-lab-stage="${v.id}">Stage to Backtest</button>` : '<span class="lab-unavailable">Admin can stage</span>'}</div></td></tr>`).join('');
    const kinds = { live: '<span class="pill green">LIVE</span>', margin: '<span class="pill blue">margin</span>', 'lab-only': '<span class="pill">lab-only</span>' };
    const cs = L.coins || [];
    $('#labCoinCount').textContent = `${cs.length} coins · ${cs.filter(c => c.kind === 'live').length} live · ${cs.filter(c => c.kind === 'margin').length} paper-only margin · ${cs.filter(c => c.kind === 'lab-only').length} lab-only`;
    $('#labCoins').innerHTML = cs.map(c => `<tr><td><b>${esc(c.coin)}</b></td><td>${kinds[c.kind] || esc(c.kind)}</td><td class="mono">${c.vol == null ? '–' : Math.round(c.vol).toLocaleString('en-US')}</td>`
      + `<td>${c.trades}</td><td>${c.open || ''}</td><td>${c.winRate == null ? '–' : c.winRate.toFixed(0) + '%'}</td><td style="color:${posCol(c.avgPct)}">${c.avgPct == null ? '–' : (c.avgPct >= 0 ? '+' : '') + c.avgPct.toFixed(2) + '%'}</td></tr>`).join('')
      || '<tr><td colspan=7 style="color:var(--muted)">coin list loads with the first lab scan</td></tr>';
    const B = L.brain;
    $('#labBrain').innerHTML = `🧠 <b>Trade Man on lab trades:</b> ${B.n} win guesses made before the trade closed · `
      + (B.proven ? '<span style="color:#4ade80">PROVEN better than plain guessing — it may now help the live agent</span>'
        : `<span style="color:var(--muted)">not proven yet (${B.n < L.minTrades ? `needs ${L.minTrades}+ guesses` : `skill ${B.skill.toFixed(3)} ≤ 0`}) — it only watches</span>`);
    $('#labTrades').innerHTML = L.recent.map(t => `<tr><td class="mono">${new Date(t.opened_at).toISOString().slice(5, 16).replace('T', ' ')}</td><td>${esc(t.variant)}</td><td><b>${esc(t.market.replace('USDT', ''))}</b></td>`
      + `<td style="color:${t.setup === 'panic' ? '#fbbf24' : t.setup === 'rally' ? '#f87171' : '#4ade80'}">${t.setup === 'panic' ? 'Panic' : t.setup === 'rally' ? 'Short' : t.setup === 'down' ? 'Down Dip' : t.setup === 'mean-reversion' ? '15m Mean Reversion' : t.setup === 'grid-level' ? '15m Grid Level' : 'Trend'}</td><td class="mono">${fmt(+Number(t.entry).toPrecision(6))}</td><td class="mono">${fmt(+Number(t.tp).toPrecision(6))}</td><td class="mono">${fmt(+Number(t.sl).toPrecision(6))}</td>`
      + `<td style="color:${t.status === 'open' ? 'var(--muted)' : posCol(t.pct)}">${t.status === 'open' ? 'open' : `${esc(t.out)} ${(t.pct * 100).toFixed(2)}%`}</td><td>${t.ml_p == null ? '–' : Math.round(t.ml_p * 100) + '%'}</td></tr>`).join('')
      || '<tr><td colspan=9 style="color:var(--muted)">no lab trade yet — signals are rare (RSI dips); they come in bursts</td></tr>';
  } catch { $('#labHead').textContent = 'Paper Lab unavailable right now (restart the panel if it runs old code).'; }
  finally { labBusy = false; }
}
document.addEventListener('click', async (e) => {
  const id = e.target?.dataset?.labBacktest; if (!id) return;
  await loadPipelineChoices();
  const key = { bal: 'dip_bal', wide: 'dip_wide', short: 'rally_short', base: 'dip', t30: 'lab_t30', t36: 'lab_t36', p12: 'lab_p12', p18: 'lab_p18', nopanic: 'lab_nopanic', downdip: 'lab_downdip', mr15: 'lab_mr15', grid15: 'lab_grid15' }[id];
  if (!key) return;
  [...$('#btStrategy').options].forEach(o => { o.selected = o.value === key; });
  btStratTouched = true;
  syncBacktestSelection();
  showPage('backtest');
});
document.addEventListener('click', async (e) => {
  const id = e.target?.dataset?.labStage; if (!id) return;
  try { const r = await api('/api/lab/stage', { method: 'POST', body: JSON.stringify({ variant: id }) }); toast(`${r.label || id} is ready in Backtest.`); await loadPipelineChoices(); loadLab(); }
  catch (err) { toast(err.message, true); }
});
let ppChart = null, ppBusy = false;
const utcAgo = (iso) => { if (!iso) return '–'; const ms = Date.now() - new Date(String(iso).replace(' ', 'T') + (String(iso).includes('Z') ? '' : 'Z')).getTime(); const m = Math.round(ms / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
async function loadPaperSummary() {
  if (ppBusy || !state.current || !$('#ppEquity')) return;
  ppBusy = true;
  try {
    const [S, act, W] = await Promise.all([
      api(`/api/agent/paper/summary?accountId=${state.current.id}`, { quiet: true }),
      api(`/api/agent/activity?accountId=${state.current.id}&limit=60`, { quiet: true }).catch(() => []),
      api(`/api/agent/watch?accountId=${state.current.id}`, { quiet: true }).catch(() => null)]);
    $('#ppEquity').textContent = `${S.equity.toFixed(2)} USDT`;
    $('#ppEquity').style.color = posCol(S.pnl);
    $('#ppEquitySub').innerHTML = `started with ${S.start} · <b style="color:${posCol(S.pnl)}">${S.pnl >= 0 ? '+' : ''}${S.pnl.toFixed(2)} USDT (${S.pnlPct >= 0 ? '+' : ''}${S.pnlPct.toFixed(1)}%)</b> · cash ${S.cash.toFixed(2)}`;
    const T = S.trades;
    $('#ppTrades').textContent = T.n;
    $('#ppTradesSub').textContent = T.n ? `${T.winRate.toFixed(0)}% wins · avg ${T.avgPct >= 0 ? '+' : ''}${T.avgPct.toFixed(2)}% · best +${T.best.toFixed(1)}% · worst ${T.worst.toFixed(1)}%` + (T.old ? ` · ${T.old} old-strategy trades not counted` : '')
      : `none since ${String(S.resetAt || '').slice(0, 10) || 'start'} — signals are rare and come in bursts` + (T.old ? ` · ${T.old} old-strategy trades not counted` : '');
    const o = S.opens[0];
    $('#ppOpen').innerHTML = o ? `<span style="color:${o.side === 'sell' ? '#f87171' : '#4ade80'}">${o.side === 'sell' ? 'SHORT' : 'LONG'} ${esc(o.coin)}</span> <span style="color:${posCol(o.pnl)}">${o.pnl >= 0 ? '+' : ''}${o.pnl.toFixed(3)}</span>` : 'none';
    $('#ppOpenSub').textContent = o ? `x${o.lev} · entry ${fmt(+o.entry.toPrecision(6))} → now ${fmt(+o.now.toPrecision(6))} (${o.pnlPct >= 0 ? '+' : ''}${o.pnlPct.toFixed(2)}%) · target ${fmt(+o.tp.toPrecision(6))} · stop ${fmt(+o.sl.toPrecision(6))} · ${utcAgo(o.openedAt)}` + (S.opens.length > 1 ? ` · +${S.opens.length - 1} more` : '')
      : 'waiting for a signal (see the table below)';
    const next = Math.max(0, Math.round((S.nextScanAt - Date.now()) / 60000));
    $('#ppScan').textContent = utcAgo(S.lastRun);
    $('#ppScanSub').textContent = `next scan in ~${next} min · every 5 min · open trades checked every minute`;
    // per-coin: what each rule waits for
    if (W && W.rows) {
      const anySig = W.rows.some(r => r.grade === 'A+' || r.short === 'SHORT signal');
      $('#ppStatus').innerHTML = o ? `🟢 <b>In a paper trade</b> — the other coins wait until it closes (1 position per side).`
        : anySig ? '🟡 <b>A signal is on</b> — it opens at the next scan if the market check passes.'
        : `⏳ <b>No coin meets the rules right now — this is normal.</b> Longs need an uptrend dip (RSI < 33) or a panic (RSI < 15)${W.shorts ? '; shorts need coin + BTC downtrend and RSI > 70' : ''}. Paper trades the moment one appears.`;
      $('#ppWhy').innerHTML = W.rows.map(r => {
        const trend = r.up200 && r.up1200 ? '<span style="color:#4ade80">uptrend</span>' : !r.up200 && !r.up1200 ? '<span style="color:#f87171">downtrend</span>' : '<span style="color:#fbbf24">mixed</span>';
        return `<tr><td><b>${esc(r.coin)}</b></td><td class="mono">${r.price ? fmt(+Number(r.price).toPrecision(6)) : '–'}</td><td>${trend}</td><td class="mono">${r.rsi != null ? Number(r.rsi).toFixed(1) : '–'}</td>`
          + `<td>${r.grade === 'A+' ? '<b style="color:#4ade80">SIGNAL — buy</b>' : esc(r.why)}</td><td>${r.short == null ? '<span style="color:var(--muted)">off</span>' : r.short === 'SHORT signal' ? '<b style="color:#f87171">SIGNAL — short</b>' : esc(r.short)}</td>`
          + `<td style="color:${r.market === 'ok' ? '#4ade80' : '#fbbf24'}">${esc(r.market)}</td></tr>`;
      }).join('');
    }
    // activity
    $('#ppActivity').innerHTML = act.length ? act.map(x => `<div style="display:flex;gap:8px"><span class="mono" style="color:var(--muted);white-space:nowrap">${String(x.at).slice(5, 16)}</span><span>${esc(x.text)}</span></div>`).join('')
      : '<div style="color:var(--muted)">Nothing yet. Every paper/live open, close and skip (with its reason) shows up here.</div>';
    // wallet curve
    $('#ppChartSub').textContent = S.curve.length > 1 ? `${S.curve.length - 1} closed trades since ${String(S.resetAt || '').slice(0, 10)}` : `flat at ${S.equity.toFixed(2)} USDT — no closed paper trade since ${String(S.resetAt || '').slice(0, 10)}`;
    if (window.Chart) {
      const pts = S.curve.filter(p => p.t);
      if (pts.length < 2) pts.push({ t: new Date().toISOString(), eq: S.equity });
      const data = { labels: pts.map(p => String(p.t).slice(0, 10)), datasets: [{ data: pts.map(p => p.eq), borderColor: S.pnl >= 0 ? '#22C55E' : '#EF4444', backgroundColor: S.pnl >= 0 ? '#22C55E22' : '#EF444422', fill: true, tension: 0.15, pointRadius: pts.length > 40 ? 0 : 2, borderWidth: 2 }] };
      if (ppChart) ppChart.destroy();
      ppChart = new Chart($('#ppChart'), { type: 'line', data, options: { maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { ticks: { maxTicksLimit: 6 }, grid: { color: '#1e293b' } }, y: { grid: { color: '#1e293b' } } } } });
    }
  } catch (e) { $('#ppStatus').textContent = 'Paper summary unavailable (restart the panel if it runs old code).'; }
  finally { ppBusy = false; }
}
async function renderPaper() {
  if (!agentData) return;
  loadLab(); loadPaperSummary();
  const d = agentData, a = d.analysis || {};
  fillMarkets('#paperMarket', d.watchlist, d.market);
  $('#paperPrice').textContent = d.coin + '/USDT ' + (d.price ? fmt(Math.round(d.price)) : '–');
  $('#paperPill').textContent = `TEST — virtual ${Number(d.paper.usdt).toFixed(2)} USDT, no real money`;
  if ($('#paperUsdt')) $('#paperUsdt').textContent = Number(d.paper.usdt).toFixed(2) + ' USDT';
  if ($('#paperBtc')) $('#paperBtc').textContent = (d.paper.opens || []).length;
  if ($('#paperTotal')) { $('#paperTotal').textContent = '≈ ' + fmt(Math.round(d.paper.total)) + ' USDT total · today ' + (d.paper.dayPnl >= 0 ? '+' : '') + Number(d.paper.dayPnl).toFixed(3) + ` · ${d.paper.today || 0}/3 this coin`; }
  const pnl = Number(d.paper.dayPnl);
  if ($('#paperDayPnl')) { $('#paperDayPnl').textContent = (pnl >= 0 ? '+' : '') + pnl.toFixed(3) + ' USDT'; }
  if ($('#paperDayPnl')) { $('#paperDayPnl').style.color = pnl >= 0 ? '#4ade80' : '#f87171'; }
  $('#paperOpens').innerHTML = opensHtml(d.paper.opens);
  if ($('#paperSignal')) { $('#paperSignal').innerHTML = gradeBadge(a); }
  if (d.strategy) {
    $('#paperStratName').textContent = d.strategy.name;
    $('#paperHint').textContent = `Strategy: ${d.strategy.name} — ${d.strategy.rules} Paper = virtual money, same rules as live (whole wallet × ${d.strategy.lev}x, Panic Dip max 2x, 1 position). Scans every 5 min; open trades checked every minute at the live price.`;
  }
  if ($('#paperConf')) { $('#paperConf').textContent = (d.config.last_note || a.reason || '') + (d.pwin === null || d.pwin === undefined ? '' : ` · brain says ${Math.round(d.pwin * 100)}% win`); }
  $('#paperLevels').innerHTML = levelsHtml(a);
  $('#paperVotes').innerHTML = checksHtml(a);
  renderBrain(d);
}
function renderBrain(d) {
  const b = d.brain || {};
  const box = $('#brainBox');
  if (!box) return;
  const veto = b.vetoBelow ? Math.round(b.vetoBelow * 100) + '%' : '–';
  if (!b.n) box.innerHTML = `Empty head. Learns from closed trades + every Backtest run. Needs 10 lessons to start.`;
  else if (!b.ready) box.innerHTML = `<span class="pill blue">Learning · watch only</span> <b>${b.n}</b> fitted lessons · model #${b.version || 1}${b.updatedAt ? ' · updated ' + esc(String(b.updatedAt).slice(0, 16)) + ' UTC' : ''}.<br><small>${b.n < 150 ? 'Needs more lessons for a fair unseen-trade check.' : Number(b.skill) <= 0 ? `Held-out skill ${Number(b.skill).toFixed(3)}: below the baseline. It cannot veto a live trade.` : 'Held-out result passed; waiting for enough forward paper predictions before it can veto.'}</small>`;
  else box.innerHTML = `Alive. <b>${b.n}</b> lessons · ${b.acc === null || b.acc === undefined ? 'first live judgments pending' : ('past calls right <b>' + Math.round(b.acc * 100) + '%</b>')} · improve #${b.version || 1}${b.updatedAt ? ' · ' + String(b.updatedAt).slice(0, 16).replace('T', ' ') : ''}<br><small>Beat the base rate on the newest trades it never saw. Blocks setups under ${veto} win chance (break-even for the real win/loss sizes).</small>`;
  const tb = $('#trainBrainBtn');
  if (tb) tb.style.display = state.me.role === 'admin' ? '' : 'none';
}
$('#trainBrainBtn').onclick = async () => {
  try {
    setTimeout(pollProgress, 300);
    const r = await api('/api/agent/train', { method: 'POST' });
    toast(r.ok ? `Brain improved (#${r.version}) on ${r.n} lessons. ${r.acc == null ? 'No live calls judged yet.' : 'Past calls right ' + Math.round(r.acc * 100) + '%.'}` : ('Still learning. ' + (r.error || '')), !r.ok);
    loadAgent();
  } catch (e) { toast(e.message, true); }
};
async function renderLive() {
  if (!agentData) return;
  const d = agentData, a = d.analysis || {};
  if (marginMetaAccount !== state.current?.id) loadMarginMarkets();
  fillMarkets('#liveMarket', d.watchlist, d.market);
  fillMarkets('#cfgMarket', d.watchlist, d.market);
  $('#livePrice').textContent = d.coin + ' ' + (d.price ? fmt(Math.round(d.price)) + ' USDT' : '–');
  const t = $('#liveToggle');
  t.classList.toggle('on', !!d.live.enabled);
  const nCoins = (d.watchlist || []).length;
  $('#liveToggleLabel').textContent = d.live.enabled ? `Agent is ON — scanning ${nCoins} coins, real money` : 'Agent is OFF';
  $('#liveToggleSub').textContent = state.me?.role !== 'admin'
    ? `Admin manages live on/off and strategy switches. You can adjust leverage for enabled strategies below.`
    : d.hasApi
      ? (d.live.enabled ? `Checks all ${nCoins} watchlist coins every 5 min${d.live.shorts ? ' (long + short)' : ''}. News comes on Telegram.` : 'Turn ON to start. A+ setups only, each coin its own trade.')
      : 'No Nobitex API on this account. Add it in Access first.';
  $('#liveFree').textContent = d.live.freeUsdt === null ? 'no API' : ('margin wallet ' + Number(d.live.freeUsdt).toFixed(2) + ' USDT free');
  $('#liveBtc').textContent = (d.live.opens || []).length;
  $('#liveTotal').textContent = `margin wallet only · WHOLE wallet × ${d.live.lev}x (Panic Dip ${d.live.panicLev}x) · ${d.live.shorts ? 'LONG + SHORT' : 'LONG only'} · 1 position per side · ${d.live.strategyName}${d.live.paused ? ' · ⏸ PAUSED' : ''}`;
  const ss = d.live.shortStats || { n: 0, pnl: 0, wins: 0 };
  if ($('#shortInfo')) $('#shortInfo').textContent = ` Live shorts so far: ${ss.n} closed, ${ss.wins} wins, ${ss.pnl >= 0 ? '+' : ''}${Number(ss.pnl).toFixed(3)} USDT${ss.n < (d.live.shortGuardMin || 10) ? ` (guard checks after ${d.live.shortGuardMin || 10})` : ''}. 3-year test on your coins: longs 418 → longs + shorts 524 USDT from 10, same worst drop.`;
  $('#liveCoins').textContent = (d.watchlist || []).length + ' coins';
  $('#liveOpens').innerHTML = opensHtml(d.live.opens);
  const forceBtn = $('#forceCloseLive');
  if (forceBtn) {
    const count = d.forceCloseReady ? (d.live.opens || []).filter(p => p.wallet === 'margin').length : 0;
    forceBtn.style.display = state.me?.role === 'admin' && count ? '' : 'none';
    forceBtn.textContent = `Force close ${count} live position${count === 1 ? '' : 's'} for this account`;
    $('#forceCloseHint').textContent = !d.forceCloseReady ? 'Emergency close will appear after the panel restarts with the updated server.'
      : count ? 'Market exit can slip. New live entries pause; manual Nobitex positions are excluded.' : 'No agent margin positions are open for this account.';
  }
  $('#liveSignal').innerHTML = gradeBadge(a);
  $('#liveConf').textContent = (a.grade === 'A+' ? `in ${fmt(a.entry)} · stop ${fmt(a.sl)} · ${a.pattern || ''}` : (a.reason || ''));
  const pnl = Number(d.live.dayPnl);
  $('#liveDayPnl').textContent = (pnl >= 0 ? '+' : '') + pnl.toFixed(3) + ' USDT';
  $('#liveDayPnl').style.color = pnl >= 0 ? '#4ade80' : '#f87171';
  // Reconciliation: the number above is the panel's book — this shows the actual Nobitex wallet
  // (only when no position is open: an open position blocks the margin and borrows).
  if ($('#liveDayPnlSub')) {
    const start = Number(d.live.dayStart || 0);
    const now = Number(d.live.marginBalance == null ? d.live.freeUsdt : d.live.marginBalance);
    const open = (d.live.opens || []).length > 0;
    if (start > 0 && now > 0 && !open) {
      const real = now - start, diff = Math.abs(real - pnl);
      $('#liveDayPnlSub').innerHTML = `Nobitex margin <b>${start.toFixed(2)} → ${now.toFixed(2)}</b> USDT = ${real >= 0 ? '+' : ''}${real.toFixed(3)}`
        + (diff > 0.02 ? ` <span style="color:#fca5a5">(book says ${pnl >= 0 ? '+' : ''}${pnl.toFixed(3)} — ${diff.toFixed(2)} apart)</span>` : ' ✓')
        + ' · day stop −3%';
    } else if (open) $('#liveDayPnlSub').innerHTML = `margin wallet <b>${start > 0 ? start.toFixed(2) + ' → ' : ''}${now > 0 ? now.toFixed(2) : '–'}</b> USDT · day stop −3%`;
    else $('#liveDayPnlSub').textContent = 'day stop at −3%';
  }
  if ($('#cfgAcctName') && state.current) $('#cfgAcctName').textContent = state.current.name + (state.current.panel_username ? ' (@' + state.current.panel_username + ')' : '');
  if (!liveSetTouched) {
    $('#cfgLiveStrat').value = d.live.strategy || 'auto';
    $('#cfgLiveLev').value = String(d.live.lev || 3);
    $('#cfgLiveShorts').checked = !!d.live.shorts;
    renderLiveStrategyRows(d.liveStrategySettings || {}, d.liveStrategyLabels || {});
  }
  showLiveSetHint();
  loadChecklist();
  const enabledNames = Object.entries(d.liveStrategySettings || {}).filter(([, row]) => row.enabled).map(([key, row]) => `${key} ${row.leverage}x`);
  $('#liveHint').textContent = `LIVE uses your Nobitex margin wallet. Enabled: ${enabledNames.join(', ') || 'none'}. Dip profiles share one whole-wallet long slot, with the first enabled profile taking a simultaneous signal. Panic Dip is capped at 2x. Rally Short has its own switch and leverage. Before every entry: strategy, market and safety checks. Stop and target are placed on Nobitex. Day stop −3%; kill switch −30%.`;
  $('#liveTrades').innerHTML = tradesHtml(await agentTrades('live'));
  if (state.me?.role !== 'admin') renderUserLeverage(d.liveStrategySettings || {}, d.liveStrategyLabels || {});
  loadLiveSummary();
}
// ---- Real money chart: margin wallet over time + profit per trade (all from closed live trades) ----
let lvChart = null, lvBars = null, lvBusy = false;
async function loadLiveSummary() {
  if (lvBusy || !state.current || !$('#lvChart')) return;
  lvBusy = true;
  try {
    const S = await api(`/api/agent/live/summary?accountId=${state.current.id}`, { quiet: true });
    if ($('#lvCard')) $('#lvCard').style.display = '';
    const kpi = (label, val, color) => `<span class="pill" style="display:inline-flex;gap:6px">${label} <b style="color:${color || 'inherit'}">${val}</b></span>`;
    const wallet = S.wallet == null ? null : Number(S.wallet);
    const profit = Number(S.pnl || 0), pct = S.pnlPct == null ? null : Number(S.pnlPct);
    const col = profit >= 0 ? '#4ade80' : '#f87171';
    $('#lvPill').textContent = S.paused ? 'PAUSED' : (S.n ? `${S.n} live trade${S.n === 1 ? '' : 's'}` : 'no live trade yet');
    $('#lvKpis').innerHTML = [
      kpi('Margin wallet', wallet == null ? 'unreadable' : wallet.toFixed(2) + ' USDT'),
      kpi('Started with', S.start == null ? '–' : Number(S.start).toFixed(2) + ' USDT'),
      kpi('All-time', `${profit >= 0 ? '+' : ''}${profit.toFixed(3)} USDT${pct == null ? '' : ` (${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%)`}`, col),
      kpi('Today', `${Number(S.dayPnl) >= 0 ? '+' : ''}${Number(S.dayPnl).toFixed(3)}`, Number(S.dayPnl) >= 0 ? '#4ade80' : '#f87171'),
      kpi('Wins', S.n ? `${S.wins}/${S.n}${S.winRate == null ? '' : ` (${S.winRate.toFixed(0)}%)`}` : '–'),
      kpi('Fees paid', S.fees ? S.fees.toFixed(3) + ' USDT' : '–'),
    ].join('');
    const curve = (S.curve || []).filter(p => p.t);
    const pts = curve.length ? curve : [{ t: new Date().toISOString(), eq: wallet || 0, cum: 0 }];
    if (pts.length === 1) pts.push({ t: new Date().toISOString(), eq: pts[0].eq, cum: pts[0].cum });
    const labels = pts.map(p => String(p.t).replace('T', ' ').slice(5, 16));
    const lineCol = profit >= 0 ? '#22C55E' : '#EF4444';
    if (window.Chart) {
      if (lvChart) lvChart.destroy();
      lvChart = new Chart($('#lvChart'), {
        type: 'line',
        data: {
          labels,
          datasets: [
            { label: 'margin wallet', yAxisID: 'y', data: pts.map(p => p.eq), borderColor: lineCol, backgroundColor: lineCol + '22', fill: true, tension: 0.15, borderWidth: 2, pointRadius: pts.length > 30 ? 0 : 3 },
            { label: 'profit so far', yAxisID: 'y1', data: pts.map(p => +Number(p.cum).toFixed(4)), borderColor: '#38bdf8', borderDash: [5, 4], fill: false, tension: 0.15, borderWidth: 1.5, pointRadius: 0 },
          ],
        },
        options: { maintainAspectRatio: false, interaction: { mode: 'index', intersect: false }, plugins: { legend: { display: true, labels: { boxWidth: 12, font: { size: 10 } } }, tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${c.parsed.y >= 0 && c.dataset.yAxisID === 'y1' ? '+' : ''}${Number(c.parsed.y).toFixed(3)} USDT` } } }, scales: { x: { ticks: { maxTicksLimit: 7, font: { size: 10 } }, grid: { color: '#1e293b' } }, y: { position: 'left', ticks: { font: { size: 10 }, callback: (v) => Number(v).toFixed(2) }, grid: { color: '#1e293b' } }, y1: { position: 'right', beginAtZero: true, ticks: { font: { size: 10 }, callback: (v) => (v >= 0 ? '+' : '') + Number(v).toFixed(2), color: '#38bdf8' }, grid: { display: false } } } },
      });
      const bars = curve.filter(p => p.market);
      if (lvBars) lvBars.destroy();
      lvBars = new Chart($('#lvBars'), {
        type: 'bar',
        data: {
          labels: bars.length ? bars.map(p => `${p.market} ${shortWhen(p.t)}`) : ['no closed trade'],
          datasets: [{ data: bars.length ? bars.map(p => p.pnl) : [0], backgroundColor: bars.map(p => (p.pnl >= 0 ? '#22C55E99' : '#EF444499')), borderColor: bars.map(p => (p.pnl >= 0 ? '#22C55E' : '#EF4444')), borderWidth: 1 }],
        },
        options: { maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => `${Number(c.parsed.y).toFixed(4)} USDT (${bars[c.dataIndex]?.reason || ''})` } } }, scales: { x: { ticks: { maxTicksLimit: 8, font: { size: 10 } }, grid: { display: false } }, y: { ticks: { font: { size: 10 }, callback: (v) => Number(v).toFixed(2) }, grid: { color: '#1e293b' } } } },
      });
    }
    const bits = [];
    if (!S.n) bits.push(`No closed live trade yet — the curve starts at the first one. The wallet now is ${wallet == null ? 'unreadable' : wallet.toFixed(2) + ' USDT'}.`);
    else {
      bits.push(`${S.n} closed trade${S.n === 1 ? '' : 's'}${S.firstTradeAt ? ` since ${String(S.firstTradeAt).slice(0, 10)}` : ''} · realized ${Number(S.realized) >= 0 ? '+' : ''}${Number(S.realized).toFixed(3)}${S.fees ? ` · fees ${S.fees.toFixed(3)}` : ''}`);
      if (S.bestPnl != null) bits.push(`best ${Number(S.bestPnl) >= 0 ? '+' : ''}${Number(S.bestPnl).toFixed(3)} / worst ${Number(S.worstPnl).toFixed(3)} USDT`);
      if (S.opens.length) bits.push(`${S.opens.length} open now (${Number(S.unrealized) >= 0 ? '+' : ''}${Number(S.unrealized).toFixed(3)} USDT unrealized)`);
      if (S.paused) bits.push(`⏸ paused — ${S.pausedWhy || 'by you'}`);
    }
    bits.push('wallet line = Nobitex margin balance; green bars = profit per closed trade');
    $('#lvChartSub').innerHTML = bits.join(' · ');
  } catch (e) {
    // endpoint missing (panel runs old code) or a network hiccup: keep the page clean
    if ($('#lvCard')) $('#lvCard').style.display = 'none';
  } finally { lvBusy = false; }
}
const shortWhen = (iso) => { const s = String(iso || ''); return s.length >= 16 ? s.slice(5, 10) + ' ' + s.slice(11, 16) : s; };
$('#paperRefresh').onclick = () => loadAgent();
$('#liveRefresh').onclick = () => loadAgent();
async function forceCloseAccount(accountId) {
  const detail = await api(`/api/agent/live/open?accountId=${accountId}`);
  const positions = detail.positions || [];
  if (!positions.length) { toast('No agent margin positions are open for this account.'); loadAgent(); if (state.me?.role === 'admin') loadAccess(); return; }
  const names = positions.map(p => `${p.side === 'sell' ? 'SHORT' : 'LONG'} ${p.market} (#${p.exchangePositionId || 'pending'})`).join('\n• ');
  if (!confirm(`Force close ${positions.length} AGENT margin position${positions.length === 1 ? '' : 's'} for "${detail.accountName}" at MARKET?\n\n• ${names}\n\nNew live entries for this account will pause. The final price may slip. Manual Nobitex positions are excluded.`)) return;
  if (prompt(`Type CLOSE to submit these ${positions.length} market exit${positions.length === 1 ? '' : 's'}:`, '') !== 'CLOSE') return;
  const result = await api('/api/agent/live/force-close', { method: 'POST', body: JSON.stringify({ account_id: accountId, confirm: 'CLOSE', position_ids: positions.map(p => p.id) }) });
  const submitted = result.results.filter(r => r.status === 'submitted' || r.status === 'submitted-check-oco').length;
  const failed = result.results.filter(r => !['submitted', 'already-closed'].includes(r.status));
  toast(`${submitted} market close${submitted === 1 ? '' : 's'} submitted; new entries paused.${failed.length ? ` ${failed.length} need manual review on Nobitex.` : ''}`, !!failed.length);
  await loadAgent();
  if (state.me?.role === 'admin') await loadAccess();
}
window.forceCloseAccount = async (id) => { try { await forceCloseAccount(id); } catch (e) { toast(e.message, true); } };
$('#forceCloseLive').onclick = () => window.forceCloseAccount(state.current.id);
$('#paperReset').onclick = async () => {
  if (!confirm('Reset paper money to 50 USDT?')) return;
  await api('/api/agent/paper/reset', { method: 'POST', body: JSON.stringify({ account_id: state.current.id }) });
  toast('Paper is new again. 50 USDT. 🌱'); loadAgent();
};
$('#liveToggle').onclick = async () => {
  if (!agentData) return;
  const want = !agentData.live.enabled;
  const active = Object.entries(agentData.liveStrategySettings || {}).filter(([, r]) => r.enabled).map(([k, r]) => `${k} ${r.leverage}x`);
  if (want && !confirm(`REAL money ON for "${state.current.name}"?\n\n• Nobitex MARGIN wallet (${agentData.live.freeUsdt == null ? '?' : Number(agentData.live.freeUsdt).toFixed(2)} USDT free)\n• Enabled: ${active.join(', ') || 'none'}\n• Whole free wallet per entry; Dip profiles share one long slot; Panic Dip ≤2x\n• Stop + target placed on Nobitex after entry\n\nOK?`)) return;
  try {
    const r = await api('/api/agent/live/toggle', { method: 'POST', body: JSON.stringify({ account_id: state.current.id, enabled: want }) });
    toast(want ? 'LIVE is ON. Real money moves now.' : 'LIVE is OFF.' + (r.openTradeLeft ? ' Open trade stays — close by hand.' : ''));
    loadAgent();
  } catch (e) { toast(e.message, true); }
};
$('#saveCfg').onclick = async () => {
  const rows = readLiveStrategyRows();
  const before = agentData?.liveStrategySettings || {};
  const newlyEnabled = Object.keys(rows).filter(k => k !== 'rally_short' && rows[k].enabled && !before[k]?.enabled);
  if (newlyEnabled.length && !confirm(`Enable ${newlyEnabled.join(', ')} for REAL margin trading on the next scan?\n\nAll enabled strategies share one whole-wallet position slot. Existing positions remain managed. New strategies were not automatically activated by this update.`)) return;
  if ($('#cfgLiveShorts').checked && !(agentData && agentData.live && agentData.live.shorts)
    && !confirm(`Turn ON live SHORT positions (real money)?\n\nRally Short uses the whole free margin wallet at ${rows.rally_short.leverage}x. Stop + target are placed on Nobitex. The short guard can turn shorts off after losses.\n\nOK?`)) return;
  const newLev = Math.max(...Object.values(rows).filter(r => r.enabled).map(r => r.leverage), 1);
  if (newLev >= 5 && Object.entries(rows).some(([key, row]) => row.enabled && row.leverage === 5 && (before[key]?.leverage !== 5 || !before[key]?.enabled))
    && !confirm('Use 5x leverage on REAL money?\n\n5x amplifies losses and a 20% adverse move can liquidate a position. The backtest does not model every live safety check or real market fill. Check its worst drawdown and the −30% kill switch before saving.\n\nSet 5x?')) return;
  try {
    await api('/api/agent/config', { method: 'PUT', body: JSON.stringify({ account_id: state.current.id, market: $('#cfgMarket').value, live_strategy: $('#cfgLiveStrat').value,
      live_lev: Number($('#cfgLiveLev').value), live_shorts: $('#cfgLiveShorts').checked ? 1 : 0, live_strategy_settings: rows }) });
    liveSetTouched = false; toast('Live settings saved — the next scan trades with them. ✓'); loadAgent();
  } catch (e) { toast(e.message, true); }
};
let WL_ALL = ['BTCUSDT', 'ETHUSDT', 'GRAMUSDT', 'DOTUSDT', 'XRPUSDT', 'XLMUSDT', 'ADAUSDT'], WL_CORE = WL_ALL.slice();
let marginMeta = [], marginMetaAccount = null, marginCaps = {}, marginMetaLoading = false, marginMetaRetryAt = 0;
let btCoinLeverages = {}, btCoinTouched = false;
async function loadMarginMarkets() {
  if (!state.current || marginMetaLoading || Date.now() < marginMetaRetryAt) return;
  const accountId = state.current.id;
  marginMetaLoading = true;
  try {
    const data = await api(`/api/agent/margin-markets?accountId=${accountId}`, { quiet: true });
    if (state.current?.id !== accountId) return;
    marginMeta = data.markets || []; marginCaps = data.coinCaps || {}; marginMetaAccount = accountId;
    const selected = agentData?.watchlist || marginMeta.filter(x => x.selected).map(x => x.market);
    renderCoinPipeline();
    renderCoinLeverage(selected);
    renderBacktestCoinLeverage(marginMeta.filter(x => x.backtestSelected).map(x => x.market));
    syncBacktestSelection();
    if ($('#wlMarketStatus')) $('#wlMarketStatus').textContent = `${marginMeta.length} USDT margin markets reported by Nobitex. Maximum leverage is an exchange limit, not a recommendation.`;
  } catch (e) {
    marginMetaRetryAt = Date.now() + 60000;
    if ($('#wlMarketStatus')) $('#wlMarketStatus').textContent = e.message + ' Existing watchlist remains available; exchange limits cannot be edited until Nobitex responds.';
    if ($('#coinLeverageRows')) $('#coinLeverageRows').textContent = 'Exchange leverage limits unavailable. Existing settings remain in force.';
    $('#saveCoinLeverage').disabled = true;
  } finally { marginMetaLoading = false; }
}
function renderCoinLeverage(selected) {
  const box = $('#coinLeverageRows'); if (!box) return;
  const list = (selected || []).map(m => marginMeta.find(x => x.market === m)).filter(Boolean);
  box.innerHTML = list.length ? list.map(x => {
    const max = Math.min(5, Number(x.maxLeverage) || 1);
    const advertised = Number(x.advertisedMaxLeverage) || max;
    const saved = Number(marginCaps[x.market]);
    const cap = saved || 5;
    const options = Array.from({ length: Math.round((max - 1) * 2) + 1 }, (_, i) => 1 + i / 2);
    return `<label class="coin-leverage-item"><span class="coin-cap-top"><b>${esc(x.market.replace(/USDT$/, ''))}</b><small>${saved ? `Saved cap ${saved}x` : 'Default 5x cap'}</small></span><span class="coin-cap-limits"><em>Live API ${max}x</em>${advertised > max ? `<em class="advertised">Nobitex app ${advertised}x</em>` : ''}</span><span class="coin-cap-control"><small>New position cap</small><select data-coin-cap="${esc(x.market)}" aria-label="${esc(x.market)} live leverage cap">${options.map(v => `<option value="${v}"${v === Math.min(cap,max) ? ' selected' : ''}>${v}x cap</option>`).join('')}</select></span></label>`;
  }).join('') : '<p class="hint">No selected margin coins were returned by Nobitex.</p>';
  $('#coinLevAccount').textContent = state.current?.name || 'This account';
  $('#saveCoinLeverage').disabled = !list.length;
}
function renderBacktestCoinLeverage(selected = marginMeta.filter(x => x.backtestSelected).map(x => x.market)) {
  const box = $('#btCoinLeverageRows'); if (!box) return;
  const available = marginMeta.filter(x => !x.backtestSelected);
  const addSelect = $('#btAddCoinSelect');
  if (addSelect) { const previous = addSelect.value; addSelect.innerHTML = '<option value="">Choose a coin…</option>' + available.map(x => `<option value="${esc(x.market)}">${esc(x.market.replace(/USDT$/, ''))} / USDT</option>`).join(''); if (available.some(x => x.market === previous)) addSelect.value = previous; $('#btAddCoin').disabled = !addSelect.value; }
  const list = (selected || []).map(m => marginMeta.find(x => x.market === m)).filter(Boolean);
  if (!list.length) { box.innerHTML = '<p class="hint">Waiting for the selected Nobitex margin coins and their leverage limits.</p>'; return; }
  box.innerHTML = list.map(x => {
    const apiMax = Number(x.maxLeverage) || 1;
    const max = Math.min(10, Number(x.advertisedMaxLeverage) || apiMax);
    const chosen = Number(btCoinLeverages[x.market]) || 5;
    const options = Array.from({ length: Math.round((max - 1) * 2) + 1 }, (_, i) => 1 + i / 2);
    const stateText = x.selected ? 'Live' : x.tested ? `Tested · run #${x.tested.id}` : 'Backtest only';
    return `<div class="bt-coin-item"><span><b>${esc(x.market.replace(/USDT$/, ''))}</b><small>${esc(stateText)} · ${max > apiMax ? `App ${max}x · live API ${apiMax}x` : `API ${apiMax}x`}</small></span><div class="bt-coin-controls"><select data-bt-coin-lev="${esc(x.market)}" aria-label="${esc(x.market)} backtest leverage cap">${options.map(v => `<option value="${v}"${v === Math.min(chosen,max) ? ' selected' : ''}>${v}x max</option>`).join('')}</select>${x.selected ? `<button type="button" class="bt-coin-link danger" data-bt-coin-action="remove_live" data-bt-coin-market="${esc(x.market)}">Remove Live</button>` : `<button type="button" class="bt-coin-link" data-bt-coin-action="promote" data-bt-coin-market="${esc(x.market)}"${x.tested ? '' : ' disabled title="Run a completed 90+ day backtest with a trade first"'}>${x.tested ? 'Promote to Live' : 'Run test first'}</button><button type="button" class="bt-coin-link danger" data-bt-coin-action="remove_backtest" data-bt-coin-market="${esc(x.market)}">Remove</button>`}</div></div>`;
  }).join('');
  const aboveApi = Object.entries(btCoinLeverages).filter(([market, value]) => Number(value) > Number(marginMeta.find(x => x.market === market)?.maxLeverage || 0));
  $('#btCoinNote').textContent = aboveApi.length ? `${aboveApi.length} coin override(s) exceed the current live API limit. These are research simulations and cannot be applied to Live from this page.` : 'Coin overrides affect this backtest only. Paper and live leverage stay unchanged.';
}
document.addEventListener('change', e => {
  const market = e.target?.dataset?.btCoinLev; if (!market) return;
  if (Number(e.target.value) !== 5) btCoinLeverages[market] = Number(e.target.value);
  else delete btCoinLeverages[market];
  btCoinTouched = true; renderBacktestCoinLeverage(); syncBacktestSelection();
});
$('#btCoinReset').onclick = () => { btCoinLeverages = {}; btCoinTouched = true; renderBacktestCoinLeverage(); syncBacktestSelection(); };
$('#btAddCoinSelect').onchange = () => { $('#btAddCoin').disabled = !$('#btAddCoinSelect').value; };
$('#btAddCoin').onclick = async () => {
  const market = $('#btAddCoinSelect').value; if (!market) return;
  const button = $('#btAddCoin'); button.disabled = true;
  try { await api('/api/coins/pipeline', { method: 'POST', body: JSON.stringify({ market, action: 'stage' }) }); $('#btCoinManageStatus').textContent = `${market} added to Backtest. Run a test before promotion to Live.`; await loadMarginMarkets(); }
  catch (e) { $('#btCoinManageStatus').textContent = e.message; toast(e.message, true); button.disabled = false; }
};
$('#btCoinLeverageRows').addEventListener('click', async e => {
  const button = e.target.closest('[data-bt-coin-action]'); if (!button || button.disabled) return;
  const market = button.dataset.btCoinMarket, action = button.dataset.btCoinAction;
  if (action === 'promote' && !confirm(`Promote ${market} to Live scanning? Current live strategies may open a new position on this coin. The live coin cap starts at 5x.`)) return;
  if (action === 'remove_live' && !confirm(`Stop new Live and Paper entries on ${market}? Existing history remains saved.`)) return;
  button.disabled = true;
  try { await api('/api/coins/pipeline', { method: 'POST', body: JSON.stringify({ market, action }) }); if (action === 'remove_backtest') delete btCoinLeverages[market]; $('#btCoinManageStatus').textContent = `${market}: ${action.replace('_', ' ')} saved.`; await loadMarginMarkets(); loadAgent(); }
  catch (err) { $('#btCoinManageStatus').textContent = err.message; toast(err.message, true); button.disabled = false; }
});
$('#saveCoinLeverage').onclick = async () => {
  const caps = Object.fromEntries([...document.querySelectorAll('[data-coin-cap]')].map(el => [el.dataset.coinCap, el.value ? Number(el.value) : null]));
  if (!Object.keys(caps).length) return;
  try {
    const r = await api('/api/agent/live/coin-leverage', { method: 'PUT', body: JSON.stringify({ account_id: state.current.id, caps }) });
    marginCaps = r.caps || {};
    $('#coinLeverageStatus').textContent = 'Saved. New paper and live positions use these caps.';
    renderCoinLeverage(agentData?.watchlist || []);
    toast('Coin leverage caps saved.');
  } catch (e) { $('#coinLeverageStatus').textContent = e.message; toast(e.message, true); }
};
let coinPipelineFilter = 'all';
function renderCoinPipeline() {
  const box = $('#wlBoxes'); if (!box) return;
  const search = ($('#coinPipelineSearch')?.value || '').trim().toUpperCase();
  const list = marginMeta.filter(x => (!search || x.market.includes(search)) && (coinPipelineFilter === 'all' || (coinPipelineFilter === 'live' ? x.selected : x.backtestSelected)));
  $('#wlCount').textContent = `${marginMeta.filter(x => x.backtestSelected).length} Backtest · ${marginMeta.filter(x => x.selected).length} Live`;
  box.innerHTML = list.map(x => {
    const coin = x.market.replace(/USDT$/, '');
    const stage = x.selected ? 'Live' : x.backtestSelected ? 'Backtest' : 'Available';
    const details = x.selected ? 'Current live coin · future entries only' : x.backtestSelected ? (x.tested ? `Backtest #${x.tested.id} · ${x.tested.trades} trades` : 'Run a 90+ day backtest with at least one trade') : 'Research first';
    const action = x.selected ? 'remove_live' : x.backtestSelected ? (x.tested ? 'promote' : '') : 'stage';
    const label = x.selected ? 'Remove from Live' : x.backtestSelected ? (x.tested ? 'Promote to Live' : 'Run Backtest first') : 'Add to Backtest';
    return `<div class="coin-pipeline-row"><div class="coin-pipeline-identity"><b>${esc(coin)}</b><span class="coin-stage ${stage.toLowerCase()}">${stage}</span></div><span class="coin-pipeline-detail">${esc(details)} · live API ${Number(x.maxLeverage) || 1}x</span><div class="coin-pipeline-actions"><button type="button" class="btn btn-sm ${action === 'promote' ? 'btn-primary' : 'btn-ghost'}" data-coin-action="${action}" data-coin-market="${esc(x.market)}"${action ? '' : ' disabled'}>${label}</button>${x.backtestSelected && !x.selected ? `<button type="button" class="btn btn-sm btn-ghost" data-coin-action="remove_backtest" data-coin-market="${esc(x.market)}">Remove</button>` : ''}</div></div>`;
  }).join('') || '<div class="hint">No coins match this view.</div>';
}
$('#coinPipelineSearch').addEventListener('input', renderCoinPipeline);
document.querySelectorAll('[data-coin-filter]').forEach(btn => btn.addEventListener('click', () => { coinPipelineFilter = btn.dataset.coinFilter; document.querySelectorAll('[data-coin-filter]').forEach(x => x.classList.toggle('active', x === btn)); renderCoinPipeline(); }));
$('#wlBoxes').addEventListener('click', async e => {
  const button = e.target.closest('[data-coin-action]'); if (!button || !button.dataset.coinAction) return;
  const market = button.dataset.coinMarket, action = button.dataset.coinAction;
  if (action === 'promote' && !confirm(`Promote ${market} to Live scanning? The current live strategies may open a new position on this coin after their checks. Its current leverage cap remains 5x unless you set a lower one.`)) return;
  if (action === 'remove_live' && !confirm(`Remove ${market} from future Live and Paper entries? Saved trade and backtest history stays available.`)) return;
  button.disabled = true;
  try { await api('/api/coins/pipeline', { method: 'POST', body: JSON.stringify({ market, action }) }); toast(`${market}: ${action.replace('_', ' ')} saved.`); await loadMarginMarkets(); loadAgent(); }
  catch (err) { toast(err.message, true); button.disabled = false; }
});
async function setMarket(m) {
  try {
    await api('/api/agent/config', { method: 'PUT', body: JSON.stringify({ account_id: state.current.id, market: m }) });
    state.focus = m; try { localStorage.setItem('nx_focus', m); } catch {} loadAgent();
  } catch (e) { toast(e.message, true); }
}
function setFocus(m) { state.focus = m; try { localStorage.setItem('nx_focus', m); } catch {} loadAgent(); }
$('#paperMarket').onchange = (e) => setFocus(e.target.value);
$('#liveMarket').onchange = (e) => setFocus(e.target.value);

// ---------- notifs + settings ----------
async function loadNotifs() {
  state.notifs = await api('/api/notifications');
  $('#notifList').innerHTML = state.notifs.slice(0, 8).map(n => `<div style="background:#0a1122;border:1px solid var(--border);border-radius:10px;padding:9px 11px;font-size:12.5px"><div style="color:var(--muted);font-size:11px">${(n.created_at || '').slice(0, 16).replace('T', ' ')} · ${esc(n.status)}</div>${esc(String(n.message).slice(0, 140))}</div>`).join('') || '<small style="color:var(--muted)">No news yet. News comes here + Telegram.</small>';
}
async function loadMySettings() {
  const a = state.accounts.find(x => x.id === state.current.id) || {};
  $('#setBot').value = a.telegram_bot_token || ''; $('#setChat').value = a.telegram_chat_id || '';
  if (state.me.role === 'admin') { try { const s = await api('/api/settings'); $('#gBot').value = s.global_bot_token || ''; $('#gChat').value = s.global_chat_id || ''; loadTgStatus(); loadGitBackupStatus(); loadMarginMarkets(); } catch {} }
}
async function loadGitBackupStatus() {
  const box = $('#gitBackupStatus'); if (!box || state.me?.role !== 'admin') return;
  try {
    const s = await api('/api/ops/status', { quiet: true });
    const g = s.git || {};
    const stateLabel = g.state === 'pushed' ? 'Verified on GitHub' : g.state === 'up-to-date' ? 'Remote verified, no new files' : g.state === 'unverified' ? 'Push not verified' : g.state === 'failed' ? 'Not pushed' : 'No verified sync yet';
    const tone = g.state === 'pushed' || g.state === 'up-to-date' ? 'green' : 'red';
    const when = g.at ? new Date(g.at).toLocaleString() : 'never';
    box.innerHTML = `<span class="pill ${tone}">${esc(stateLabel)}</span> <span class="hint">Last attempt: ${esc(when)} · encrypted snapshot: ${s.encryptedBackupAt ? esc(new Date(s.encryptedBackupAt).toLocaleString()) : 'not created yet'}${g.head ? ` · commit ${esc(g.head.slice(0, 8))}` : ''}</span>${g.error ? `<p class="hint" style="color:#fca5a5">${esc(g.error)}</p>` : ''}`;
  } catch (e) { box.textContent = `Backup status unavailable: ${e.message}`; }
}
$('#gitSyncNow').onclick = async () => {
  const btn = $('#gitSyncNow'); btn.disabled = true; btn.textContent = 'Encrypting and syncing…';
  try {
    const r = await api('/api/ops/git-sync', { method: 'POST' });
    toast(r.state === 'pushed' ? `Verified GitHub commit ${r.head.slice(0, 8)}.` : 'GitHub is up to date and verified.');
  } catch (e) { toast(`GitHub backup not verified: ${e.message}`, true); }
  finally { btn.disabled = false; btn.textContent = 'Sync and verify now'; loadGitBackupStatus(); }
};
$('#saveMyBot').onclick = async () => { await api('/api/accounts/' + state.current.id, { method: 'PUT', body: JSON.stringify({ telegramBotToken: $('#setBot').value.trim(), telegramChatId: $('#setChat').value.trim() }) }); toast('Telegram saved! ✓'); loadAccounts(); };
$('#testMyBot').onclick = async () => { toast('Sending…'); const r = await api(`/api/accounts/${state.current.id}/test-telegram`, { method: 'POST' }); toast(r.ok ? 'Check your Telegram! ✈' : 'Bot failed. Check token + chat.', !r.ok); };
$('#changePwBtn').onclick = async () => { try { await api('/api/auth/change-password', { method: 'POST', body: JSON.stringify({ oldPassword: $('#pwOld').value, newPassword: $('#pwNew').value }) }); toast('Password changed! ✓'); $('#pwOld').value = ''; $('#pwNew').value = ''; } catch (e) { toast(e.message, true); } };
$('#saveGlobal').onclick = async () => { await api('/api/settings', { method: 'PUT', body: JSON.stringify({ global_bot_token: $('#gBot').value.trim(), global_chat_id: $('#gChat').value.trim() }) }); toast('Global bot saved!'); };

if (state.token) boot();

// ---------- Backtest (current strategy on history) ----------
let btPoll = null, btChart = null;
const usd = (x) => { const v = Number(x) || 0, a = Math.abs(v); return v.toFixed(a >= 1000 ? 0 : a >= 10 ? 2 : a >= 0.1 ? 3 : 4); };
const usdS = (x) => (Number(x) >= 0 ? '+' : '−') + usd(Math.abs(Number(x) || 0));
const rFmt = (x) => (x >= 0 ? '+' : '') + Number(x).toFixed(2) + 'R';
const pctFmt = (x) => (x >= 0 ? '+' : '') + Number(x).toFixed(1) + '%';
const posCol = (x) => (x > 0 ? '#4ade80' : x < 0 ? '#f87171' : 'var(--muted)');
const EXIT_NAMES = { 'stop-loss': 'Stop-loss', 'take-profit': 'Take profit', 'take-profit-2': 'Win 2 (full)', breakeven: 'Win 1 then entry', 'time-stop': 'Time stop' };
async function loadBacktest() {
  if (marginMetaAccount !== state.current?.id) loadMarginMarkets();
  else renderBacktestCoinLeverage();
  await loadPipelineChoices().catch(() => {});
  let j;
  try { j = await api('/api/backtest/latest'); }
  catch (e) {
    $('#btStatus').className = 'pill red';
    const msg = e.status === 404 ? 'This server does not support the new backtest yet.' : e.message;
    $('#btStatus').textContent = msg;
    $('#btRun').disabled = false;
    btLocalError = msg;
    renderProgress();
    return;
  }
  const st = $('#btStatus'), run = $('#btRun');
  clearTimeout(btPoll);
  if (j.status === 'running') {
    st.className = 'pill blue'; st.textContent = `running ${j.days}d… ${j.step || ''}`; run.disabled = true;
    if (j.result) renderBacktest(j.result);
    syncBacktestSelection();
    return;
  }
  run.disabled = false;
  if (j.status === 'failed') { st.className = 'pill red'; st.textContent = 'failed: ' + (j.error || 'unknown'); }
  else if (j.status === 'done') { st.className = 'pill green'; st.textContent = `Last run ${String(j.finishedAt || j.at).slice(0, 16)} UTC · ${j.days} days${Object.keys(j.result?.coinLeverages || {}).length ? ' · coin overrides' : ''}`; }
  else { st.className = 'pill'; st.textContent = 'no run yet — press Run'; }
  // show the newest finished result even if the latest run failed
  if (j.result) renderBacktest(j.result);
  syncBacktestSelection();
}
function groupRows(g, names) {
  return Object.entries(g || {}).map(([k, v]) => `<tr><td><b>${esc(names?.[k] || k)}</b></td><td>${v.n}</td><td>${v.winRate}%</td><td style="color:${posCol(v.netUsdt ?? v.netR)}">${v.netUsdt != null ? usdS(v.netUsdt) + ' USDT' : '–'}</td><td style="color:${posCol(v.netR)}">${rFmt(v.netR)}</td></tr>`).join('');
}
let lastBtResult = null;
function renderBacktest(r) {
  lastBtResult = r;
  renderSelectedComparison();
  const none = '<tr><td colspan=12 style="text-align:center;color:var(--muted);padding:18px">No A+ setup in this period — the rules are strict.</td></tr>';
  $('#btN').textContent = r.n;
  const miss = (r.missing || []);
  $('#btMissing').style.display = miss.length ? '' : 'none';
  $('#btMissing').innerHTML = miss.length ? `⚠ <b>Incomplete result:</b> ${miss.map(x => `${esc(x.coin)} (${esc(x.why)})`).join(' · ')} — these coins are NOT in the numbers below. Run the backtest again.` : '';
  $('#btFreq').textContent = `≈ ${r.perWeek.toFixed(1)} per week · worst losing run ${r.worstStreak}` + (r.signals > r.n ? ` · ${r.signals - r.n} signal(s) skipped (already in a trade)` : '')
    + (r.skippedSmall ? ` · ${r.skippedSmall} skipped (wallet below Nobitex's 0.5 USDT minimum)` : '') + (r.coins ? ` · coins: ${r.coins.join(', ')}` : '');
  $('#btWin').textContent = r.n ? r.winRate.toFixed(1) + '%' : '–';
  $('#btWinSub').textContent = r.n ? `avg win ${r.avgWinR.toFixed(2)}R · avg loss ${r.avgLossR.toFixed(2)}R` : '–';
  const hasUsd = r.startUsdt != null;
  $('#btRet').textContent = hasUsd ? `${usdS(r.profitUsdt)} USDT` : pctFmt(r.returnPct); $('#btRet').style.color = posCol(r.returnPct);
  $('#btRetSub').textContent = hasUsd
    ? `${pctFmt(r.returnPct)} · ${usd(r.startUsdt)} → ${usd(r.endUsdt)} USDT · PF ${r.profitFactor === null ? '∞' : r.profitFactor.toFixed(2)}`
    : `${rFmt(r.netR)} total · ${rFmt(r.avgR)}/trade · PF ${r.profitFactor === null ? '∞' : r.profitFactor.toFixed(2)}`;
  $('#btDd').textContent = hasUsd ? `−${usd(r.maxDdUsdt)} USDT` : '−' + r.maxDdPct.toFixed(1) + '%'; $('#btDd').style.color = r.maxDdPct > 0 ? '#f87171' : '';
  const levSummary = r.leverages ? Object.entries(r.leverages).filter(([key]) => (r.strategies || []).includes(key)).map(([key, n]) => `${key} ${n}x`).join(', ') : `${r.lev || 3}x`;
  const coinLevSummary = Object.entries(r.coinLeverages || {}).map(([market, value]) => `${market.replace('USDT', '')} ${value}x`).join(', ');
  $('#btDdSub').textContent = `−${r.maxDdPct.toFixed(1)}% from the peak · ${levSummary} (Panic Dip ≤2x), 1 position, ${r.shorts ? 'includes Rally Short' : 'long only'}, compounding, margin fee incl.`;
  $('#btHint').textContent = `${r.strategyName || ''}: ${r.rules || ''} Closed bars only, one position at a time, ${(r.feePerSide * 100).toFixed(2)}% fee each side, stop counts first if a candle touches both. R = win/loss in units of the planned risk. Past results do not promise future ones.`;
  $('#btPeriod').textContent = `${new Date(r.from).toISOString().slice(0, 10)} → ${new Date(r.to).toISOString().slice(0, 10)} · fee ${(r.feePerSide * 100).toFixed(2)}% each side · strategy: ${levSummary}${coinLevSummary ? ' · coin overrides: ' + coinLevSummary : ''}`;
  const R = r.robust;
  if (R) {
    const cell = (x) => `${x.n} trades · ${x.n ? x.winRate.toFixed(0) : 0}% win · <b style="color:${posCol(x.returnPct)}">${pctFmt(x.returnPct)}</b> · worst drop −${x.maxDdPct.toFixed(0)}%`;
    $('#btRobust').innerHTML = `<table><tbody>`
      + `<tr><td>Older 70% (until ${new Date(R.splitAt).toISOString().slice(0, 10)})</td><td>${cell(R.older)}</td></tr>`
      + `<tr><td><b>Newest 30% (unseen part)</b></td><td>${cell(R.newest)}</td></tr>`
      + Object.entries(R.years).map(([y, x]) => `<tr><td>${y}</td><td>${cell(x)}</td></tr>`).join('')
      + `<tr><td>How bad can it get?</td><td>same trades in 1000 random orders: typical worst drop −${R.mcDd50.toFixed(0)}%, bad luck (1 in 20) −${R.mcDd95.toFixed(0)}%${R.mcDd95 >= 30 ? ' — the −30% kill switch could pause live in a run like that' : ''}</td></tr>`
      + `</tbody></table><div class="hint" style="margin-top:6px">Each period starts again from ${usd(r.startUsdt)} USDT. A strategy that only worked on old data shows a weak or negative "newest 30%".</div>`;
  } else $('#btRobust').textContent = 'Run a backtest to see it.';
  $('#btByCoin').innerHTML = groupRows(r.byCoin) || none;
  const strategyRows = groupRows(r.byStrategy), side = groupRows(r.bySetup || r.bySide), exit = groupRows(r.byExit, EXIT_NAMES);
  $('#btBySide').innerHTML = (strategyRows || side || exit) ? strategyRows + '<tr><td colspan=5 style="border-bottom:1px solid var(--border)"></td></tr>' + side + '<tr><td colspan=5 style="border-bottom:1px solid var(--border)"></td></tr>' + exit : none;
  $('#btTrades').innerHTML = r.trades.map(t => `<tr><td class="mono">${new Date(t.t).toISOString().slice(0, 16).replace('T', ' ')}</td><td><b>${esc(t.coin)}</b></td><td>${esc(t.strategy ? strategyLabel(t.strategy) : r.strategies?.length === 1 ? strategyLabel(r.strategies[0]) : t.setup === 'rally' ? 'Rally Short' : 'Earlier run · profile unrecorded')}<small style="display:block;color:var(--muted)">${esc(t.timeframe || '1h')}</small></td><td style="color:${t.setup === 'panic' ? '#fbbf24' : t.setup === 'rally' ? '#f87171' : '#4ade80'}">${t.setup === 'panic' ? 'Panic Dip' : t.setup === 'rally' ? 'Rally Short' : 'Trend Dip'}</td><td>${esc(t.pattern || '')}</td><td class="mono">${fmt(+t.entry.toPrecision(6))}</td><td class="mono" style="color:#4ade80">${fmt(+Number(t.tp2).toPrecision(6))}</td><td class="mono" style="color:#f87171">${fmt(+Number(t.sl).toPrecision(6))}</td><td>${esc(EXIT_NAMES[t.out] || t.out)}</td><td>${t.bars}</td><td class="mono">${t.size == null ? '–' : usd(t.size) + (t.lev && t.lev > 1 ? ` <small style="color:var(--muted)">x${t.lev}</small>` : '')}</td><td class="mono" style="color:${posCol(t.pnl)}">${t.pnl == null ? '–' : usdS(t.pnl)}</td><td class="mono" style="color:${posCol(t.r)}">${rFmt(t.r)}</td></tr>`).join('') || none;
  const L = r.learned, box = $('#btLearn');
  if (L && L.note) { box.style.display = ''; box.textContent = L.note; }
  else if (L && !L.error) {
    const b = L.brain || {};
    box.style.display = '';
    box.innerHTML = `🧠 <b>Trade Man learned from this backtest:</b> ${L.saved} replayed trades saved as lessons (${L.added} new, the rest refreshed). `
      + (b.error ? esc(b.error)
        : `Brain now has <b>${b.n}</b> lessons (${b.real} real), improve #${b.version}. `
          + (b.vetoActive ? `<span style="color:#4ade80">It beat the base rate on the newest trades it never saw, so it may block weak setups.</span>`
            : `<span style="color:var(--muted)">${b.n < 150 ? `Needs 150 lessons for a fair skill test (30 unseen trades)` : `It does not beat the base rate on the newest trades it never saw (skill ${Number(b.skill || 0).toFixed(3)})`}, so for now it only watches and never blocks a trade.</span>`));
  } else if (L && L.error) { box.style.display = ''; box.textContent = 'Trade Man could not learn from this run: ' + L.error; }
  else box.style.display = 'none';
  if (!window.Chart) return;
  const inUsd = r.startUsdt != null && r.curve.length && r.curve[0].usdt != null;
  const pts = [{ x: r.usableFrom || r.from, y: inUsd ? r.startUsdt : 0 }, ...r.curve.map(p => ({ x: p.t, y: inUsd ? p.usdt : p.eq }))];
  const data = { labels: pts.map(p => new Date(p.x).toISOString().slice(0, 10)), datasets: [{ data: pts.map(p => p.y), borderColor: r.returnPct >= 0 ? '#22C55E' : '#EF4444', backgroundColor: r.returnPct >= 0 ? '#22C55E22' : '#EF444422', fill: true, tension: 0.15, pointRadius: pts.length > 60 ? 0 : 2, borderWidth: 2 }] };
  if (btChart) btChart.destroy();
  btChart = new Chart($('#btChart'), { type: 'line', data, options: { maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => inUsd ? `${usd(c.parsed.y)} USDT (${pctFmt((c.parsed.y / r.startUsdt - 1) * 100)})` : pctFmt(c.parsed.y) } } }, scales: { x: { ticks: { maxTicksLimit: 8 }, grid: { color: '#1e293b' } }, y: { ticks: { callback: (v) => inUsd ? usd(v) : v + '%' }, grid: { color: '#1e293b' } } } } });
}
let btLocalError = '';
$('#btRun').onclick = async () => {
  const selected = [...$('#btStrategy').selectedOptions].map(o => o.value);
  const runnable = selected;
  const leverages = Object.fromEntries([...document.querySelectorAll('[data-bt-lev]')].map(el => [el.dataset.btLev, Number(el.value)]));
  const coinLeverages = Object.fromEntries([...document.querySelectorAll('[data-bt-coin-lev]')].filter(el => Number(el.value) !== 5).map(el => [el.dataset.btCoinLev, Number(el.value)]));
  if (!selected.length) { showBacktestError('Select at least one strategy.'); return; }
  const amt = Number($('#btAmount').value);
  if (!(amt >= 1 && amt <= 1e7)) { showBacktestError('Start amount must be 1 – 10,000,000 USDT.'); return; }
  try {
    btLocalError = '';
    $('#btRun').disabled = true;
    $('#btStatus').className = 'pill blue';
    $('#btStatus').textContent = 'Starting backtest…';
    $('#btPipe').innerHTML = '<div class="pipe-head"><span class="pipe-title">Backtest pipeline</span><span class="pill blue"><span class="spin"></span> starting…</span></div><div class="pipe-note">Sending the run to the server. Download, replay, and result stages will appear here.</div>';
    const capabilities = await api('/api/backtest/capabilities', { quiet: true });
    if (capabilities.version !== 2 || !capabilities.perStrategyLeverage || runnable.some(key => !capabilities.strategies.includes(key)))
      throw new Error('The server needs the backtest update before these strategy choices can run.');
    await api('/api/backtest/run', { method: 'POST', body: JSON.stringify({ days: Number($('#btDays').value), strategies: runnable, leverages, coin_leverages: coinLeverages, start_usdt: amt }) });
    toast(`Backtest started with ${usd(amt)} USDT — watch the pipeline.`);
    loadBacktest(); pollProgress();
  } catch (e) { showBacktestError(e.status === 404 ? 'The server needs the backtest update before these strategy choices can run.' : e.message); $('#btRun').disabled = false; }
};
function showBacktestError(message) {
  btLocalError = message;
  $('#btStatus').className = 'pill red';
  $('#btStatus').textContent = /server needs the backtest update/i.test(message) ? 'Local server restart required' : `Not started: ${message}`;
  $('#btStatus').title = message;
  $('#btPipe').innerHTML = `<div class="pipe-head"><span class="pipe-title">Backtest pipeline</span><span class="pill red">not started</span></div><div class="pipe-note err">${esc(message)}</div>`;
  toast(message, true);
}

// ---------- progress pipelines (backtest, agent scan, stop guard, brain) ----------
const PIPE_PAGES = ['paper', 'live', 'backtest'];
let prog = null, progTimer = null;
const lastJobStatus = {};
function fmtDur(ms) {
  ms = Math.max(0, ms);
  if (ms < 1000) return Math.round(ms) + 'ms';
  const sec = ms / 1000;
  if (sec < 60) return sec.toFixed(1) + 's';
  return Math.floor(sec / 60) + 'm ' + String(Math.floor(sec % 60)).padStart(2, '0') + 's';
}
function ago(ms) { return ms < 5000 ? 'just now' : fmtDur(ms).replace(/\.\ds$/, 's') + ' ago'; }
function pipelineHtml(job, now, title) {
  if (!job) return `<div class="pipe-head"><span class="pipe-title">${esc(title)}</span><span class="pill">not run yet since server start</span></div>`;
  const n = job.steps.length;
  const progress = job.steps.reduce((s, x) => s + (x.status === 'done' || x.status === 'skipped' ? 1 : x.status === 'active' ? (x.pct || 0) : 0), 0);
  const pct = job.status === 'running' ? Math.min(0.99, progress / n) : 1;
  const pill = job.status === 'running'
    ? `<span class="pill blue"><span class="spin"></span> running · ${fmtDur(now - job.startedAt)}</span>`
    : job.status === 'done'
      ? `<span class="pill green">✓ done ${ago(now - job.finishedAt)} · took ${fmtDur(job.finishedAt - job.startedAt)}</span>`
      : `<span class="pill red">✗ failed ${ago(now - job.finishedAt)}</span>`;
  const icon = (st, i) => st === 'active' ? '<span class="spin"></span>'
    : `<span class="ps-ic ${st}">${st === 'done' ? '✓' : st === 'failed' ? '✕' : st === 'skipped' ? '–' : i + 1}</span>`;
  const steps = job.steps.map((x, i) => {
    const took = x.t0 ? fmtDur((x.t1 || now) - x.t0) : '';
    const meta = x.status === 'active' ? `${took}${x.pct ? ' · ' + Math.round(x.pct * 100) + '%' : ''}` : x.status === 'skipped' ? 'skipped' : x.status === 'pending' ? 'waiting' : took;
    return `<div class="pipe-step ${x.status}"><div class="ps-top">${icon(x.status, i)}<span>${esc(x.label)}</span></div>
      <div class="ps-detail" title="${esc(x.detail)}">${esc(x.detail) || '&nbsp;'}</div><div class="ps-meta">${meta}</div>
      <div class="ps-bar"><i style="width:${Math.round((x.status === 'done' ? 1 : x.status === 'active' ? x.pct || 0.04 : 0) * 100)}%"></i></div></div>`;
  }).join('');
  const failed = job.status === 'failed';
  return `<div class="pipe-head"><span class="pipe-title">${esc(job.title || title)}</span>${pill}</div>
    <div class="pipe-steps" style="--n:${n}">${steps}</div>
    <div class="pipe-total${failed ? ' fail' : ''}"><div class="bar"><i style="width:${Math.round(pct * 100)}%"></i></div><b>${Math.round(pct * 100)}%</b></div>
    ${job.error ? `<div class="pipe-note err">✕ ${esc(job.error)}</div>` : job.note ? `<div class="pipe-note">→ ${esc(job.note)}</div>` : ''}`;
}
function idleBacktestPipeline() {
  const labels = ['Download Nobitex history', 'Replay selected strategies', 'Simulate shared wallet', 'Save research result'];
  return `<div class="pipe-head"><span class="pipe-title">Backtest pipeline</span><span class="pill">ready</span></div>`
    + `<div class="pipe-steps" style="--n:4">${labels.map((label, i) => `<div class="pipe-step pending"><div class="ps-top"><span class="ps-ic pending">${i + 1}</span><span>${label}</span></div><div class="ps-detail">Waiting for a run</div><div class="ps-meta">waiting</div><div class="ps-bar"><i style="width:0%"></i></div></div>`).join('')}</div>`
    + `<div class="pipe-note">Choose Dip strategies and press Run backtest. Progress appears here. The last saved result below remains available after a server restart.</div>`;
}
function renderProgress() {
  if (!prog) { const bt = $('#btPipe'); if (bt && !btLocalError) bt.innerHTML = idleBacktestPipeline(); return; }
  const now = Date.now() + (prog.offset || 0);
  const J = prog.jobs || {};
  // agent scan + stop guard (paper + live pages)
  const next = prog.nextCycleAt - now;
  const g = J.guard;
  const foot = `<div class="pipe-foot">
    <span class="pill">${J.cycle && J.cycle.status === 'running' ? 'scanning now…' : `next scan in ${next > 0 ? fmtDur(next).replace(/\.\ds$/, 's') : 'a moment'}`} · every ${Math.round(prog.cycleEveryMs / 60000)} min</span>
    <span class="pill ${g && g.status === 'running' ? 'blue' : ''}">${g && g.status === 'running' ? '<span class="spin"></span> stop guard checking…' : `stop guard: ${g ? 'checked ' + ago(now - g.finishedAt) : 'starts within 1 min'} · ${prog.openPositions} open trade(s) · every 1 min`}</span></div>`;
  const cyc = pipelineHtml(J.cycle, now, 'Agent scan') + foot;
  for (const id of ['#paperPipe', '#livePipe']) { const el = $(id); if (el) el.innerHTML = cyc; }
  // backtest page
  const bt = $('#btPipe');
  if (bt) bt.innerHTML = btLocalError
    ? `<div class="pipe-head"><span class="pipe-title">Backtest pipeline</span><span class="pill red">not started</span></div><div class="pipe-note err">${esc(btLocalError)}</div>`
    : J.backtest ? pipelineHtml(J.backtest, now, 'Backtest') : idleBacktestPipeline();
  // brain card (paper page)
  const tp = $('#trainPipe');
  if (tp) tp.innerHTML = J.train ? pipelineHtml(J.train, now, 'Brain training') : '';
}
function visiblePage() { const p = document.querySelector('.page.show'); return p ? p.id.replace('page-', '') : ''; }
async function pollProgress() {
  clearTimeout(progTimer);
  if (!state.token || !state.me || !PIPE_PAGES.includes(visiblePage())) { progTimer = setTimeout(pollProgress, 4000); return; }
  try {
    const p = await api('/api/progress', { quiet: true });
    p.offset = p.serverTime - Date.now();
    const prevOpen = prog ? prog.openPositions : p.openPositions;
    prog = p;
    renderProgress();
    // a job just finished -> refresh what it changed
    for (const [name, j] of Object.entries(p.jobs || {})) {
      if (lastJobStatus[name] === 'running' && j.status !== 'running') {
        if (name === 'backtest') { loadBacktest(); loadMarginMarkets(); }
        if (name === 'cycle' || name === 'train') loadAgent();
      }
      lastJobStatus[name] = j.status;
    }
    if (p.openPositions !== prevOpen) loadAgent(); // the stop guard opened/closed something
  } catch {}
  const running = prog && Object.values(prog.jobs || {}).some(j => j.status === 'running');
  progTimer = setTimeout(pollProgress, running ? 1000 : 3000);
}
setInterval(() => { if (prog && PIPE_PAGES.includes(visiblePage())) renderProgress(); }, 1000); // live clocks between polls
renderProgress();


// every action button shows a spinner + blocks double clicks while it works
async function busy(btn, fn) {
  if (btn.classList.contains('busy')) return;
  const html = btn.innerHTML, w = btn.offsetWidth;
  btn.classList.add('busy'); btn.style.minWidth = w + 'px';
  btn.innerHTML = `<span class="spin"></span> ${esc(btn.textContent.replace(/^[^\w]+/, '').trim())}…`;
  try { return await fn(); } finally { btn.classList.remove('busy'); btn.innerHTML = html; btn.style.minWidth = ''; }
}
['refreshPos', 'refreshOrders', 'addAlertBtn', 'saveAcctBtn', 'trainBrainBtn', 'paperRefresh', 'liveRefresh', 'paperReset',
  'saveCfg', 'saveWatch', 'saveCoinLeverage', 'saveMyBot', 'testMyBot', 'changePwBtn', 'saveGlobal'].forEach(id => {
  const b = $('#' + id);
  if (!b || !b.onclick) return;
  const f = b.onclick;
  b.onclick = (e) => busy(b, () => f.call(b, e));
});

let btStratTouched = false;
const BT_CHOICES = [
  ['auto', 'Auto · baseline exit', 'Trade Man brain is not replayed'],
  ['dip', 'Dip · TP 1 / SL 4', ''],
  ['dip_bal', 'Dip · Balanced', 'TP 1.5 / SL 3'],
  ['dip_wide', 'Dip · Wide', 'TP 2 / SL 3'],
  ['rally_short', 'Rally Short', 'Shorts only'],
];
const BT_LEV_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
let stagedCatalog = [];
let promotionFingerprint = '';
async function loadPipelineChoices() {
  const cap = await api('/api/backtest/capabilities', { quiet: true });
  stagedCatalog = cap.staged || [];
  const present = new Set(stagedCatalog.map(x => x.key));
  $('#btStrategy').querySelectorAll('[data-stage-option]').forEach(el => { if (!present.has(el.value)) el.remove(); });
  $('#btStrategyChoices').querySelectorAll('[data-stage-row]').forEach(el => { if (!present.has(el.dataset.stageRow)) el.remove(); });
  for (const item of stagedCatalog) {
    const existing = $('#btStrategy').querySelector(`option[value="${item.key}"]`);
    if (existing) {
      const note = $('#btStrategyChoices').querySelector(`[data-stage-row="${item.key}"] small`);
      if (note) note.textContent = `Paper Lab · ${item.timeframe || '1 hour'} · ${item.backtestId ? `tested run #${item.backtestId}` : 'ready to test'}`;
      continue;
    }
    const option = new Option(item.label, item.key);
    option.dataset.stageOption = item.key;
    $('#btStrategy').add(option);
    const row = document.createElement('div'); row.className = 'bt-strategy-row'; row.dataset.stageRow = item.key;
    row.innerHTML = `<label><input type="checkbox" data-bt-key="${esc(item.key)}"><span><b>${esc(item.label)}</b><small>Paper Lab · ${esc(item.timeframe || '1 hour')} · ${item.backtestId ? `tested run #${item.backtestId}` : 'ready to test'}</small></span></label><div class="bt-row-lev"><span>Max leverage</span><select data-bt-lev="${esc(item.key)}" aria-label="${esc(item.label)} backtest leverage">${BT_LEV_OPTIONS.map(n => `<option value="${n}"${n === 5 ? ' selected' : ''}>${n}x</option>`).join('')}</select></div>`;
    $('#btStrategyChoices').appendChild(row);
  }
  const box = $('#btPromotionRows'), card = $('#btPromotionCard');
  if (!box || !card) return;
  const canManageStrategies = state.me?.role === 'admin' || !!state.me?.canManageStrategies;
  card.style.display = canManageStrategies && stagedCatalog.length ? '' : 'none';
  const fingerprint = JSON.stringify([stagedCatalog, state.accounts.map(a => [a.id, a.name, a.is_active]), state.me?.role, canManageStrategies]);
  if (fingerprint !== promotionFingerprint) {
    promotionFingerprint = fingerprint;
    box.innerHTML = stagedCatalog.map(item => `<div class="promotion-row"><div><b>${esc(item.label)}</b><small>${item.result ? `Run #${item.backtestId} · ${item.result.days} days · ${item.result.trades} trades · ${item.result.returnPct.toFixed(2)}% net · ${item.result.maxDdPct.toFixed(2)}% worst drop · ${item.result.missing} missing coins` : 'A standalone completed backtest is required before Live availability.'}</small></div><div class="promotion-accounts">${item.paperBacktestOnly ? '<span class="pill blue">Paper + Backtest only</span>' : state.accounts.filter(a => a.is_active && (!item.accountOnly || a.id === item.accountOnly)).map(a => `<label><input type="checkbox" data-promote-account="${esc(item.key)}" value="${a.id}"${item.accounts.includes(a.id) ? ' checked' : ''}> ${esc(a.name)}</label>`).join('')}</div><div class="promotion-actions">${item.paperBacktestOnly ? '' : `<button class="btn btn-ghost btn-sm" data-bt-promote="${esc(item.key)}"${item.result ? '' : ' disabled title="Select only this strategy above and run its backtest first"'}>${item.result ? (item.liveReady ? (state.me?.role === 'admin' ? 'Update accounts' : 'Update my Live access') : 'Make available for Live') : 'Run standalone test first'}</button>${item.liveReady ? `<button class="btn btn-danger btn-sm" data-bt-revoke="${esc(item.key)}">Remove from Live</button>` : ''}`}${state.me?.role === 'admin' ? `<button class="btn btn-ghost btn-sm" data-bt-unstage="${esc(item.id)}"${item.liveReady ? ' disabled title="Remove from Live first"' : ''}>Remove from Backtest</button>` : ''}</div></div>`).join('');
  }
  syncBacktestSelection();
}
document.addEventListener('click', async e => {
  const key = e.target?.dataset?.btPromote; if (!key) return;
  const accountIds = [...document.querySelectorAll(`[data-promote-account="${key}"]:checked`)].map(x => Number(x.value));
  if (!accountIds.length) { toast('Choose at least one account.', true); return; }
  try {
    await api('/api/backtest/promote', { method: 'POST', body: JSON.stringify({ strategy: key, accountIds }) });
    toast('Strategy is available, but off, for the chosen accounts. Enable it in Live settings when ready.');
    await loadPipelineChoices(); loadAgent();
  } catch (err) { toast(err.message, true); }
});
document.addEventListener('click', async e => {
  const key = e.target?.dataset?.btRevoke; if (!key) return;
  if (!confirm(`Remove ${key} from ${state.me?.role === 'admin' ? 'Live for every account' : 'your Live account'}? No new entries will use it. Existing positions keep their exchange protection.`)) return;
  try { await api(`/api/backtest/promote/${encodeURIComponent(key)}`, { method: 'DELETE' }); toast('Removed from Live availability.'); await loadPipelineChoices(); loadAgent(); loadLab(); }
  catch (err) { toast(err.message, true); }
});
document.addEventListener('click', async e => {
  const id = e.target?.dataset?.btUnstage; if (!id) return;
  if (!confirm(`Remove ${id} from Backtest choices? Saved historical results stay in the database. You can stage it again from Paper Lab.`)) return;
  try { await api(`/api/lab/stage/${encodeURIComponent(id)}`, { method: 'DELETE' }); toast('Removed from Backtest choices.'); await loadPipelineChoices(); loadLab(); }
  catch (err) { toast(err.message, true); }
});
$('#btStrategyChoices').innerHTML = BT_CHOICES.map(([key, label, note]) => `<div class="bt-strategy-row"><label><input type="checkbox" data-bt-key="${key}"${key === 'auto' ? ' checked' : ''}><span><b>${esc(label)}</b>${note ? `<small>${esc(note)}</small>` : ''}<small>1-hour candles</small></span></label><div class="bt-row-lev"><span>Max leverage</span><select data-bt-lev="${key}" aria-label="${esc(label)} backtest leverage">${BT_LEV_OPTIONS.map(n => `<option value="${n}"${n === 5 ? ' selected' : ''}>${n}x</option>`).join('')}</select></div></div>`).join('');
['#btStrategy', '#btDays', '#btAmount'].forEach(id => $(id).addEventListener('change', () => { btStratTouched = true; renderSelectedComparison(); }));
function syncBacktestSelection() {
  const selected = [...$('#btStrategy').selectedOptions].map(o => o.value);
  document.querySelectorAll('[data-bt-key]').forEach(el => { el.checked = selected.includes(el.dataset.btKey); });
  $('#btSelectionHint').textContent = `${selected.length} strategies · ${marginMeta.filter(x => x.backtestSelected).length} Backtest coins · ${Object.keys(btCoinLeverages).length} custom coin caps · one simulated wallet. Auto uses its baseline exit; the historical brain is not reconstructed. Live settings stay unchanged.`;
  $('#btRun').textContent = 'Run Nobitex backtest';
  renderSelectedComparison();
}
$('#btStrategy').addEventListener('change', syncBacktestSelection);
$('#btStrategyChoices').addEventListener('change', e => {
  const el = e.target;
  if (el.matches('[data-bt-lev]')) { btStratTouched = true; renderSelectedComparison(); return; }
  if (!el.matches('[data-bt-key]')) return;
  const option = [...$('#btStrategy').options].find(o => o.value === el.dataset.btKey);
  if (option) option.selected = el.checked;
  btStratTouched = true; btLocalError = '';
  syncBacktestSelection(); renderProgress();
});
function selectBacktestStrategies(keys) { [...$('#btStrategy').options].forEach(o => { o.selected = keys.includes(o.value); }); btStratTouched = true; syncBacktestSelection(); }
$('#btSelectOne').onclick = () => selectBacktestStrategies(['auto']);
$('#btSelectAll').onclick = () => selectBacktestStrategies([...$('#btStrategy').options].map(o => o.value));
$('#btSelectNone').onclick = () => selectBacktestStrategies([]);
$('#btLoadLast').onclick = () => {
  const r = lastBtResult; if (!r) return toast('No saved run yet.', true);
  const keys = r.strategies || String(r.strategy || '').split(',');
  selectBacktestStrategies(keys);
  document.querySelectorAll('[data-bt-lev]').forEach(el => { el.value = String(r.leverages?.[el.dataset.btLev] || r.lev || 5); });
  btCoinLeverages = Object.fromEntries(Object.entries(r.coinLeverages || {}).filter(([, value]) => Number(value) !== 5));
  renderBacktestCoinLeverage();
  if ([...$('#btDays').options].some(o => Number(o.value) === Number(r.days))) $('#btDays').value = String(r.days);
  $('#btAmount').value = String(r.startUsdt || 100);
  renderSelectedComparison();
};
function renderSelectedComparison() {
  const box = $('#btSelectedCompare'); if (!box) return;
  const keys = [...$('#btStrategy').selectedOptions].map(o => o.value);
  if (!keys.length) { box.textContent = 'Select one or more strategies above.'; return; }
  const runKeys = lastBtResult?.strategies || [];
  const leverageMatch = keys.every(key => Number(document.querySelector(`[data-bt-lev="${key}"]`)?.value || 5) === Number(lastBtResult?.leverages?.[key] || lastBtResult?.lev || 5));
  const coinMatch = JSON.stringify(Object.fromEntries(Object.entries(btCoinLeverages).sort(([a], [b]) => a.localeCompare(b)))) === JSON.stringify(Object.fromEntries(Object.entries(lastBtResult?.coinLeverages || {}).sort(([a], [b]) => a.localeCompare(b))));
  const localRun = !!(lastBtResult && keys.length === runKeys.length && keys.every(key => runKeys.includes(key))
    && Number($('#btDays').value) === Number(lastBtResult.days) && Number($('#btAmount').value) === Number(lastBtResult.startUsdt) && leverageMatch && coinMatch);
  const rows = keys.map(key => {
    const label = strategyLabel(key), matches = localRun && runKeys.includes(key);
    const split = matches ? lastBtResult.byStrategy?.[key] : null;
    return `<tr><th scope="row">${esc(label)}</th><td>1 hour</td><td>${matches ? lastBtResult.days + ' days' : 'run needed'}</td><td>${split?.n ?? '–'}</td><td>${split?.netUsdt != null ? usdS(split.netUsdt) + ' USDT contribution' : '–'}</td><td>${matches ? 'Included in latest shared-wallet run' : 'Run backtest to compare'}</td></tr>`;
  });
  box.innerHTML = `<div class="paper-table-scroll"><table><thead><tr><th>Strategy</th><th>Timeframe</th><th>History</th><th>Trades</th><th>Net result</th><th>Status</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`
    + (localRun ? `<p class="hint">Shared wallet: ${pctFmt(lastBtResult.returnPct)} return · ${lastBtResult.maxDdPct.toFixed(1)}% worst drop. Per-strategy figures are contributions, not standalone returns.</p>` : '');
}
$('#paperToBacktest').onclick = () => showPage('backtest');

// ---------- Telegram link status (admin Settings) ----------
async function loadTgStatus() {
  const el = $('#tgStatus'); if (!el) return;
  try {
    const t = await api('/api/telegram/status', { quiet: true });
    if (!t.botToken) { el.innerHTML = '❌ No bot token. Put <b>TELEGRAM_BOT_TOKEN</b> in .env and restart.'; return; }
    if (t.error && !t.bot) { el.innerHTML = `❌ Telegram not reachable: ${esc(t.error)}${t.proxy ? '' : ' — set TELEGRAM_PROXY in .env (Telegram is filtered in Iran).'}`; return; }
    const bot = t.bot ? `<b>@${esc(t.bot)}</b>` : 'the bot';
    el.innerHTML = t.linked
      ? `✅ Telegram linked: LIVE agent + alert messages go to <b>@${esc(t.username)}</b> via ${bot}${t.proxy ? ` (proxy ${esc(t.proxy)})` : ''}.`
      : `⏳ Bot ${bot} works. <b>@${esc(t.username || '?')}</b>: open ${t.bot ? `<a href="https://t.me/${esc(t.bot)}" target="_blank" rel="noopener">t.me/${esc(t.bot)}</a>` : 'the bot'} and press <b>Start</b> — linked automatically within 1 minute.`;
  } catch { el.textContent = 'Telegram status unavailable.'; }
}
setInterval(() => { if ($('#page-settings')?.classList.contains('show') && state.me && state.me.role === 'admin') loadTgStatus(); }, 15000);

// Backtest start amount: what YOU typed last (remembered), otherwise your live
// margin wallet balance. An old result never overwrites it.
(function initBtAmount() {
  const el = $('#btAmount');
  let saved = null;
  try { saved = localStorage.getItem('nx_bt_amount'); } catch {}
  if (saved && Number(saved) >= 1) el.value = saved;
  el.addEventListener('input', () => { try { localStorage.setItem('nx_bt_amount', el.value); } catch {} });
  const fill = () => {
    let typed = null; try { typed = localStorage.getItem('nx_bt_amount'); } catch {}
    if (typed || !agentData || agentData.live.freeUsdt == null || document.activeElement === el) return;
    const w = Number(agentData.live.freeUsdt);
    if (w >= 1) el.value = String(+w.toFixed(2));
  };
  fill(); setInterval(fill, 2000);
})();

let liveSetTouched = false;
const LIVE_ROWS = [
  ['auto', 'Auto · Trade Man exit', 'Current Dip entries; exit selected by proven brain'],
  ['dip', 'Dip · TP 1 / SL 4', 'Trend Dip and Panic Dip'],
  ['dip_bal', 'Dip · Balanced TP 1.5 / SL 3', 'Paper Lab exit variant'],
  ['dip_wide', 'Dip · Wide TP 2 / SL 3', 'Paper Lab exit variant'],
  ['rally_short', 'Rally Short', 'Use the separate short switch below'],
];
function renderUserLeverage(settings, extraLabels = {}) {
  const box = $('#userLeverageRows'); if (!box) return;
  const labels = { ...Object.fromEntries(LIVE_ROWS.map(([key, label]) => [key, label])), ...extraLabels };
  const active = Object.entries(settings).filter(([, row]) => row.enabled);
  box.innerHTML = active.length ? active.map(([key, row]) => `<label class="user-leverage-row"><span><b>${esc(labels[key] || key)}</b><small>Already enabled by admin</small></span><select data-user-lev="${esc(key)}" aria-label="${esc(labels[key] || key)} leverage">${[1, 2, 3, 5].map(n => `<option value="${n}"${Number(row.leverage) === n ? ' selected' : ''}>${n}x</option>`).join('')}</select></label>`).join('')
    : '<p class="hint">No strategy is enabled for your account. Ask the admin to enable one before setting leverage.</p>';
  $('#saveUserLeverage').disabled = !active.length;
  $('#userLeverageStatus').textContent = active.length ? 'Changes apply to new positions after you save. Existing positions keep their current protection.' : '';
}
$('#saveUserLeverage').onclick = async () => {
  const leverages = Object.fromEntries([...document.querySelectorAll('[data-user-lev]')].map(el => [el.dataset.userLev, Number(el.value)]));
  if (!Object.keys(leverages).length) return;
  if (Object.values(leverages).some(v => v === 5) && !confirm('Set 5x leverage for a live strategy? Losses grow faster and an adverse move can liquidate the position. Continue?')) return;
  try {
    await api('/api/agent/live/leverage', { method: 'PUT', body: JSON.stringify({ leverages }) });
    $('#userLeverageStatus').textContent = 'Saved. New positions will use these leverage limits.';
    toast('Your leverage was saved.');
    loadAgent();
  } catch (e) { $('#userLeverageStatus').textContent = e.message; toast(e.message, true); }
};
function renderLiveStrategyRows(settings, extraLabels = {}) {
  const box = $('#liveStrategyRows');
  if (!box) return;
  const rows = [...LIVE_ROWS, ...Object.entries(extraLabels).filter(([key]) => !LIVE_ROWS.some(r => r[0] === key)).map(([key, label]) => [key, label, 'Promoted from a standalone Backtest · off until enabled here'])];
  box.innerHTML = rows.map(([key, label, sub]) => {
    const row = settings[key] || { enabled: false, leverage: 3 };
    const short = key === 'rally_short';
    return `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;border:1px solid #334155;border-radius:10px;padding:10px 12px;background:#020817">`
      + `<label style="display:flex;align-items:center;gap:10px;margin:0;cursor:pointer"><input type="checkbox" data-live-key="${key}" style="width:18px;height:18px;flex:none"${row.enabled ? ' checked' : ''}${short ? ' disabled' : ''}><span><b>${esc(label)}</b><small style="display:block;color:var(--muted)">${esc(sub)}</small></span></label>`
      + `<label style="display:flex;align-items:center;gap:6px;margin:0;font-size:13px">Leverage <select data-live-lev="${key}" style="width:auto;min-width:76px" aria-label="${esc(label)} leverage"${key === 'lab_grid15' ? ' disabled title="Grid mirrors Paper at 1x"' : ''}>${(key === 'lab_grid15' ? [1] : [1, 2, 3, 5]).map(n => `<option value="${n}"${Number(row.leverage) === n ? ' selected' : ''}>${n}x</option>`).join('')}</select></label></div>`;
  }).join('') + `<div class="hint" style="border:1px dashed #475569;border-radius:10px;padding:10px 12px">New lab strategies appear here after an admin stages them, runs a standalone backtest, and makes them available for this account. They stay off until enabled and saved.</div>`;
  box.querySelectorAll('input,select').forEach(el => el.addEventListener('change', () => { liveSetTouched = true; showLiveSetHint(); }));
}
function readLiveStrategyRows() {
  return Object.fromEntries([...document.querySelectorAll('[data-live-lev]')].map(el => { const key = el.dataset.liveLev; return [key, { enabled: key === 'rally_short' ? $('#cfgLiveShorts').checked : !!document.querySelector(`[data-live-key="${key}"]`)?.checked,
    leverage: Number(el.value || 3) }]; }));
}
const LIVE_SET_INFO = {
  auto: 'Trade Man compares what it learned about the 3 exits for each setup and uses TP 1/SL 4 unless a brain has PROVEN (on unseen trades) that another exit is better.',
  dip: '3y backtest, 3x: 89% wins, 10 → 109 USDT, worst drop −28%.',
  dip_bal: '3y backtest, 3x: 79% wins, 10 → 105 USDT, worst drop −44%.',
  dip_wide: '3y backtest, 3x: 69% wins, 10 → 119 USDT, worst drop −53%.',
};
function showLiveSetHint() {
  const rows = readLiveStrategyRows();
  const active = Object.entries(rows).filter(([, row]) => row.enabled).map(([key, row]) => `${document.querySelector(`[data-live-key="${key}"]`)?.parentElement?.querySelector('b')?.textContent || key} ${row.leverage}x`);
  $('#liveSetHint').textContent = `New entries: ${active.length ? active.join(' · ') : 'none (all strategies off)'}. Existing positions keep their protection. Panic Dip is capped at 2x. One whole-wallet long slot is shared across enabled Dip profiles; enabling several exit profiles does not multiply simultaneous positions. Save to apply.`;
}
['#cfgLiveStrat', '#cfgLiveLev', '#cfgLiveShorts'].forEach(id => $(id).addEventListener('change', () => { liveSetTouched = true; showLiveSetHint(); }));
$('#cfgLiveShorts').addEventListener('change', () => { const row = document.querySelector('[data-live-key="rally_short"]'); if (row) row.checked = $('#cfgLiveShorts').checked; });
// "what Trade Man checks before opening" for the selected coin (live strategy)
let ckBusy = false;
let wBusy = false;
async function loadWatchTable() {
  if (wBusy || !state.current || !$('#watchTable')) return;
  wBusy = true;
  try {
    const w = await api(`/api/agent/watch?accountId=${state.current.id}`, { quiet: true });
    $('#watchStrat').textContent = `${w.strategyName} · ${w.lev}x · long only`;
    const yn = (b) => b ? '<span style="color:#4ade80">yes</span>' : '<span style="color:#f87171">no</span>';
    $('#watchTable').innerHTML = w.rows.map(r => `<tr><td><b>${esc(r.coin)}</b></td><td class="mono">${r.price ? fmt(+Number(r.price).toPrecision(6)) : '–'}</td><td>${r.up200 == null ? '–' : yn(r.up200)}</td><td>${r.up1200 == null ? '–' : yn(r.up1200)}</td><td class="mono">${r.rsi != null ? Number(r.rsi).toFixed(1) : '–'}</td><td>${r.grade === 'A+' ? '<b style="color:#4ade80">SIGNAL — buy</b>' : esc(r.why)}</td><td>${r.short == null ? '<span style="color:var(--muted)">off</span>' : r.short === 'SHORT signal' ? '<b style="color:#f87171">SIGNAL — short</b>' : esc(r.short)}</td><td style="color:${r.market === 'ok' ? '#4ade80' : '#fbbf24'}">${esc(r.market)}</td></tr>`).join('');
  } catch { $('#watchTable').innerHTML = '<tr><td colspan=7 style="color:var(--muted)">coin table unavailable right now</td></tr>'.replace('colspan=7', 'colspan=8'); }
  finally { wBusy = false; }
}
async function loadTracker() {
  if (!state.current || !$('#trackerBox')) return;
  try {
    const t = await api(`/api/agent/tracker?accountId=${state.current.id}`, { quiet: true });
    const row = (name, x, verdict) => `<tr><td><b>${name}</b></td><td>${x.n}</td><td>${x.winRate == null ? '–' : x.winRate.toFixed(0) + '%'}</td><td>${x.avgR == null ? '–' : rFmt(x.avgR)}</td><td style="color:${posCol(x.pnl)}">${usdS(x.pnl)} USDT</td><td>${x.slipPct == null ? '–' : x.slipPct.toFixed(2) + '%'}</td><td style="color:${/WORSE/.test(verdict) ? '#f87171' : /in line/.test(verdict) ? '#4ade80' : 'var(--muted)'}">${esc(verdict)}</td></tr>`;
    $('#trackerBox').innerHTML = `<div style="overflow:auto"><table><thead><tr><th></th><th>Trades</th><th>Win %</th><th>Avg R</th><th>Profit</th><th>Entry slippage</th><th>Verdict</th></tr></thead><tbody>`
      + `<tr><td><b>Backtest expects</b></td><td>${t.expected.n}</td><td>${t.expected.winRate.toFixed(0)}%</td><td>${rFmt(t.expected.avgR)}</td><td>–</td><td>–</td><td style="color:var(--muted)">${esc(String(t.expected.at || '').slice(0, 16))}</td></tr>`
      + row('Live (real)', t.live, t.liveVerdict) + row('Paper', t.paper, t.paperVerdict) + '</tbody></table></div>';
  } catch { $('#trackerBox').textContent = 'tracker unavailable right now'; }
  const L = agentData && agentData.live;
  if (L && $('#pauseBtn')) {
    $('#pauseBtn').textContent = L.paused ? '▶ Resume live trading' : '⏸ Pause new live trades';
    $('#pauseInfo').textContent = L.paused ? `PAUSED — ${L.pausedWhy || ''}` : `kill switch pauses at −${L.killDd || 30}% from the peak (${(L.peak || 0).toFixed(2)} USDT)`;
    $('#pauseInfo').style.color = L.paused ? '#fbbf24' : 'var(--muted)';
  }
}
if ($('#pauseBtn')) $('#pauseBtn').onclick = async () => {
  const L = agentData && agentData.live; if (!L || !state.current) return;
  if (!L.paused && !confirm('Pause NEW live trades? An open trade keeps its stop/target on Nobitex.')) return;
  try { await api('/api/agent/live/pause', { method: 'POST', body: JSON.stringify({ account_id: state.current.id, paused: !L.paused }) }); toast(L.paused ? 'Live trading resumed ✓' : 'New live trades paused ✓'); loadAgent(); }
  catch (e) { toast(e.message, true); }
};
async function loadChecklist() {
  loadWatchTable(); if (state.me?.role === 'admin' || state.me?.canResearch) loadTracker();
  if (ckBusy || !state.current || !$('#liveChecklist')) return;
  ckBusy = true;
  try {
    const c = await api(`/api/agent/checklist?accountId=${state.current.id}&market=${encodeURIComponent(state.focus)}`, { quiet: true });
    $('#ckCoin').textContent = `${c.market.replace('USDT', '')} · ${c.strategyName}`;
    $('#liveChecklist').innerHTML = c.groups.map(g => `<div style="margin:6px 0 2px;color:var(--fg);font-weight:600">${esc(g.title)}</div>`
      + g.checks.map(x => `<div style="display:flex;gap:8px"><span style="color:${x.ok ? '#4ade80' : '#f87171'}">${x.ok ? '✓' : '✗'}</span><span>${esc(x.name)}</span></div>`).join('')).join('')
      + `<div style="margin-top:8px">${c.grade === 'A+' ? '<b style="color:#4ade80">All strategy rules pass — a trade opens if the market check and safety pass too.</b>' : 'No trade now: a ✗ above is why.'}</div>`;
  } catch { $('#liveChecklist').textContent = 'checklist unavailable right now'; }
  finally { ckBusy = false; }
}
