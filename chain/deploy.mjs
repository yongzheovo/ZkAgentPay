// Upload account WASM + deploy a fresh ZkAgentPay account with private policy commitments.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as SDK from '@stellar/stellar-sdk';
import { ROOT, loadPolicy, savePolicy, signerFromEnv, submitOp, vkToScVal, scValU256, addr, EXPLORER } from './lib.mjs';

const jsonMode = process.argv.includes('--json');
const log = (...a) => { if (!jsonMode) console.log(...a); };

function findWasm() {
  if (process.env.WASM_PATH) {
    if (!fs.existsSync(process.env.WASM_PATH)) throw new Error(`WASM_PATH not found: ${process.env.WASM_PATH}`);
    return process.env.WASM_PATH;
  }
  const name = 'zkagentpay_account';
  const found = [
    `contracts/artifacts/${name}.wasm`,
    `contracts/target/wasm32v1-none/release/${name}.optimized.wasm`,
    `contracts/target/wasm32v1-none/release/${name}.wasm`,
    `contracts/target/wasm32-unknown-unknown/release/${name}.optimized.wasm`,
    `contracts/target/wasm32-unknown-unknown/release/${name}.wasm`,
  ].map((p) => path.join(ROOT, p)).find((p) => fs.existsSync(p));
  if (!found) throw new Error('WASM not found. Run stellar contract build / cargo build first, or set WASM_PATH.');
  return found;
}

async function main() {
  const policy = loadPolicy();
  const vkPath = path.join(ROOT, 'build', 'verification_key.json');
  if (!fs.existsSync(vkPath)) throw new Error('Missing build/verification_key.json. Run npm run circuit:setup.');
  const vk = JSON.parse(fs.readFileSync(vkPath, 'utf8'));

  const deployer = signerFromEnv();
  const admin = process.env.ADMIN_ADDRESS || deployer.publicKey();
  const token = process.env.TOKEN_SAC || policy.token;
  if (!token) throw new Error('TOKEN_SAC is not set (SEP-41 token contract the account may spend).');
  const epochLedgers = Number(process.env.EPOCH_LEDGERS || 17280);
  if (!Number.isInteger(epochLedgers) || epochLedgers <= 0) throw new Error('EPOCH_LEDGERS must be a positive integer.');

  let wasmHash = process.env.WASM_HASH;
  if (!wasmHash) {
    const wasmPath = findWasm();
    log(`Uploading ${path.relative(ROOT, wasmPath)} ...`);
    const upload = await submitOp(SDK.Operation.uploadContractWasm({ wasm: fs.readFileSync(wasmPath) }), deployer);
    wasmHash = Buffer.from(SDK.scValToNative(upload.retval)).toString('hex');
    log(`WASM hash: ${wasmHash} (tx ${upload.hash})`);
  }

  // constructor(vk, policyCommitment, allowlistRoot, zeroSpentCommitment, token, admin, epochLedgers)
  const deployed = await submitOp(SDK.Operation.createCustomContract({
    address: SDK.Address.fromString(deployer.publicKey()),
    wasmHash: Buffer.from(wasmHash, 'hex'),
    salt: crypto.randomBytes(32),
    constructorArgs: [
      vkToScVal(vk), scValU256(policy.commitment), scValU256(policy.allowlistRoot),
      scValU256(policy.zeroSpentCommitment), addr(token), addr(admin), SDK.nativeToScVal(epochLedgers, { type: 'u32' }),
    ],
  }), deployer);
  const account = String(SDK.scValToNative(deployed.retval));

  Object.assign(policy, { account, token, admin, epochLedgers, wasmHash, deployTx: deployed.hash, deployedAt: new Date().toISOString(), localState: { spent: '0', nonce: '0' } });
  savePolicy(policy);
  const out = { ok: true, account, token, admin, epochLedgers, deployTx: deployed.hash, explorer: `${EXPLORER}/contract/${account}` };
  if (jsonMode) console.log(JSON.stringify(out)); else console.log(JSON.stringify(out, null, 2));
}
main().then(() => process.exit(0)).catch((err) => {
  if (jsonMode) console.log(JSON.stringify({ ok: false, error: err.message })); else console.error(err.message);
  process.exit(1);
});
