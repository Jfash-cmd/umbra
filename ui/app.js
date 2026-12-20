// Umbra Wallet UI. Talks only to the local Umbra daemon (same origin, enforced by CSP).
const $ = (id) => document.getElementById(id);
const state = { privacy: true, symbol: 'tBNB', flows: [], showBoot: false, filter: 'all', balance: null, tunnels: [], echo: null, echoAsked: false };

const FLOW_LABEL = {
  'rpc-read': 'chain read', nonce: 'nonce', 'gas-estimate': 'gas estimate', 'sponsor-check': 'megafuel check',
  broadcast: 'broadcast', 'receipt-poll': 'confirmation', 'name-lookup': '.bnb lookup', price: 'price',
  'ip-echo': 'ip check', 'rpc-proxy': 'rpc proxy', 'nym-bootstrap': 'nym bootstrap', other: 'other',
};
const STEPS = [
  ['resolve-name', 'RESOLVE', 'who you are paying'],
  ['gas-estimate', 'GAS', 'the exact call you are about to make'],
  ['sponsor-check', 'SPONSOR', 'sender, recipient and data, before you sign'],
  ['nonce', 'NONCE', 'that this address is about to send'],
  ['sign', 'SIGN', 'nothing. your key never leaves this machine'],
  ['broadcast', 'BROADCAST', 'that you sent this transaction'],
  ['confirm', 'CONFIRM', 'your interest in it, and the timing'],
];
const IDENTITIES = [
  ['wallet', 'WALLET TUNNEL', 'balance, gas, nonce and the megafuel check'],
  ['broadcast', 'BROADCAST TUNNEL', 'only sends signed transactions'],
  ['observer', 'OBSERVER TUNNEL', 'only watches for confirmations, at random times'],
  ['public', 'PUBLIC TUNNEL', 'prices and .bnb names, tied to no wallet'],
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
const fmtMs = (ms) => (ms == null ? '' : ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`);
const time = (ts) => new Date(ts).toLocaleTimeString([], { hour12: false });
const idKey = (id) => (!id ? '' : id.startsWith('wallet:') ? 'wallet' : id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const maskIp = (ip) => (ip ? ip.replace(/\.\d+\.\d+$/, '.x.x') : '');

function toast(msg, bad = false) {
  const el = document.createElement('div');
  el.className = `toast${bad ? ' bad' : ''}`;
  el.textContent = msg;
  $('toasts').append(el);
  setTimeout(() => el.remove(), 4500);
}
async function copy(text, hintEl) {
  try {
    await navigator.clipboard.writeText(text);
    if (hintEl) {
      const old = hintEl.textContent;
      hintEl.textContent = 'copied';
      setTimeout(() => (hintEl.textContent = old), 1200);
    } else toast('copied');
  } catch {
    toast('could not copy', true);
  }
}

// ---------- wallet ----------
async function loadState() {
  const s = await api('/api/state');
  state.symbol = s.symbol;
  $('network').textContent = s.network.toLowerCase();
  $('netShort').textContent = s.chainId === 97 ? 'BSC TESTNET' : 'BSC';
  $('address').textContent = s.address;
  $('symbol').textContent = $('symbol2').textContent = s.symbol;
  $('proxyUrl').textContent = s.rpcProxy;
  $('sponsorInfo').textContent = s.sponsorPolicy ? '· your policy' : '· when a policy covers it';
  state.tunnels = s.tunnels;
  renderTunnels();
  refreshBalance();
}

async function refreshBalance() {
  $('refresh').disabled = true;
  $('balance').textContent = '…';
  try {
    const b = await api('/api/balance', { privacy: state.privacy });
    if (b.balance == null) {
      $('balance').textContent = '–';
      toast(`balance: ${b.balanceError ?? 'unavailable'}`, true);
      return;
    }
    state.balance = Number(b.balance);
    $('balance').textContent = state.balance.toFixed(4);
    $('usd').textContent = b.usd ? `≈ $${(state.balance * b.usd).toFixed(2)} · bnb $${Number(b.usd).toFixed(2)}` : ' ';
    $('fund').hidden = state.balance > 0;
  } finally {
    $('refresh').disabled = false;
  }
}

$('copyAddr').onclick = () => copy($('address').textContent, $('copyHint'));
$('copyProxy').onclick = () => copy($('proxyUrl').textContent, $('copyProxy').querySelector('.copy-hint'));
$('refresh').onclick = refreshBalance;

$('privacy').onchange = (e) => {
  state.privacy = e.target.checked;
  document.body.classList.toggle('exposed', !state.privacy);
  $('privacyLabel').textContent = state.privacy ? 'privacy on' : 'privacy off';
  $('offBanner').hidden = state.privacy;
  $('sendBtn').textContent = state.privacy ? 'send privately' : 'send without privacy';
  renderIdentities();
};

// ---------- tunnels + identities ----------
function renderTunnels() {
  const ids = state.tunnels.filter((t) => t.role === 'identity');
  const up = ids.filter((t) => t.ready && !t.dead).length;
  const dot = $('tunnelChip').querySelector('.dot');
  dot.className = `dot ${ids.length && up === ids.length ? 'up' : ''}`;
  $('tunnelText').textContent = !ids.length ? 'starting tunnels' : up === ids.length ? `${up} tunnels live` : `connecting ${up}/${ids.length}`;
  $('tunnelChip').title = ids.map((t) => `${idKey(t.identity)}: ${t.ready ? 'ready' : 'connecting'}${t.exitIp ? ` · exit ${t.exitIp}` : ''}`).join('\n');
  renderIdentities();
  // Once every tunnel is up, find out which exit IP each one uses (one request each).
  if (!state.echoAsked && ids.length >= 4 && up === ids.length) {
    state.echoAsked = true;
    runEcho(true);
  }
}

function renderIdentities() {
  const byKey = new Map(state.tunnels.filter((t) => t.role === 'identity').map((t) => [idKey(t.identity), t]));
  const counts = {};
  for (const f of state.flows) if (f.route === 'mixnet' && f.identity) counts[idKey(f.identity)] = (counts[idKey(f.identity)] ?? 0) + 1;
  const echoIp = (k) => state.echo?.identities.find((i) => idKey(i.identity) === k)?.exitIp;
  const you = `<div class="glass tile you"><div class="tile-head"><span class="label">YOU</span><span class="dot dead"></span></div>
    <div class="ip">${esc(maskIp(state.echo?.clearnetIp) || 'hidden')}</div>
    <p>your real ip. with privacy on, no server below ever sees it.</p></div>`;
  $('identities').innerHTML = you + IDENTITIES.map(([k, label, what]) => {
    const t = byKey.get(k);
    const ip = t?.exitIp ?? echoIp(k);
    const status = !t ? 'idle' : t.dead ? 'dead' : t.ready ? 'up' : '';
    return `<div class="glass tile"><div class="tile-head"><span class="label">${label}</span><span class="dot ${status}"></span></div>
      <div class="ip ${ip ? '' : 'pending'}">${esc(ip ?? (t?.ready ? 'exit unknown' : 'connecting…'))}</div>
      <p>${what}</p><span class="count">${counts[k] ?? 0} requests through the mixnet${t ? ` · tunnel ${esc(t.id)}` : ''}</span></div>`;
  }).join('');
}

async function runEcho(quiet = false) {
  const btn = $('echoBtn');
  btn.disabled = true;
  btn.textContent = 'checking…';
  try {
    state.echo = await api('/api/echo', {});
    renderIdentities();
    if (!quiet) {
      const exits = state.echo.identities.map((i) => i.exitIp).filter(Boolean);
      toast(`${new Set(exits).size} different exit ips. none of them is yours.`);
    }
  } catch {
    if (!quiet) toast('ip check failed', true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'check what servers see';
  }
}
$('echoBtn').onclick = () => runEcho(false);

// ---------- journey ----------
function resetSteps() {
  $('steps').innerHTML = STEPS.map(([key, what, leaks], i) =>
    `<li class="hop" id="step-${key}"><span class="num">0${i + 1}</span><div class="ring"></div><div class="what">${what}</div>` +
    `<div class="line">${leaks}</div><div class="detail"></div></li>`).join('');
  $('journeyHint').textContent = 'seven hops. each one would leak something in the clear.';
}
function onStep(s) {
  const li = $(`step-${s.step}`);
  if (!li) return;
  li.className = `hop ${s.status}`;
  const exposed = s.privacy === false;
  const route = exposed ? 'direct · your real ip' : s.identity ? `via ${idKey(s.identity)} tunnel` : 'on this machine';
  li.querySelector('.detail').innerHTML = `${s.detail ? esc(s.detail) + '<br>' : ''}<span class="via ${exposed && s.identity ? 'exposed' : ''}">${esc(route)}${s.ms != null ? ' · ' + fmtMs(s.ms) : ''}</span>`;
  if (s.status === 'running') $('journeyHint').textContent = `now: ${s.step.replace('-', ' ')}…`;
}

// ---------- send ----------
let resolveTimer;
$('to').addEventListener('input', () => {
  clearTimeout(resolveTimer);
  const v = $('to').value.trim();
  const hint = $('toHint');
  hint.className = 'hint';
  if (!v) return (hint.textContent = 'an address or a .bnb name. names are looked up privately.');
  if (/^0x[0-9a-fA-F]{40}$/.test(v)) {
    hint.className = 'hint good';
    return (hint.textContent = 'valid address');
  }
  if (/^0x/.test(v)) {
    hint.className = 'hint bad';
    return (hint.textContent = 'addresses are 0x + 40 hex characters');
  }
  if (!/\.bnb$/i.test(v)) return (hint.textContent = 'names end in .bnb');
  hint.textContent = 'looking up privately through the mixnet…';
  resolveTimer = setTimeout(async () => {
    const r = await api('/api/resolve', { name: v, privacy: state.privacy }).catch(() => null);
    if ($('to').value.trim() !== v) return;
    if (r?.address) {
      hint.className = 'hint good';
      hint.textContent = `${v} → ${short(r.address, 6)}`;
    } else {
      hint.className = 'hint bad';
      hint.textContent = r?.error ? `lookup failed: ${r.error}` : `${v} is not registered`;
    }
  }, 700);
});

$('quick').onclick = (e) => {
  const v = e.target?.dataset?.v;
  if (v == null) return;
  $('amount').value = v === 'max' ? String(Math.max(0, (state.balance ?? 0) - 0.0002).toFixed(6)) : v;
};

$('sendForm').onsubmit = async (e) => {
  e.preventDefault();
  const btn = $('sendBtn');
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = state.privacy ? 'sending through the mixnet…' : 'sending…';
  $('result').hidden = true;
  resetSteps();
  $('steps').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  try {
    const r = await api('/api/send', { to: $('to').value.trim(), amount: $('amount').value.trim(), sponsored: $('sponsored').checked, privacy: state.privacy });
    const el = $('result');
    el.hidden = false;
    if (r.error) {
      el.className = 'result err';
      el.textContent = friendlyError(r.error);
      $('journeyHint').textContent = 'stopped. nothing was sent outside the mixnet.';
    } else {
      el.className = 'result ok';
      const status = r.status === 'success' ? 'confirmed' : r.status === 'pending' ? 'sent, still pending' : 'reverted';
      el.innerHTML = `<b>${status}</b>${r.sponsored ? ' · gas paid by megafuel' : ''}<br><a href="${esc(r.explorerUrl)}" target="_blank" rel="noopener noreferrer">view ${esc(short(r.hash, 8))} on bscscan ↗</a>`;
      $('journeyHint').textContent = state.privacy ? 'done. no server along the way saw your ip.' : 'done. every server along the way saw your real ip.';
      refreshBalance();
    }
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
};

function friendlyError(msg) {
  if (/insufficient funds/i.test(msg)) return `not enough ${state.symbol} for gas. fund the wallet from the faucet, or set up a megafuel policy for gas-free sends.`;
  if (/could not resolve/i.test(msg)) return `${$('to').value.trim()} is not a registered .bnb name.`;
  if (/gave up after/i.test(msg)) return `the mixnet could not reach the server after several fresh exits. nothing was sent in the clear. try again.`;
  return msg;
}

// ---------- flows ----------
function visible(f) {
  if (f.note === 'guard self-test') return false; // shown in the leak-guard tile instead
  if (f.kind === 'nym-bootstrap' && !state.showBoot) return false;
  if (state.filter === 'all') return true;
  if (state.filter === 'blocked') return f.route === 'blocked' || f.route === 'rotated';
  return f.route === state.filter;
}
function renderStats() {
  const app = state.flows.filter((f) => f.kind !== 'nym-bootstrap' && f.note !== 'guard self-test' && f.route !== 'rotated');
  const n = (r) => app.filter((f) => f.route === r).length;
  const kinds = new Set(app.filter((f) => f.route === 'mixnet' && f.kind !== 'ip-echo').map((f) => f.kind));
  const clear = n('clearnet');
  $('stats').innerHTML = [
    [n('mixnet'), 'requests through the mixnet', 'good'],
    [kinds.size, 'kinds of traffic covered', ''],
    [n('blocked'), 'leaks blocked', n('blocked') ? 'warn' : ''],
    [clear, 'sent in the clear (comparison)', clear ? 'bad' : ''],
  ].map(([v, l, c]) => `<div class="stat ${c}"><div class="v">${v}</div><div class="l">${l}</div></div>`).join('');
  $('bootCount').textContent = state.flows.filter((f) => f.kind === 'nym-bootstrap').length;
}
function addFlow(f, fresh = true) {
  state.flows.push(f);
  if (state.flows.length > 800) state.flows.shift();
  renderStats();
  if (f.identity) renderIdentitiesSoon();
  if (visible(f)) renderRow(f, fresh);
}
let idTimer;
function renderIdentitiesSoon() {
  clearTimeout(idTimer);
  idTimer = setTimeout(renderIdentities, 300);
}
function renderRow(f, fresh) {
  const tr = document.createElement('tr');
  if (fresh) tr.className = 'new';
  const sub = f.error ? esc(f.error.slice(0, 80)) : f.note ? esc(f.note) : '';
  tr.innerHTML =
    `<td>${time(f.ts)}</td>` +
    `<td>${esc(FLOW_LABEL[f.kind] ?? f.kind)}${f.method && f.kind !== 'nym-bootstrap' ? `<div class="sub">${esc(f.method)}</div>` : ''}</td>` +
    `<td class="host" title="${esc(f.host)}">${esc(f.host)}${sub ? `<div class="sub">${sub}</div>` : ''}</td>` +
    `<td><span class="badge ${f.route}">${f.route}</span>${f.attempt > 1 ? `<div class="sub">attempt ${f.attempt}</div>` : ''}</td>` +
    `<td>${esc(idKey(f.identity))}${f.tunnelId ? `<div class="sub">${esc(f.tunnelId)}</div>` : ''}</td>` +
    `<td class="num">${fmtMs(f.latencyMs)}${f.status ? `<div class="sub">http ${f.status}</div>` : ''}</td>`;
  $('flowRows').prepend(tr);
  while ($('flowRows').children.length > 300) $('flowRows').lastChild.remove();
  $('flowsEmpty').hidden = true;
}
function rerenderRows() {
  $('flowRows').innerHTML = '';
  const rows = state.flows.filter(visible);
  rows.slice(-300).forEach((f) => renderRow(f, false));
  $('flowsEmpty').hidden = rows.length > 0;
}
$('showBoot').onchange = (e) => {
  state.showBoot = e.target.checked;
  rerenderRows();
};
$('filters').onclick = (e) => {
  const f = e.target?.dataset?.f;
  if (!f) return;
  state.filter = f;
  for (const b of $('filters').children) b.classList.toggle('on', b.dataset.f === f);
  rerenderRows();
};

function connectEvents() {
  const es = new EventSource('/api/events');
  es.addEventListener('hello', (e) => {
    const d = JSON.parse(e.data);
    state.flows = d.flows;
    state.tunnels = d.tunnels;
    rerenderRows();
    renderStats();
    renderTunnels();
  });
  es.addEventListener('flow', (e) => addFlow(JSON.parse(e.data)));
  es.addEventListener('step', (e) => onStep(JSON.parse(e.data)));
  es.addEventListener('tunnels', (e) => {
    state.tunnels = JSON.parse(e.data);
    renderTunnels();
  });
  es.addEventListener('rotation', (e) => {
    const r = JSON.parse(e.data);
    addFlow({ ts: r.ts, kind: 'other', route: 'rotated', host: `${idKey(r.identity)}: ${r.fromTunnel} → ${r.toTunnel}`, note: `new exit: ${r.reason}` });
    toast(`${idKey(r.identity)} tunnel switched to a fresh exit (${r.reason.slice(0, 50)})`);
  });
  es.onerror = () => {
    $('tunnelText').textContent = 'daemon offline';
    $('tunnelChip').querySelector('.dot').className = 'dot dead';
  };
}

// ---------- prove it ----------
$('guardBtn').onclick = async () => {
  const btn = $('guardBtn');
  btn.disabled = true;
  try {
    const results = await api('/api/guard', {});
    const blocked = results.filter((r) => r.blocked).length;
    $('guardBig').textContent = `${blocked}/${results.length}`;
    $('guardList').hidden = false;
    $('guardList').innerHTML = results.map((r) => `<div class="guard-item"><code>${esc(r.vector)}</code><span class="badge ${r.blocked ? 'mixnet' : 'clearnet'}">${r.blocked ? 'blocked' : 'leaked'}</span></div>`).join('');
    toast(blocked === results.length ? `all ${blocked} ways out are blocked` : `${results.length - blocked} leak paths open`, blocked !== results.length);
  } finally {
    btn.disabled = false;
  }
};

let lastReport = '';
$('reportBtn').onclick = async () => {
  const btn = $('reportBtn');
  btn.disabled = true;
  btn.textContent = 'writing…';
  try {
    const r = await api('/api/report', {});
    lastReport = r.markdown;
    $('reportBody').innerHTML = renderMarkdown(r.markdown);
    $('reportPath').textContent = `saved to ${r.path}`;
    $('reportDialog').showModal();
  } finally {
    btn.disabled = false;
    btn.textContent = 'generate report';
  }
};
$('closeReport').onclick = () => $('reportDialog').close();
$('downloadReport').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([lastReport], { type: 'text/markdown' }));
  a.download = 'umbra-routing-report.md';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

/** Small markdown renderer for the report: headings, tables, lists, bold, code. */
function renderMarkdown(md) {
  const inline = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/_([^_]+)_/g, '<i>$1</i>');
  const out = [];
  const lines = md.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\|/.test(l)) {
      const rows = [];
      while (i < lines.length && /^\|/.test(lines[i])) rows.push(lines[i++]);
      i--;
      const cells = (r) => r.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const body = rows.filter((r, j) => j !== 1 || !/^\|[\s:|-]+\|$/.test(r));
      out.push('<table><thead><tr>' + cells(body[0]).map((c) => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>' +
        body.slice(1).map((r) => '<tr>' + cells(r).map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>').join('') + '</tbody></table>');
    } else if (/^### /.test(l)) out.push(`<h3>${inline(l.slice(4))}</h3>`);
    else if (/^## /.test(l)) out.push(`<h2>${inline(l.slice(3))}</h2>`);
    else if (/^# /.test(l)) out.push(`<h1>${inline(l.slice(2))}</h1>`);
    else if (/^- /.test(l)) {
      const items = [];
      while (i < lines.length && /^- /.test(lines[i])) items.push(lines[i++].slice(2));
      i--;
      out.push('<ul>' + items.map((t) => `<li>${inline(t)}</li>`).join('') + '</ul>');
    } else if (l.trim()) out.push(`<p>${inline(l)}</p>`);
  }
  return out.join('');
}

resetSteps();
renderStats();
renderIdentities();
loadState();
connectEvents();
