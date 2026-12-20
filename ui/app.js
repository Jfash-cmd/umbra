// Umbra Wallet UI. Talks only to the local Umbra daemon (same origin, enforced by CSP).
const $ = (id) => document.getElementById(id);
const state = { privacy: true, symbol: 'tBNB', flows: [], showBoot: false, filter: 'all', balance: null, tunnels: [], echo: null, echoAsked: false };

const FLOW_LABEL = {
  'rpc-read': 'check balance', nonce: 'prepare payment', 'gas-estimate': 'work out fee', 'sponsor-check': 'ask MegaFuel to pay',
  broadcast: 'send payment', 'receipt-poll': 'check it went through', 'name-lookup': 'look up .bnb name', price: 'get price',
  'ip-echo': 'ip check', 'rpc-proxy': 'your own wallet', 'nym-bootstrap': 'nym setup', 'route-switch': 'switch route', other: 'other',
};
const ID_LABEL = { wallet: 'wallet', broadcast: 'sending', observer: 'watching', public: 'public info', 'rpc-proxy': 'your own wallet' };
const ROUTE_LABEL = { mixnet: 'private', clearnet: 'direct', blocked: 'blocked', rotated: 'new route' };
const STEPS = [
  ['resolve-name', 'LOOK UP NAME', 'Would reveal who you are paying.'],
  ['gas-estimate', 'WORK OUT FEE', 'Would reveal what you are about to do.'],
  ['sponsor-check', 'ASK MEGAFUEL TO PAY', 'Would reveal who you are paying, before you send.'],
  ['nonce', 'PREPARE PAYMENT', 'Would reveal that your wallet is about to send.'],
  ['sign', 'SIGN', 'Happens on this computer. Nothing is sent anywhere.'],
  ['broadcast', 'SEND', 'Would reveal that the payment came from you.'],
  ['confirm', 'CHECK IT WENT THROUGH', 'Would reveal that you are waiting for it.'],
];
const IDENTITIES = [
  ['wallet', 'WALLET', 'Checks your balance and prepares payments.'],
  ['broadcast', 'SENDING', 'Only sends signed payments.'],
  ['observer', 'WATCHING', 'Only checks that payments went through, at random times.'],
  ['public', 'PUBLIC INFO', 'Gets prices and looks up .bnb names. Not linked to your wallet.'],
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
      hintEl.textContent = 'COPIED';
      setTimeout(() => (hintEl.textContent = old), 1200);
    } else toast('copied');
  } catch {
    toast('Could not copy. Please copy it by hand.', true);
  }
}

// ---------- wallet ----------
async function loadState() {
  const s = await api('/api/state');
  state.symbol = s.symbol;
  $('network').textContent = s.network.toUpperCase();
  $('netShort').textContent = s.chainId === 97 ? 'BSC TESTNET' : 'BSC';
  $('address').textContent = s.address;
  $('seeWalletA').textContent = $('seeWalletB').textContent = short(s.address, 4);
  $('symbol').textContent = $('symbol2').textContent = s.symbol;
  $('proxyUrl').textContent = s.rpcProxy;
  $('sponsorInfo').textContent = s.sponsorPolicy ? '· set up' : '· needs a MegaFuel account';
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
      toast(`Could not load your balance: ${b.balanceError ?? 'please try again'}`, true);
      return;
    }
    state.balance = Number(b.balance);
    $('balance').textContent = state.balance.toFixed(4);
    $('usd').textContent = b.usd ? `≈ $${(state.balance * b.usd).toFixed(2)} · 1 BNB = $${Number(b.usd).toFixed(2)}` : ' ';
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
  $('privacyLabel').textContent = state.privacy ? 'PRIVACY ON' : 'PRIVACY OFF';
  $('offBanner').hidden = state.privacy;
  $('sendBtn').textContent = state.privacy ? 'Send privately' : 'Send without privacy';
  renderIdentities();
};

