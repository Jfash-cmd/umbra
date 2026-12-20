// Umbra Wallet UI. Talks only to the local Umbra daemon (same origin, enforced by CSP).
const $ = (id) => document.getElementById(id);
const state = { privacy: true, symbol: 'tBNB', explorer: '', flows: [], showBoot: false };

const FLOW_LABEL = {
  'rpc-read': 'Chain read', nonce: 'Nonce', 'gas-estimate': 'Gas estimate', 'sponsor-check': 'MegaFuel check',
  broadcast: 'Broadcast', 'receipt-poll': 'Confirmation', 'name-lookup': '.bnb lookup', price: 'Price',
  'ip-echo': 'IP check', 'rpc-proxy': 'RPC proxy', 'nym-bootstrap': 'Nym bootstrap', other: 'Other',
};
const STEPS = [
  ['resolve-name', 'Resolve recipient', 'SPACE ID registry read over RPC'],
  ['gas-estimate', 'Estimate gas', 'reveals the exact call you are about to make'],
  ['sponsor-check', 'Ask MegaFuel to sponsor', 'reveals sender, recipient and data before signing'],
  ['nonce', 'Get nonce', 'reveals that this address is about to send'],
  ['sign', 'Sign locally', 'your key never leaves this machine'],
  ['broadcast', 'Broadcast', 'reveals who sent the transaction'],
  ['confirm', 'Wait for confirmation', 'reveals interest in this transaction, and timing'],
];

async function api(path, body) {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'content-type': 'application/json', 'x-umbra': '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return res.json();
}

