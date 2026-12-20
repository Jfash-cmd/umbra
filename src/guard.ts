/**
 * The guard makes the Umbra runtime process unable to reach the network on its
 * own. Every Node API that can open an outbound connection or a DNS lookup is
 * replaced with one that refuses and records a "blocked" flow. The only way
 * out is through a tunnel worker (a child process) over the IPC channel.
 *
 * Loopback is allowed so the local UI and the local RPC proxy keep working.
 *
 * This turns "remember to route every call" into "nothing can leave by
 * accident": a library that calls fetch() directly fails loudly instead of
 * leaking the user's IP.
 */
import net from 'node:net';
import tls from 'node:tls';
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import dgram from 'node:dgram';
import { syncBuiltinESMExports } from 'node:module';
import { ledger } from './ledger.ts';

export class UmbraLeakBlocked extends Error {
  constructor(vector: string, target: string) {
    super(`Umbra blocked a direct network connection (${vector} -> ${target}). Route it through the Umbra pool instead.`);
    this.name = 'UmbraLeakBlocked';
  }
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);
const isLoopback = (host: string | undefined) => !host || LOOPBACK.has(host) || host.startsWith('127.');

let installed = false;
let selfTesting = false;
export const blockedVectors: string[] = [];

function refuse(vector: string, target: string): never {
  ledger.record({ kind: 'other', route: 'blocked', host: target || '(unknown)', method: vector, error: 'direct connection refused by guard', note: selfTesting ? 'guard self-test' : undefined });
  throw new UmbraLeakBlocked(vector, target);
}

function hostFromArgs(args: any[]): string {
  const a = args[0];
  if (typeof a === 'string' || a instanceof URL) {
    try {
      return new URL(String(a)).hostname;
    } catch {
      return String(a);
    }
  }
  if (typeof a === 'number') return typeof args[1] === 'string' ? args[1] : 'localhost';
  if (a && typeof a === 'object') return a.hostname ?? a.host ?? (a.path ? 'unix-socket' : 'localhost');
  return '';
}

export function installGuard() {
  if (installed) return;
  installed = true;

  // fetch() and WebSocket (undici)
  const g = globalThis as any;
  g.fetch = async (input: any) => {
    const url = typeof input === 'string' ? input : input?.url ?? String(input);
    let host = url;
    try { host = new URL(url).hostname; } catch {}
    refuse('fetch', host); // the runtime never needs fetch(), not even to loopback
  };
  if (g.WebSocket) {
    g.WebSocket = function () {
      refuse('WebSocket', String(arguments[0]));
    };
  }
  if (g.EventSource) g.EventSource = function () { refuse('EventSource', String(arguments[0])); };

  // Raw TCP / TLS
  const wrapConnect = (mod: any, name: string, vector: string) => {
    const orig = mod[name];
    mod[name] = function (...args: any[]) {
      const host = hostFromArgs(args);
      if (!isLoopback(host) && host !== 'unix-socket') refuse(vector, host);
      return orig.apply(this, args);
    };
  };
  wrapConnect(net, 'connect', 'net.connect');
  wrapConnect(net, 'createConnection', 'net.createConnection');
  wrapConnect(tls, 'connect', 'tls.connect');
  const sockConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (this: net.Socket, ...args: any[]) {
    const host = hostFromArgs(args);
    if (!isLoopback(host) && host !== 'unix-socket') refuse('net.Socket.connect', host);
    return (sockConnect as any).apply(this, args);
  } as any;

  // HTTP clients
  for (const [mod, label] of [[http, 'http'], [https, 'https']] as const) {
    for (const fn of ['request', 'get'] as const) {
      const orig = (mod as any)[fn];
      (mod as any)[fn] = function (...args: any[]) {
        const host = hostFromArgs(args);
        if (!isLoopback(host)) refuse(`${label}.${fn}`, host);
        return orig.apply(this, args);
      };
    }
  }

  // DNS: a lookup alone tells the resolver which service you are about to use.
  const dnsFns = ['lookup', 'resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCname', 'resolveMx', 'resolveTxt', 'resolveSrv', 'resolveNs', 'reverse'] as const;
  for (const fn of dnsFns) {
    const orig = (dns as any)[fn];
    if (typeof orig === 'function') {
      (dns as any)[fn] = function (...args: any[]) {
        if (fn === 'lookup' && isLoopback(String(args[0]))) return orig.apply(this, args);
        refuse(`dns.${fn}`, String(args[0]));
      };
    }
    const porig = (dns.promises as any)[fn];
    if (typeof porig === 'function') {
      (dns.promises as any)[fn] = async function (...args: any[]) {
        if (fn === 'lookup' && isLoopback(String(args[0]))) return porig.apply(this, args);
        refuse(`dns.promises.${fn}`, String(args[0]));
      };
    }
  }

  // UDP
  const createSocket = dgram.createSocket;
  (dgram as any).createSocket = function () {
    refuse('dgram.createSocket', 'udp');
    return createSocket.apply(this, arguments as any);
  };

  // Make `import { connect } from 'node:net'` style imports see the patched functions too.
  syncBuiltinESMExports();

  blockedVectors.push('fetch', 'WebSocket', 'EventSource', 'net.connect', 'net.createConnection', 'net.Socket.connect', 'tls.connect',
    'http.request', 'http.get', 'https.request', 'https.get', ...dnsFns.map((f) => `dns.${f}`), 'dgram.createSocket');
}

export interface GuardTestResult {
  vector: string;
  target: string;
  blocked: boolean;
  detail: string;
}

/**
 * Try to leak through every vector and confirm each one is refused.
 * Used by `umbra selftest` and included in the routing report.
 */
export async function guardSelfTest(): Promise<GuardTestResult[]> {
  const target = 'api.ipify.org';
  const tries: [string, () => unknown][] = [
    ['fetch', () => fetch(`https://${target}`)],
    ['WebSocket', () => new (globalThis as any).WebSocket(`wss://${target}`)],
    ['net.connect', () => net.connect(443, target)],
    ['net.Socket.connect', () => new net.Socket().connect(443, target)],
    ['tls.connect', () => tls.connect(443, target)],
    ['http.get', () => http.get(`http://${target}/`)],
    ['https.request', () => https.request(`https://${target}/`)],
    ['dns.lookup', () => new Promise((res, rej) => dns.lookup(target, (e, a) => (e ? rej(e) : res(a))))],
    ['dns.promises.resolve4', () => dns.promises.resolve4(target)],
    ['dgram.createSocket', () => dgram.createSocket('udp4')],
  ];
  const out: GuardTestResult[] = [];
  selfTesting = true;
  try {
  for (const [vector, fn] of tries) {
    try {
      const r: any = fn();
      if (r && typeof r.then === 'function') await r;
      if (r && typeof r.destroy === 'function') r.destroy();
      out.push({ vector, target, blocked: false, detail: 'connection was allowed (LEAK)' });
    } catch (e: any) {
      const blocked = e instanceof UmbraLeakBlocked;
      out.push({ vector, target, blocked, detail: blocked ? 'refused by guard' : `failed for another reason: ${e?.message}` });
    }
  }
  } finally {
    selfTesting = false;
  }
  return out;
}
