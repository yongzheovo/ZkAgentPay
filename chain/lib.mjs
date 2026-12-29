// Shared Stellar / Soroban helpers: BN254 serialization, signature_payload, RPC.
import dotenv from 'dotenv';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as SDK from '@stellar/stellar-sdk';

const require = createRequire(import.meta.url);
export const snarkjs = require('snarkjs');
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(ROOT, '.env') });

export const NETWORK = process.env.STELLAR_NETWORK || 'testnet';
export const RPC_URL = process.env.STELLAR_RPC_URL || 'https://soroban-testnet.stellar.org';
export const NETWORK_PASS = NETWORK === 'mainnet' ? SDK.Networks.PUBLIC : SDK.Networks.TESTNET;
export const EXPLORER = NETWORK === 'mainnet' ? 'https://stellar.expert/explorer/public' : 'https://stellar.expert/explorer/testnet';
export const rpc = new SDK.rpc.Server(RPC_URL, { allowHttp: RPC_URL.startsWith('http://') });
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const addr = (a) => SDK.Address.fromString(a).toScVal();
export const i128 = (v) => SDK.nativeToScVal(BigInt(v), { type: 'i128' });

const be32 = (dec) => {
  let v = BigInt(dec);
  const out = Buffer.alloc(32);
  for (let i = 31; i >= 0; i--) { out[i] = Number(v & 0xffn); v >>= 8n; }
  if (v !== 0n) throw new Error('field element does not fit 32 bytes');
  return out;
};
// snarkjs -> Soroban: G1 = x||y (64B); G2 = x.c1||x.c0||y.c1||y.c0 (128B, EIP-197).
export const g1Bytes = (p) => Buffer.concat([be32(p[0]), be32(p[1])]);
export const g2Bytes = (p) => Buffer.concat([be32(p[0][1]), be32(p[0][0]), be32(p[1][1]), be32(p[1][0])]);

export const scValU256 = (dec) => {
  let v = BigInt(dec);
  const q = [];
  for (let i = 0; i < 4; i++) { q.push(v & ((1n << 64n) - 1n)); v >>= 64n; }
  if (v !== 0n) throw new Error('value does not fit U256');
  return SDK.xdr.ScVal.scvU256(new SDK.xdr.UInt256Parts({
    hiHi: new SDK.xdr.Uint64(q[3]), hiLo: new SDK.xdr.Uint64(q[2]),
    loHi: new SDK.xdr.Uint64(q[1]), loLo: new SDK.xdr.Uint64(q[0]),
  }));
};

const entry = (k, v) => new SDK.xdr.ScMapEntry({ key: SDK.xdr.ScVal.scvSymbol(k), val: v });
const bytesVal = (b) => SDK.xdr.ScVal.scvBytes(b);
// ScMap keys must be sorted: alpha, beta, delta, gamma, ic.
export const vkToScVal = (vk) => SDK.xdr.ScVal.scvMap([
  entry('alpha', bytesVal(g1Bytes(vk.vk_alpha_1))),
  entry('beta', bytesVal(g2Bytes(vk.vk_beta_2))),
  entry('delta', bytesVal(g2Bytes(vk.vk_delta_2))),
  entry('gamma', bytesVal(g2Bytes(vk.vk_gamma_2))),
  entry('ic', SDK.xdr.ScVal.scvVec(vk.IC.map((p) => bytesVal(g1Bytes(p))))),
]);
// ProofSig { a, b, c, pub_signals }; keep proof.a raw, contract negates it.
export const proofSigScVal = (proof, publicSignals) => SDK.xdr.ScVal.scvMap([
  entry('a', bytesVal(g1Bytes(proof.pi_a))),
  entry('b', bytesVal(g2Bytes(proof.pi_b))),
  entry('c', bytesVal(g1Bytes(proof.pi_c))),
  entry('pub_signals', SDK.xdr.ScVal.scvVec(publicSignals.map((s) => scValU256(s)))),
]);

export const payloadHalves = (buf) => ({
  hi: BigInt('0x' + buf.subarray(0, 16).toString('hex')).toString(),
  lo: BigInt('0x' + buf.subarray(16, 32).toString('hex')).toString(),
});

// Exact signature_payload the Soroban host passes to __check_auth.
export const sorobanAuthPayload = (authEntry, networkPassphrase) => {
  const c = authEntry.credentials().address();
  const preimage = SDK.xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new SDK.xdr.HashIdPreimageSorobanAuthorization({
      networkId: SDK.hash(Buffer.from(networkPassphrase)),
      nonce: c.nonce(),
      signatureExpirationLedger: c.signatureExpirationLedger(),
      invocation: authEntry.rootInvocation(),
    }),
  );
  return SDK.hash(preimage.toXDR());
};