const short = (s, n = 6) => (s && s.length > 2 * n + 3 ? `${s.slice(0, n + 2)}…${s.slice(-n)}` : s ?? '');
const fmtMs = (ms) => (ms == null ? '' : ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`);
const time = (ts) => new Date(ts).toLocaleTimeString([], { hour12: false });
const idLabel = (id) => (!id ? '' : id.startsWith('wallet:') ? 'wallet' : id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- state + wallet ----------
async function loadState() {
  const s = await api('/api/state');
  state.symbol = s.symbol;
  state.explorer = s.explorer;
  $('network').textContent = s.network;
  $('address').textContent = s.address;
  $('symbol').textContent = $('symbol2').textContent = s.symbol;
  $('proxyUrl').textContent = s.rpcProxy;
  $('sponsorInfo').textContent = s.sponsorPolicy ? 'your MegaFuel policy' : 'public MegaFuel policies';
  renderTunnels(s.tunnels);
  refreshBalance();
}

async function refreshBalance() {
  $('refresh').disabled = true;
  $('balance').textContent = '…';
  try {
    const b = await api('/api/balance', { privacy: state.privacy });
    $('balance').textContent = b.balance == null ? 'error' : Number(b.balance).toFixed(4);
    $('balance').title = b.balanceError ?? '';
    $('usd').textContent = b.usd && b.balance != null ? `≈ $${(Number(b.balance) * b.usd).toFixed(2)}  ·  BNB $${b.usd}` : ' ';
  } finally {
    $('refresh').disabled = false;
  }
}

$('copyAddr').onclick = () => navigator.clipboard.writeText($('address').textContent);
$('refresh').onclick = refreshBalance;

$('privacy').onchange = (e) => {
  state.privacy = e.target.checked;
  $('privacyLabel').textContent = state.privacy ? 'Privacy on' : 'Privacy off';
  $('offBanner').hidden = state.privacy;
  $('sendBtn').textContent = state.privacy ? 'Send privately' : 'Send (no privacy)';
};

// ---------- tunnels ----------
function renderTunnels(list) {
  const wanted = list.filter((t) => t.role === 'identity');
  $('tunnels').innerHTML = wanted.map((t) => {
    const cls = t.dead ? 'dead' : t.ready ? 'up' : '';
    const tip = `${t.identity}\ntunnel ${t.id} (pid ${t.pid})\n${t.ready ? `ready in ${fmtMs(t.readyMs)}` : 'connecting to the mixnet…'}${t.exitIp ? `\nexit ${t.exitIp}` : ''}`;
    return `<span class="tunnel" title="${esc(tip)}"><span class="dot ${cls}"></span>${esc(idLabel(t.identity))}</span>`;
  }).join('');
}

// ---------- journey ----------
function resetSteps() {
  $('steps').innerHTML = STEPS.map(([key, title, why]) =>
    `<li id="step-${key}"><span class="icon"></span><div><div class="title">${title}</div><div class="detail">${why}</div></div><div class="meta"></div></li>`).join('');
}
function onStep(s) {
  const li = $(`step-${s.step}`);
  if (!li) return;
  li.className = s.status;
  const route = s.privacy === false ? 'direct, your real IP' : s.identity ? `via ${idLabel(s.identity)} tunnel` : 'on this machine';
  if (s.detail) li.querySelector('.detail').innerHTML = `${esc(s.detail)}<br><span class="via">${esc(route)}</span>`;
  li.querySelector('.meta').textContent = fmtMs(s.ms);
}

// ---------- send ----------
$('sendForm').onsubmit = async (e) => {
  e.preventDefault();
  const btn = $('sendBtn');
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = 'Sending…';
  $('result').hidden = true;
  resetSteps();
  try {
    const r = await api('/api/send', { to: $('to').value.trim(), amount: $('amount').value.trim(), sponsored: $('sponsored').checked, privacy: state.privacy });
    const el = $('result');
    el.hidden = false;
    if (r.error) {
      el.className = 'result err';
      el.textContent = r.error;
    } else {
      el.className = 'result ok';
      el.innerHTML = `${r.status === 'success' ? 'Confirmed' : r.status === 'pending' ? 'Sent (pending)' : 'Reverted'}${r.sponsored ? ' · gas paid by MegaFuel' : ''}<br><a href="${esc(r.explorerUrl)}" target="_blank" rel="noopener noreferrer">${esc(short(r.hash, 10))}</a>`;
      refreshBalance();
    }
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
};

// ---------- flows ----------
function renderStats() {
  const app = state.flows.filter((f) => f.kind !== 'nym-bootstrap' && f.note !== 'guard self-test');
  const n = (r) => app.filter((f) => f.route === r).length;
  const kinds = new Set(app.filter((f) => f.route === 'mixnet').map((f) => f.kind));
  $('stats').innerHTML = [
    [n('mixnet'), 'requests via mixnet'],
    [kinds.size, 'flow types covered'],
    [n('clearnet'), 'clearnet (comparison)'],
    [n('blocked'), 'leaks blocked'],
  ].map(([v, l]) => `<div class="stat"><div class="v">${v}</div><div class="l">${l}</div></div>`).join('');
  $('bootCount').textContent = state.flows.filter((f) => f.kind === 'nym-bootstrap').length;
}
function addFlow(f, fresh = true) {
  state.flows.push(f);
  if (state.flows.length > 600) state.flows.shift();
  renderStats();
  if (f.kind === 'nym-bootstrap' && !state.showBoot) return;
  renderRow(f, fresh);
}
function renderRow(f, fresh) {
  const tr = document.createElement('tr');
  if (fresh) tr.className = 'new';
  const status = f.error ? `<div class="sub">${esc(f.error.slice(0, 70))}</div>` : f.note ? `<div class="sub">${esc(f.note)}</div>` : '';
  tr.innerHTML = `<td>${time(f.ts)}</td><td>${esc(FLOW_LABEL[f.kind] ?? f.kind)}${f.method && f.kind !== 'nym-bootstrap' ? `<div class="sub">${esc(f.method)}</div>` : ''}</td>` +
    `<td class="host" title="${esc(f.host)}">${esc(f.host)}${status}</td><td><span class="badge ${f.route}">${f.route}</span>${f.attempt > 1 ? `<div class="sub">attempt ${f.attempt}</div>` : ''}</td>` +
    `<td>${esc(idLabel(f.identity))}${f.tunnelId ? `<div class="sub">${esc(f.tunnelId)}${f.exitIp ? ' · ' + esc(f.exitIp) : ''}</div>` : ''}</td><td class="num">${fmtMs(f.latencyMs)}${f.status ? `<div class="sub">HTTP ${f.status}</div>` : ''}</td>`;
  $('flowRows').prepend(tr);
  while ($('flowRows').children.length > 300) $('flowRows').lastChild.remove();
}
function rerenderRows() {
  $('flowRows').innerHTML = '';
  for (const f of state.flows) if (f.kind !== 'nym-bootstrap' || state.showBoot) renderRow(f, false);
}
$('showBoot').onchange = (e) => {
  state.showBoot = e.target.checked;
  rerenderRows();
};

function connectEvents() {
  const es = new EventSource('/api/events');
  es.addEventListener('hello', (e) => {
    const d = JSON.parse(e.data);
    $('flowRows').innerHTML = '';
    state.flows = [];
    state.flows = d.flows;
    rerenderRows();
    renderTunnels(d.tunnels);
    renderStats();
  });
  es.addEventListener('flow', (e) => addFlow(JSON.parse(e.data)));
  es.addEventListener('step', (e) => onStep(JSON.parse(e.data)));
  es.addEventListener('tunnels', (e) => renderTunnels(JSON.parse(e.data)));
  es.addEventListener('rotation', (e) => {
    const r = JSON.parse(e.data);
    addFlow({ ts: r.ts, kind: 'other', route: 'rotated', host: `rotated ${r.identity}: ${r.fromTunnel} → ${r.toTunnel}`, note: r.reason });
  });
}

// ---------- prove it ----------
$('echoBtn').onclick = async () => {
  const btn = $('echoBtn');
  btn.disabled = true;
  btn.textContent = 'Checking…';
  try {
    const r = await api('/api/echo', {});
    const box = $('echo');
    box.hidden = false;
    const real = (r.clearnetIp ?? '?').replace(/\.\d+\.\d+$/, '.x.x');
    box.innerHTML = `<div class="line real"><span>Your real IP (direct)</span><code>${esc(real)}</code></div>` +
      r.identities.map((i) => `<div class="line"><span>${esc(idLabel(i.identity))} tunnel</span><code>${esc(i.exitIp ?? i.error)}</code></div>`).join('');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Check what IP servers see';
  }
};
$('reportBtn').onclick = async () => {
  const btn = $('reportBtn');
  btn.disabled = true;
  try {
    const r = await api('/api/report', {});
    $('reportBody').textContent = r.markdown;
    $('reportPath').textContent = `Saved to ${r.path}`;
    $('reportDialog').showModal();
  } finally {
    btn.disabled = false;
  }
};
$('closeReport').onclick = () => $('reportDialog').close();
$('clearBtn').onclick = async () => {
  await api('/api/clear', {});
  state.flows = [];
  $('flowRows').innerHTML = '';
  renderStats();
};

resetSteps();
renderStats();
loadState();
connectEvents();
