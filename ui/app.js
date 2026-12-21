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
  { key: 'resolve-name', tab: 'NAME', title: 'Find the address', text: 'Umbra looks up the wallet behind a name like alice.bnb.', server: 'BNB CHAIN', ask: 'Who is alice.bnb?', reply: '0x7a3f…91c2', leaks: 'who you are paying' },
  { key: 'gas-estimate', tab: 'FEE', title: 'Work out the fee', text: 'Umbra asks how much it costs to send this payment.', server: 'BNB CHAIN', ask: 'What is the fee?', reply: 'Less than a cent.', leaks: 'what you are about to do' },
  { key: 'sponsor-check', tab: 'MEGAFUEL', title: 'Ask MegaFuel to pay', text: 'MegaFuel is a service that can pay the fee for you. Umbra asks if it will.', server: 'MEGAFUEL', ask: 'Will you pay the fee?', reply: 'Yes or no.', leaks: 'who you are paying, before you even send' },
  { key: 'nonce', tab: 'PREPARE', title: 'Prepare the payment', text: 'Every payment has a number. Umbra asks for the next one.', server: 'BNB CHAIN', ask: 'What is my next number?', reply: 'Number 1.', leaks: 'that your wallet is about to send' },
  { key: 'sign', tab: 'SIGN', title: 'Sign it', text: 'Your key signs the payment on this computer. Nothing is sent anywhere.', server: '', ask: 'Signed.', reply: '', leaks: '' },
  { key: 'broadcast', tab: 'SEND', title: 'Send it', text: 'The signed payment goes to the blockchain.', server: 'BNB CHAIN', ask: 'Here is a payment.', reply: 'Got it.', leaks: 'that the payment came from you' },
  { key: 'confirm', tab: 'CONFIRM', title: 'Check it went through', text: 'Umbra asks if the payment is done, at a random time.', server: 'BNB CHAIN', ask: 'Did it go through?', reply: 'Yes, it is done.', leaks: 'that you are waiting for this payment' },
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
  if (!scene.live) renderScene(scene.cur);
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
// One animated scene. It loops an example until the user sends, then follows the real payment.
const SVG_PATH = {
  private: 'M108,100 H176 C212,100 212,56 248,56 C284,56 284,144 320,144 C356,144 356,100 392,100 H464 H534',
  direct: 'M108,100 H534',
};
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const scene = { run: 0, live: false, ended: false, paused: calm, visible: false, cur: 0, data: {}, error: null };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const stepPrivate = (key) => scene.data[key]?.privacy ?? state.privacy;

function serverFor(step) {
  const paidByMegaFuel = /will pay/i.test(scene.data['sponsor-check']?.detail ?? '');
  return paidByMegaFuel && ['nonce', 'broadcast'].includes(step.key) ? 'MEGAFUEL' : step.server;
}
// The real answer when there is one, otherwise the example answer.
function replyFor(step) {
  const detail = scene.data[step.key]?.detail ?? '';
  if (scene.data[step.key]?.status !== 'done') return step.reply;
  if (step.key === 'resolve-name') return short(detail.split('-> ')[1] ?? '', 4) || step.reply;
  if (step.key === 'sponsor-check') return /will pay/i.test(detail) ? 'Yes, I will pay it.' : 'No, not this one.';
  if (step.key === 'nonce') return `Number ${Number(detail.replace(/\D/g, '')) + 1}.`;
  if (step.key === 'confirm') return /confirmed/.test(detail) ? 'Yes, it is done.' : /reverted/.test(detail) ? 'It failed.' : 'Not yet.';
  return step.reply;
}
function setBubble(id, text) {
  $(id).textContent = text || '';
  $(id).classList.toggle('show', !!text);
}
function lightNodes(n) { [...$('jNodes').children].forEach((el, i) => el.classList.toggle('on', i < n)); }

