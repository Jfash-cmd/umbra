import { EventEmitter } from 'node:events';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Every outbound network flow Umbra knows about, labelled by what it is for.
 * The routing report is built from these records, so the categories double as
 * the rows of the "network-flow coverage" table.
 */
export type FlowKind =
  | 'rpc-read'        // balances, chain id, block number, generic eth_call
  | 'nonce'           // eth_getTransactionCount
  | 'gas-estimate'    // eth_estimateGas / eth_gasPrice
  | 'sponsor-check'   // MegaFuel pm_isSponsorable
  | 'broadcast'       // eth_sendRawTransaction (RPC or paymaster)
  | 'receipt-poll'    // eth_getTransactionReceipt / pm_getSponsorTxByTxHash
  | 'name-lookup'     // .bnb name resolution
  | 'price'           // fiat price feed
  | 'ip-echo'         // exit-IP check for the routing report
  | 'rpc-proxy'       // traffic from an external wallet/agent via the local RPC proxy
  | 'nym-bootstrap'   // the tunnel's own setup traffic (Nym API + entry gateway)
  | 'other';

/**
 * mixnet   - left the machine inside a Nym tunnel
 * clearnet - left the machine directly (only in "naked" comparison mode or Nym bootstrap)
 * blocked  - an attempt to leave the machine outside the mixnet, stopped by the guard
 * loopback - stayed on this machine (UI <-> daemon)
 */
export type Route = 'mixnet' | 'clearnet' | 'blocked' | 'loopback';

export interface FlowRecord {
  id: number;
  ts: number;
  kind: FlowKind;
  route: Route;
  host: string;
  method?: string;       // HTTP method, or JSON-RPC method when known
  identity?: string;     // which tunnel identity carried it
  tunnelId?: string;
  exitIp?: string;
  status?: number;
  latencyMs?: number;
  attempt?: number;
  error?: string;
  note?: string;
}

export interface RotationRecord {
  ts: number;
  identity: string;
  fromTunnel?: string;
  toTunnel?: string;
  reason: string;
}

class Ledger extends EventEmitter {
  flows: FlowRecord[] = [];
  rotations: RotationRecord[] = [];
  private nextId = 1;
  private file?: string;

  /** Persist every record as JSON lines (used by the report command). */
  persistTo(file: string) {
    mkdirSync(dirname(file), { recursive: true });
    this.file = file;
  }

  record(r: Omit<FlowRecord, 'id' | 'ts'> & { ts?: number }): FlowRecord {
    const rec: FlowRecord = { id: this.nextId++, ts: r.ts ?? Date.now(), ...r };
    this.flows.push(rec);
    if (this.flows.length > 5000) this.flows.shift();
    if (this.file) appendFileSync(this.file, JSON.stringify({ type: 'flow', ...rec }) + '\n');
    this.emit('flow', rec);
    return rec;
  }

  rotation(r: Omit<RotationRecord, 'ts'>) {
    const rec: RotationRecord = { ts: Date.now(), ...r };
    this.rotations.push(rec);
    if (this.file) appendFileSync(this.file, JSON.stringify({ type: 'rotation', ...rec }) + '\n');
    this.emit('rotation', rec);
    return rec;
  }

  clear() {
    this.flows = [];
    this.rotations = [];
  }
}

export const ledger = new Ledger();
