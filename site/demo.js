// Public demo. Umbra itself runs on your own computer, so this page answers the app's
// questions from a recording of one real payment. Nothing is sent, and there is no key here.
(() => {
  const TX = '0x33a7c2fd1e9f26fbc1ffe88557f4c80f35b4cf30b52e318bb9df3d22664e0037';
  const ADDRESS = '0xfdc71aa97dA3778025358Ced8dd9BCCFD1b50cc4';
  const wallet = `wallet:${ADDRESS.toLowerCase()}`;
  const EXITS = [[wallet, '89.58.14.29'], ['broadcast', '159.195.150.134'], ['observer', '85.17.180.121'], ['public', '152.53.105.109']];
  const tunnels = EXITS.map(([identity, exitIp]) => ({ role: 'identity', identity, exitIp, ready: true, dead: false }));
  // The recorded steps: real answers and real times (ms). `wait` is how long the replay takes.
  const STEPS = [
    { step: 'resolve-name', status: 'skipped', wait: 0 },
    { step: 'gas-estimate', identity: wallet, ms: 3238, wait: 1900 },
    { step: 'sponsor-check', identity: wallet, ms: 19045, detail: 'not covered', wait: 2600 },
    { step: 'nonce', identity: wallet, ms: 2027, detail: 'nonce 1', wait: 2000 },
    { step: 'sign', wait: 400 },
    { step: 'broadcast', identity: 'broadcast', ms: 86020, wait: 3000 },
    { step: 'confirm', identity: 'observer', ms: 42000, detail: 'confirmed', wait: 3000 },
  ];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const realFetch = window.fetch.bind(window);
  const recording = realFetch('recording.json').then((r) => r.json());
  let stream;
  const emit = (type, data) => stream?.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }));

  const answers = {
    '/api/state': () => ({ address: ADDRESS, network: 'BNB Smart Chain Testnet', chainId: 97, symbol: 'tBNB', rpcProxy: 'http://127.0.0.1:7077/rpc/97', sponsorPolicy: false, tunnels }),
    '/api/balance': () => ({ balance: '0.0499958', usd: null }),
    '/api/echo': async () => { await sleep(700); return { identities: EXITS.map(([identity, exitIp]) => ({ identity, exitIp })), clearnetIp: null }; },
    '/api/guard': async () => (await recording).guard.map((vector) => ({ vector, blocked: true })),
    '/api/report': async () => ({ markdown: (await recording).report, path: '' }),
    '/api/send': async () => {
      for (const { wait, ...s } of STEPS) {
        if (s.status !== 'skipped') { emit('step', { ...s, status: 'running', privacy: true }); await sleep(wait); }
        emit('step', { status: 'done', ...s, privacy: true });
      }
      await sleep(4500); // let the animation reach the last answer
      return { status: 'success', hash: TX, explorerUrl: `https://testnet.bscscan.com/tx/${TX}` };
    },
  };
  window.fetch = async (path, init) => {
    const answer = answers[path];
    return answer ? new Response(JSON.stringify(await answer())) : realFetch(path, init);
  };
  window.EventSource = class extends EventTarget {
    constructor() { super(); stream = this; recording.then((r) => emit('hello', { flows: r.flows, rotations: r.rotations, tunnels })); }
  };
})();