// ---------- tunnels + identities ----------
function renderTunnels() {
  const ids = state.tunnels.filter((t) => t.role === 'identity');
  const up = ids.filter((t) => t.ready && !t.dead).length;
  const dot = $('tunnelChip').querySelector('.dot');
  dot.className = `dot ${ids.length && up === ids.length ? 'up' : ''}`;
  $('heroTunnels').textContent = ids.length ? `${up}/${ids.length}` : '–';
  $('tunnelText').textContent = !ids.length ? 'STARTING UP' : up === ids.length ? `${up} ROUTES READY` : `CONNECTING ${up}/${ids.length}`;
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
  const you = `<div class="panel tile you"><div class="tile-head"><span class="tag">YOU</span><span class="mono micro">KEPT HIDDEN</span></div>
    <div class="ip">${esc(maskIp(state.echo?.clearnetIp) || 'hidden')}</div>
    <p>Your real IP address. With privacy on, no company ever sees it.</p></div>`;
  const exits = new Set(IDENTITIES.map(([k]) => byKey.get(k)?.exitIp ?? echoIp(k)).filter(Boolean));
  $('heroExits').textContent = exits.size ? String(exits.size) : '–';
  const realIp = maskIp(state.echo?.clearnetIp);
  if (realIp) { $('seeReal').textContent = realIp; $('svgIp').textContent = `your IP ${realIp}`; }
  const anExit = byKey.get('wallet')?.exitIp ?? echoIp('wallet') ?? [...exits][0];
  if (anExit) $('seeExit').textContent = anExit;
  $('identities').innerHTML = you + IDENTITIES.map(([k, label, what]) => {
    const t = byKey.get(k);
    const ip = t?.exitIp ?? echoIp(k);
    const status = !t ? 'idle' : t.dead ? 'dead' : t.ready ? 'up' : '';
    return `<div class="panel tile"><div class="tile-head"><span class="tag">${label}</span><span class="dot ${status}"></span></div>
      <div class="ip ${ip ? '' : 'pending'}">${esc(ip ?? (t?.ready ? 'ready' : 'connecting…'))}</div>
      <p>${what}</p><span class="count">${counts[k] ?? 0} PRIVATE REQUESTS</span></div>`;
  }).join('');
}

async function runEcho(quiet = false) {
  const btn = $('echoBtn');
  btn.disabled = true;
  btn.textContent = 'Checking…';
  try {
    const echo = await api('/api/echo', {});
    if (!echo?.identities) throw new Error(echo?.error ?? 'IP check failed');
    state.echo = echo;
    renderIdentities();
    if (!quiet) {
      const exits = state.echo.identities.map((i) => i.exitIp).filter(Boolean);
      toast(`Companies see ${new Set(exits).size} different IP addresses. None of them is yours.`);
    }
  } catch {
    if (!quiet) toast('The check did not finish. Please try again in a moment.', true);
    else setTimeout(() => { state.echoAsked = false; renderTunnels(); }, 30000); // retry the automatic check
  } finally {
    btn.disabled = false;
    btn.textContent = 'Check what companies see';
  }
}
$('echoBtn').onclick = () => runEcho(false);

// ---------- journey ----------
function resetSteps() {
  $('steps').innerHTML = STEPS.map(([key, what, leaks], i) =>
    `<li class="hop" id="step-${key}"><span class="num">0${i + 1}</span><div class="ring"></div><div class="what">${what}</div>` +
    `<div class="line">${leaks}</div><div class="detail"></div></li>`).join('');
  $('journeyHint').textContent = 'Seven steps. Without Umbra, each one would reveal something about you.';
}
function onStep(s) {
  const li = $(`step-${s.step}`);
  if (!li) return;
  li.className = `hop ${s.status}`;
  const exposed = s.privacy === false;
  const route = exposed ? 'direct · your real IP was seen' : s.identity ? `private · ${idKey(s.identity)} route` : 'on this computer';
  li.querySelector('.detail').innerHTML = `${s.detail ? esc(s.detail) + '<br>' : ''}<span class="via ${exposed && s.identity ? 'exposed' : ''}">${esc(route)}${s.ms != null ? ' · ' + fmtMs(s.ms) : ''}</span>`;
  if (s.status === 'running') $('journeyHint').textContent = `Now: ${(STEPS.find(([k]) => k === s.step)?.[1] ?? s.step).toLowerCase()}…`;
}