function renderScene(i) {
  const step = STEPS[i];
  const d = scene.data[step.key];
  const priv = stepPrivate(step.key);
  scene.cur = i;
  const stage = $('jStage');
  stage.classList.toggle('direct', !priv);
  stage.classList.toggle('local', step.key === 'sign');
  $('jPath').setAttribute('d', priv ? SVG_PATH.private : SVG_PATH.direct);
  $('jServer').textContent = step.key === 'sign' ? 'NOT CONTACTED' : serverFor(step);
  $('jPacket').style.opacity = 0;
  $('jServerArt').classList.remove('on');
  $('jYou').classList.remove('on');
  lightNodes(0);
  setBubble('jAsk', ''); setBubble('jReply', '');
  $('jNum').textContent = `STEP ${i + 1} OF ${STEPS.length}`;
  $('jTitle').textContent = step.title;
  $('jText').textContent = step.text;
  const local = step.key === 'sign';
  $('jSees').classList.toggle('one', local);
  $('jWithout').hidden = local || (scene.live && priv);
  $('jWith').hidden = !local && !priv;
  $('jSees').classList.toggle('one', local || $('jWithout').hidden || $('jWith').hidden);
  $('jWithoutL').textContent = priv ? 'WITHOUT UMBRA' : 'PRIVACY IS OFF';
  $('jWithoutT').textContent = `They see your real IP address, and learn ${step.leaks}.`;
  $('jWithL').textContent = local ? 'STAYS WITH YOU' : 'WITH UMBRA';
  $('jWithT').textContent = local ? 'Your private key never leaves this computer.' : "They see a shared Nym computer's IP address, not yours.";
  $('jDetail').textContent = '';
  if (d?.status === 'skipped') $('jText').textContent = step.key === 'resolve-name' ? 'Not needed. You entered a full address.' : 'Not needed. You are paying the fee yourself.';
  paintTrack();
}
function paintTrack() {
  [...$('jTrack').children].forEach((b, i) => {
    const st = scene.data[STEPS[i].key]?.status;
    const reached = !scene.live || scene.ended || i <= scene.cur;
    b.className = `${i === scene.cur ? 'cur ' : ''}${reached && scene.live && st ? st : ''}`;
    if (i === scene.cur) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
  });
}
function renderTiming(step) {
  const d = scene.data[step.key];
  if (!d || d.status === 'skipped') return;
  const where = !d.identity ? 'on this computer' : d.privacy === false ? 'sent directly' : `sent through the ${ID_LABEL[idKey(d.identity)] ?? idKey(d.identity)} route`;
  $('jDetail').textContent = `${where}${d.ms != null ? ' · ' + fmtMs(d.ms) : ''}`;
}

/** Move the packet along the line. Always finishes, even when the page is in the background. */
function travel(ms, back, alive) {
  if (calm) { if (!back) lightNodes(5); return pause(300); }
  const path = $('jPath'), dot = $('jPacket'), len = path.getTotalLength();
  const nodes = [...$('jNodes').children].map((n) => Number(n.dataset.x));
  return new Promise((resolve) => {
    let over = false;
    const finish = () => { if (!over) { over = true; if (alive()) dot.style.opacity = 0; resolve(); } };
    setTimeout(finish, ms + 500);
    const t0 = performance.now();
    const frame = (now) => {
      if (over) return;
      if (!alive()) return finish();
      const p = Math.min(1, Math.max(0, (now - t0) / ms));
      const e = p < .5 ? 2 * p * p : 1 - (2 - 2 * p) ** 2 / 2;
      const at = path.getPointAtLength(len * (back ? 1 - e : e));
      dot.setAttribute('transform', `translate(${at.x},${at.y})`);
      dot.style.opacity = 1;
      if (!back) lightNodes(nodes.filter((x) => x <= at.x).length);
      if (p < 1) requestAnimationFrame(frame); else finish();
    };
    requestAnimationFrame(frame);
  });
}

/** Play one step. In a live send it waits at the server until the real answer is in. */
async function playStep(i, alive, follow) {
  const step = STEPS[i];
  const settled = () => scene.ended || ['done', 'error', 'skipped'].includes(scene.data[step.key]?.status);
  const speed = follow && settled() ? .65 : 1; // catch up when the real payment is ahead
  renderScene(i);
  if (scene.data[step.key]?.status === 'skipped') return pause(1100);
  if (step.key === 'sign') {
    $('jYou').classList.add('on');
    setBubble('jAsk', step.ask);
    await pause(1400 * speed);
  } else {
    setBubble('jAsk', step.ask);
    await pause(500 * speed);
    if (!alive()) return;
    await travel(1700 * speed, false, alive);
    if (!alive()) return;
    $('jServerArt').classList.add('on');
  }
  while (follow && alive() && !settled()) await pause(120);
  if (!alive()) return;
  const st = scene.data[step.key]?.status;
  paintTrack();
  if (st === 'error' || (follow && st !== 'done')) return;
  renderTiming(step);
  if (step.key === 'sign') return pause(300);
  setBubble('jReply', replyFor(step));
  await pause(350 * speed);
  if (alive()) await travel(1100 * speed, true, alive);
}