export const errorNames = {
  1: 'NotInit', 2: 'BadProof', 3: 'BadPolicyBinding', 4: 'BadAmountBinding', 5: 'BadDestBinding',
  6: 'BadContext', 7: 'BadSignalCount', 8: 'BadTokenBinding', 9: 'BadFromBinding', 10: 'AmountTooLarge',
  11: 'BadSigPayload', 12: 'MalformedVk', 13: 'NoContext', 14: 'TooManyContexts', 15: 'AccountFrozen',
  16: 'ZeroAmount', 17: 'NegativeAmount', 18: 'EpochCommitMismatch',
};
// __check_auth errors surface as Error(Auth, InvalidAction); the exact AccError code is in diagnostics.
export function diagnosticContractCode(sim) {
  for (const e of (sim?.events || []).slice().reverse()) {
    try {
      const topics = e?._attributes?.event?._attributes?.body?._value?._attributes?.topics || [];
      for (const t of topics) {
        const n = SDK.scValToNative(t);
        if (n && typeof n === 'object' && n.type === 'contract' && Number.isInteger(Number(n.code))) return Number(n.code);
      }
    } catch { /* ignore undecodable diagnostic events */ }
  }
  return null;
}
export function parseContractError(err, hintCode = null) {
  const text = String(err?.message || err || '');
  const m = text.match(/Error\(Contract, #(\d+)\)/);
  const code = m ? Number(m[1]) : hintCode;
  return code != null ? { code, name: errorNames[code] || `ContractError${code}`, text } : { code: null, name: null, text };
}

export const policyPath = () => process.env.POLICY_FILE || path.join(ROOT, 'build', 'policy.private.json');
export function loadPolicy(file = policyPath()) {
  if (!fs.existsSync(file)) throw new Error(`Policy file not found: ${file}. Run npm run policy:build first.`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
export function savePolicy(policy, file = policyPath()) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(policy, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}
export function signerFromEnv() {
  if (!process.env.STELLAR_SECRET) throw new Error('STELLAR_SECRET is not set (funded testnet keypair).');
  return SDK.Keypair.fromSecret(process.env.STELLAR_SECRET);
}

export async function waitForTx(hash, tries = 40, intervalMs = 1500) {
  for (let i = 0; i < tries; i++) {
    const tx = await rpc.getTransaction(hash);
    if (tx.status !== 'NOT_FOUND') return tx;
    await sleep(intervalMs);
  }
  return null;
}

export async function simulateView(contractId, fn, args = [], sourcePublicKey) {
  const pk = sourcePublicKey || signerFromEnv().publicKey();
  const source = await rpc.getAccount(pk);
  const op = SDK.Operation.invokeContractFunction({ contract: contractId, function: fn, args });
  const tx = new SDK.TransactionBuilder(source, { fee: '1000000', networkPassphrase: NETWORK_PASS }).addOperation(op).setTimeout(60).build();
  const sim = await rpc.simulateTransaction(tx);
  if (SDK.rpc.Api.isSimulationError(sim)) throw new Error(`simulate ${fn} failed: ${sim.error}`);
  return { raw: sim.result.retval, native: SDK.scValToNative(sim.result.retval) };
}

export async function submitOp(operation, signer, fee = '30000000') {
  const source = await rpc.getAccount(signer.publicKey());
  let tx = new SDK.TransactionBuilder(source, { fee, networkPassphrase: NETWORK_PASS }).addOperation(operation).setTimeout(180).build();
  const sim = await rpc.simulateTransaction(tx);
  if (SDK.rpc.Api.isSimulationError(sim)) throw new Error(`simulation failed: ${sim.error}`);
  const simRetval = sim.result?.retval;
  tx = SDK.rpc.assembleTransaction(tx, sim).build();
  tx.sign(signer);
  const sent = await rpc.sendTransaction(tx);
  if (sent.status === 'ERROR') throw new Error(`sendTransaction failed: ${JSON.stringify(sent.errorResult || sent)}`);
  const final = await waitForTx(sent.hash);
  if (!final || final.status !== 'SUCCESS') throw new Error(`tx ${sent.hash} failed: ${final ? final.status : 'timeout'}`);
  return { hash: sent.hash, status: final.status, retval: simRetval || final.returnValue };
}