// ---------- send ----------
let resolveTimer;
$('to').addEventListener('input', () => {
  clearTimeout(resolveTimer);
  const v = $('to').value.trim();
  const hint = $('toHint');
  hint.className = 'hint';
  if (!v) return (hint.textContent = 'A wallet address (0x…) or a name like alice.bnb.');
  if (/^0x[0-9a-fA-F]{40}$/.test(v)) {
    hint.className = 'hint good';
    return (hint.textContent = 'This address looks right.');
  }
  if (/^0x/.test(v)) {
    hint.className = 'hint bad';
    return (hint.textContent = 'This address looks wrong. It should start with 0x and be 42 characters long.');
  }
  if (!/\.bnb$/i.test(v)) return (hint.textContent = 'Names must end in .bnb');
  hint.textContent = 'Looking up this name privately…';
  resolveTimer = setTimeout(async () => {
    const r = await api('/api/resolve', { name: v, privacy: state.privacy }).catch(() => null);
    if ($('to').value.trim() !== v) return;
    if (r?.address) {
      hint.className = 'hint good';
      hint.textContent = `${v} → ${short(r.address, 6)}`;
    } else {
      hint.className = 'hint bad';
      hint.textContent = r?.error ? `Could not look up this name: ${r.error}` : `No one owns ${v} yet.`;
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
  btn.textContent = state.privacy ? 'Sending privately…' : 'Sending…';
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
      $('journeyHint').textContent = 'Stopped. Nothing was sent without privacy.';
    } else {
      el.className = 'result ok';
      const status = r.status === 'success' ? 'Payment complete' : r.status === 'pending' ? 'Sent, waiting to go through' : 'Payment failed';
      el.innerHTML = `<b>${status}</b>${r.sponsored ? ' · fee paid by MegaFuel' : ''}<br><a href="${esc(r.explorerUrl)}" target="_blank" rel="noopener noreferrer">See it on BscScan ↗</a>`;
      $('journeyHint').textContent = state.privacy ? 'Done. No company saw your IP address.' : 'Done. Every company saw your real IP address.';
      refreshBalance();
    }
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
};

function friendlyError(msg) {
  if (/insufficient funds/i.test(msg)) return `Not enough ${state.symbol} to pay the fee. Get free test coins from the faucet, or set up MegaFuel so the fee is paid for you.`;
  if (/could not resolve/i.test(msg)) return `No one owns the name ${$('to').value.trim()}.`;
  if (/gave up after/i.test(msg)) return `The privacy network could not get through, even after several tries. Nothing was sent without privacy. Please try again.`;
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
    [n('mixnet'), 'private requests', 'good'],
    [kinds.size, 'kinds of request protected', ''],
    [n('blocked'), 'leaks stopped', n('blocked') ? 'warn' : ''],
    [clear, 'sent directly (privacy off)', clear ? 'bad' : ''],
  ].map(([v, l, c]) => `<div class="stat ${c}"><div class="v">${v}</div><div class="l">${l}</div></div>`).join('');
  tween($('heroMix'), n('mixnet'));
  const routed = n('mixnet') + clear;
  const cov = routed ? n('mixnet') / routed : 0;
  if (routed) tween($('heroCoverage'), Math.round(cov * 100), '%'); else $('heroCoverage').textContent = '–';
  $('coverageCount').textContent = routed;
  const filled = Math.round(cov * 24);
  [...$('coverageBar').children].forEach((seg, i) => seg.classList.toggle('on', i < filled));
  tween($('heroBlocked'), state.guardBlocked ?? n('blocked'));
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
// Turn the daemon's technical notes into plain English.
function plainNote(t) {
  if (!t) return '';
  if (/^switched route/i.test(t)) {
    if (/timeout|not ready/i.test(t)) return 'The last route was too slow';
    if (/error|canceled|cancelled|dead|refused|reset|abort/i.test(t)) return 'The last route dropped';
    return 'Swapped for a fresh route';
  }
  if (/not ready after|is dead|closed: rotated/i.test(t)) return 'Route was slow, so Umbra switched to a new one';
  if (/timeout after/i.test(t)) return 'Took too long, so Umbra tried again';
  if (/error|canceled|cancelled|refused|reset|ECONN|socket|hang up|abort/i.test(t)) return 'Connection dropped, so Umbra tried again';
  return t.slice(0, 80);
}
function renderRow(f, fresh) {
  const tr = document.createElement('tr');
  if (fresh) tr.className = 'new';
  const sub = esc(plainNote(f.error ?? f.note ?? ''));
  tr.innerHTML =
    `<td>${time(f.ts)}</td>` +
    `<td>${esc(FLOW_LABEL[f.kind] ?? f.kind)}</td>` +
    `<td class="host" title="${esc(f.host)}">${esc(f.host)}${sub ? `<div class="sub">${sub}</div>` : ''}</td>` +
    `<td><span class="badge ${f.route}">${ROUTE_LABEL[f.route] ?? f.route}</span>${f.attempt > 1 ? `<div class="sub">attempt ${f.attempt}</div>` : ''}</td>` +
    `<td>${esc(ID_LABEL[idKey(f.identity)] ?? idKey(f.identity))}</td>` +
    `<td class="num">${fmtMs(f.latencyMs)}</td>`;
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

const rotationFlow = (r) => ({ ts: r.ts, kind: 'route-switch', route: 'rotated', identity: r.identity, host: 'Nym network', note: `switched route: ${r.reason}` });
function connectEvents() {
  const es = new EventSource('/api/events');
  es.addEventListener('hello', (e) => {
    const d = JSON.parse(e.data);
    state.flows = [...d.flows, ...(d.rotations ?? []).map(rotationFlow)].sort((a, b) => a.ts - b.ts);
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
    addFlow(rotationFlow(r));
    const key = idKey(r.identity), now = Date.now();
    state.lastRotationToast ??= {};
    if (now - (state.lastRotationToast[key] ?? 0) > 20000) {
      state.lastRotationToast[key] = now;
      toast(`The ${ID_LABEL[key] ?? key} route switched to a new IP address. Your privacy was kept the whole time.`);
    }
  });
  es.onerror = () => {
    $('tunnelText').textContent = 'UMBRA IS NOT RUNNING';
    $('tunnelChip').querySelector('.dot').className = 'dot dead';
  };
}

// ---------- prove it ----------
async function runGuard(quiet) {
  const btn = $('guardBtn');
  btn.disabled = true;
  $('guardBig').textContent = 'Testing…';
  try {
    const results = await api('/api/guard', {});
    const blocked = results.filter((r) => r.blocked).length;
    $('guardBig').textContent = `${blocked}/${results.length} blocked`;
    state.guardBlocked = blocked;
    renderStats();
    $('guardList').hidden = quiet;
    $('guardList').innerHTML = results.map((r) => `<div class="guard-item"><code>${esc(r.vector)}</code><span class="badge ${r.blocked ? 'mixnet' : 'clearnet'}">${r.blocked ? 'blocked' : 'leaked'}</span></div>`).join('');
    if (!quiet || blocked !== results.length) toast(blocked === results.length ? `All ${blocked} tests passed. Nothing can leak.` : `${results.length - blocked} tests failed. Something can leak.`, blocked !== results.length);
  } catch {
    $('guardBig').textContent = 'Not run yet';
  } finally {
    btn.disabled = false;
    btn.textContent = 'Run the test again';
  }
}
$('guardBtn').onclick = () => runGuard(false);

let lastReport = '';
$('reportBtn').onclick = async () => {
  const btn = $('reportBtn');
  btn.disabled = true;
  btn.textContent = 'Creating…';
  try {
    const r = await api('/api/report', {});
    lastReport = r.markdown;
    $('reportBody').innerHTML = renderMarkdown(r.markdown);
    $('reportPath').textContent = `Saved to ${r.path}`;
    $('reportDialog').showModal();
  } finally {
    btn.disabled = false;
    btn.textContent = 'Create report';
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

// ---------- motion ----------
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Animate a number in an element from its current value to `to`. */
function tween(el, to, suffix = '') {
  const from = Number.parseFloat(el.dataset.v ?? '0') || 0;
  el.dataset.v = String(to);
  if (reduceMotion || from === to || !el.closest('.in')) { el.textContent = `${to}${suffix}`; return; }
  const t0 = performance.now(), dur = 900;
  const step = (t) => {
    const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    el.textContent = `${Math.round(from + (to - from) * e)}${suffix}`;
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

for (const bar of document.querySelectorAll('.segbar')) {
  bar.innerHTML = '<i></i>'.repeat(24);
  [...bar.children].forEach((seg, i) => { seg.style.transitionDelay = `${i * 28}ms`; });
}

// Split the hero headline into words that rise in one after another.
for (const el of document.querySelectorAll('[data-split]')) {
  el.innerHTML = el.textContent.trim().split(/\s+/).map((w) => `<span class="w"><span>${esc(w)}</span></span>`).join(' ');
  [...el.querySelectorAll('.w > span')].forEach((s, i) => { s.style.transitionDelay = `${120 + i * 70}ms`; });
}

// Stagger children of [data-stagger] containers.
for (const group of document.querySelectorAll('[data-stagger]')) {
  [...group.querySelectorAll(':scope > [data-reveal], :scope > * > [data-reveal]')].forEach((el, i) => { el.style.transitionDelay = `${Math.min(i, 8) * 90}ms`; });
}

document.documentElement.classList.add('js');
const revealTargets = document.querySelectorAll('[data-reveal], [data-split], .segbar, .diagram');
if (reduceMotion || !('IntersectionObserver' in window)) {
  revealTargets.forEach((el) => el.classList.add('in'));
} else {
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
  }, { threshold: 0, rootMargin: '0px 0px -8% 0px' });
  revealTargets.forEach((el) => io.observe(el));
}

// Thin reading-progress line at the top of the window.
const bar = $('progress');
const onScroll = () => {
  const max = document.documentElement.scrollHeight - innerHeight;
  bar.style.transform = `scaleX(${max > 0 ? scrollY / max : 0})`;
};
addEventListener('scroll', onScroll, { passive: true });
onScroll();
resetSteps();
renderStats();
renderIdentities();
loadState();
connectEvents();
runGuard(true);