async function playExample(from = 0) {
  const run = ++scene.run;
  const alive = () => run === scene.run;
  for (let i = from; alive(); i = (i + 1) % STEPS.length) {
    while (alive() && (scene.paused || !scene.visible)) await pause(250);
    if (!alive()) return;
    await playStep(i, alive, false);
    for (let t = 0; t < 1800 && alive(); t += 200) await pause(200);
  }
}
async function playLive() {
  const run = ++scene.run;
  const alive = () => run === scene.run;
  for (let i = 0; i < STEPS.length && alive(); i++) {
    const key = STEPS[i].key;
    while (alive() && !scene.ended && !scene.data[key]) await pause(80);
    if (!alive() || !scene.data[key]) break;
    await playStep(i, alive, true);
    if (scene.data[key].status === 'error') break;
  }
  while (alive() && !scene.ended) await pause(120);
  if (alive()) showOutcome();
}
function showOutcome() {
  const o = scene.outcome;
  if (!o) return;
  paintTrack();
  $('jMode').textContent = 'YOUR PAYMENT';
  $('jTitle').textContent = o.title;
  $('jText').textContent = o.text;
}

function startLive() {
  Object.assign(scene, { live: true, ended: false, data: {}, outcome: null, cur: 0 });
  $('jMode').textContent = 'LIVE';
  $('jPlay').hidden = true;
  renderScene(0);
  playLive();
}
function endLive(title, text) {
  Object.assign(scene, { ended: true, outcome: { title, text } });
  $('jPlay').hidden = false;
  setPaused(true);
}
function setPaused(p) {
  scene.paused = p;
  $('jPlay').textContent = p ? 'Play example' : 'Pause';
}
function onStep(s) {
  const old = scene.data[s.step];
  // The gas price is asked for later on, as part of the same "fee" step: keep that step finished.
  if (old?.status === 'done' && s.status === 'running') return;
  scene.data[s.step] = old?.status === 'done' && s.status === 'done' ? { ...old, ms: (old.ms ?? 0) + (s.ms ?? 0) } : s;
}

function initScene() {
  $('jTrack').innerHTML = STEPS.map((s, i) => `<button type="button" data-i="${i}" aria-label="Step ${i + 1}: ${s.title}"><i></i><span>${s.tab}</span></button>`).join('');
  $('jTrack').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b || (scene.live && !scene.ended)) return;
    setPaused(true);
    const run = ++scene.run;
    playStep(Number(b.dataset.i), () => run === scene.run, false);
  };
  $('jPlay').onclick = () => {
    if (!scene.paused) return setPaused(true);
    Object.assign(scene, { live: false, ended: false, data: {}, outcome: null });
    $('jMode').textContent = 'EXAMPLE';
    setPaused(false);
    playExample(scene.cur);
  };
  new IntersectionObserver(([e]) => { scene.visible = e.isIntersecting; }, { threshold: .25 }).observe($('jStage'));
  setPaused(calm);
  renderScene(0);
  playExample();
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
  startLive();
  $('jStage').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  try {
    const r = await api('/api/send', { to: $('to').value.trim(), amount: $('amount').value.trim(), sponsored: $('sponsored').checked, privacy: state.privacy });
    const el = $('result');
    el.hidden = false;
    if (r.error) {
      el.className = 'result err';
      el.textContent = friendlyError(r.error);
      endLive('Stopped', state.privacy ? 'Nothing was sent without privacy.' : 'The payment did not finish.');
    } else {
      el.className = 'result ok';
      const status = r.status === 'success' ? 'Payment complete' : r.status === 'pending' ? 'Sent, waiting to go through' : 'Payment failed';
      el.innerHTML = `<b>${status}</b>${r.sponsored ? ' · fee paid by MegaFuel' : ''}<br><a href="${esc(r.explorerUrl)}" target="_blank" rel="noopener noreferrer">See it on BscScan ↗</a>`;
      endLive(status, state.privacy ? 'No company saw your IP address.' : 'Every company saw your real IP address.');
      refreshBalance();
    }
  } finally {
    if (!scene.ended) endLive('Stopped', 'Umbra did not answer. Check that it is still running.');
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
initScene();
renderStats();
renderIdentities();
loadState();
connectEvents();
runGuard(true);
