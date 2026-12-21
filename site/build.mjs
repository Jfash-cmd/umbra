// Builds the public demo site from the real app: node site/build.mjs [site-url]
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
const here = new URL('.', import.meta.url), ui = new URL('../ui/', here), out = new URL('dist/', here);
const url = process.argv[2] ?? 'https://umbra-bnb.vercel.app';
const REPO = 'https://github.com/Jfash-cmd/umbra';

/** Replace text that must exist exactly once, so a change in the app can't break the demo quietly. */
function swap(text, pairs) {
  for (const [from, to] of pairs) {
    if (text.split(from).length !== 2) throw new Error(`Expected exactly one match for: ${from}`);
    text = text.replace(from, () => to);
  }
  return text;
}
const head = (n, label, title, lede) => `<div class="sec-head" data-reveal><div class="sec-label mono"><span>${n}</span>${label}</div><div><h2 class="h2">${title}</h2><p class="sec-lede">${lede}</p></div></div>`;
const corners = '<span class="cross tl"></span><span class="cross tr"></span><span class="cross bl"></span><span class="cross br"></span>';
const about = 'A wallet for BNB Chain that sends every request through the Nym privacy network, so no company can link your wallet to your internet address.';

let html = readFileSync(new URL('index.html', ui), 'utf8').replace(/\r\n/g, '\n');
html = swap(html, [
  ['<link rel="icon"', `<meta name="description" content="${about}" />
  <meta property="og:type" content="website" /><meta property="og:url" content="${url}" />
  <meta property="og:title" content="Umbra: pay without showing who you are" /><meta property="og:description" content="${about}" />
  <meta property="og:image" content="${url}/card.png" /><meta name="twitter:card" content="summary_large_image" />
  <link rel="icon"`],
  ['<link rel="stylesheet" href="style.css" />', '<link rel="stylesheet" href="style.css" />\n  <link rel="stylesheet" href="site.css" />'],
  ['<!-- ===================== HERO', `<div class="demo-strip mono">DEMO · THIS PAGE REPLAYS A REAL PAYMENT. NOTHING IS SENT FROM HERE. <a href="#run">RUN UMBRA YOURSELF</a></div>\n  <!-- ===================== HERO`],
  ['<a class="btn" href="#send">Send privately</a>', '<a class="btn" href="#watch">Watch the video</a>'],
  ['<a class="btn ghost" href="#what">What is Umbra?</a>', '<a class="btn ghost" href="#send">Try the demo</a>'],
  ['THESE ARE YOUR REAL, LIVE RESULTS', 'RECORDED FROM A REAL RUN'],
  ['<!-- ===================== 00 WHAT IS UMBRA', `<section class="sec" id="watch">
    ${head('▶', 'WATCH', 'Umbra in 78 seconds.', 'What companies learn when you pay, and how Umbra stops it.')}
    <div class="frame">${corners}<div class="panel film"><video controls playsinline preload="none" poster="poster.jpg" src="umbra-demo.mp4"></video></div></div>
  </section>

  <!-- ===================== 00 WHAT IS UMBRA`],
  ['Your wallet, right now.', 'The wallet from the recording.'],
  ['Your balance and how well your privacy is working. These numbers update as you use Umbra.', 'A real wallet on the BNB test network, as it was when the payment was recorded.'],
  ['Try it. Watch each step stay private.', 'Replay a real payment.'],
  ['Send a payment and watch each of its seven steps go through the privacy network.', 'Press the button and watch each step go through the privacy network. The answers and times are the real ones. The waits are shortened.'],
  ['<input class="input" id="to" required', `<input class="input" id="to" readonly value="0xfdc71aa97dA3778025358Ced8dd9BCCFD1b50cc4"`],
  ['A wallet address (0x…) or a name like alice.bnb.</span>', 'In this recording, the wallet paid itself.</span>'],
  ['id="amount" required inputmode="decimal" value="0"', 'id="amount" readonly value="0.001"'],
  ['id="sponsored" checked', 'id="sponsored" checked disabled'],
  ['<!-- ===================== 05 PROOF', `<!-- ===================== RUN IT ===================== -->
    <section class="sec" id="run">
      ${head('↓', 'RUN IT', 'Run Umbra on your own computer.', 'Your key has to stay with you, so Umbra is not a website you log in to. It runs on your computer, and you open it in your browser. It uses the BNB test network, so no real money is involved.')}
      <div class="frame">${corners}<div class="panel run">
        <p>You need <a href="https://nodejs.org" target="_blank" rel="noopener noreferrer">Node.js 23.6 or newer ↗</a> and Git.</p>
        <pre class="mono"><code>git clone ${REPO}.git
cd umbra
npm install
npm start</code></pre>
        <p>Then open <code>http://127.0.0.1:7077</code> in your browser.</p>
        <a class="btn" href="${REPO}" target="_blank" rel="noopener noreferrer">See the code on GitHub</a>
      </div></div>
    </section>

    <!-- ===================== 05 PROOF`],
  ['<script src="app.js"></script>', '<script src="demo.js"></script>\n  <script src="app.js"></script>'],
]);
const app = swap(readFileSync(new URL('app.js', ui), 'utf8').replace(/\r\n/g, '\n'), [
  ["$('sendBtn').textContent = state.privacy ? 'Send privately' : 'Send without privacy';", ''],
  ["btn.textContent = state.privacy ? 'Sending privately…' : 'Sending…';", "btn.textContent = 'Replaying…';"],
  ["? 'Payment complete' :", "? 'Replay complete' :"],
  ['>See it on BscScan ↗</a>', '>See the real payment on BscScan ↗</a>'],
  ["$('jMode').textContent = 'LIVE';", "$('jMode').textContent = 'RECORDED';"],
  ["$('jMode').textContent = 'YOUR PAYMENT';", "$('jMode').textContent = 'RECORDED';"],
  ["btn.textContent = 'Run the test again';", "btn.textContent = 'Show the results';"],
  ["btn.textContent = 'Create report';", "btn.textContent = 'Open the report';"],
  ['`Saved to ${r.path}`', "'From the recorded run'"],
  ['All ${blocked} tests passed. Nothing can leak.', 'All ${blocked} tests passed in the recorded run.'],
]);
html = html.replace(/(<button[^>]*id="sendBtn"[^>]*>)[^<]*/, '$1Replay the payment').replace(/(<button[^>]*id="reportBtn"[^>]*>)[^<]*/, '$1Open the report');

rmSync(out, { recursive: true, force: true });
mkdirSync(out);
cpSync(ui, out, { recursive: true });
for (const f of ['demo.js', 'site.css', 'recording.json', 'card.png', 'poster.jpg', 'vercel.json']) cpSync(new URL(f, here), new URL(f, out));
cpSync(new URL('../docs/umbra-demo.mp4', here), new URL('umbra-demo.mp4', out));
writeFileSync(new URL('index.html', out), html);
writeFileSync(new URL('app.js', out), app);
console.log('Built site/dist');
