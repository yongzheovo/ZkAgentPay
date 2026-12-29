// Pay from the ZkAgentPay account. The ZK proof is generated at pay time, bound to the live
// Soroban authorization payload, and is the ONLY spend authorization.
// Usage: node chain/pay.mjs [--json] [--no-precheck] [--tamper=none|proof|amount|dest] <payee> <base_units>
// Exit: 0 success, 2 rejected (negative control), 1 other error.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as SDK from '@stellar/stellar-sdk';
import {
  ROOT, rpc, NETWORK_PASS, EXPLORER, snarkjs, addr, i128, proofSigScVal, payloadHalves,
  sorobanAuthPayload, signerFromEnv, waitForTx, simulateView, diagnosticContractCode, parseContractError, loadPolicy, savePolicy,
} from './lib.mjs';
import { addrToField, poseidonHash } from './policy_utils.mjs';

const argv = process.argv.slice(2);
const jsonMode = argv.includes('--json');
const noPrecheck = argv.includes('--no-precheck');
const tamperArg = argv.find((a) => a.startsWith('--tamper='));
const tamper = tamperArg ? tamperArg.split('=')[1] : 'none';
const [to, amountArg] = argv.filter((a) => !a.startsWith('--'));
const realLog = console.log;
const log = (...a) => { if (!jsonMode) realLog(...a); };

class PayError extends Error {
  constructor(reason, message, extra = {}) { super(message); this.reason = reason; this.extra = extra; }
}
const check = (ok, reason, message, extra) => { if (!ok) throw new PayError(reason, message, extra); };

async function main() {
  check(Boolean(to && amountArg), 'USAGE', 'Usage: node chain/pay.mjs [--json] <payee> <amount_base_units>');
  check(['none', 'proof', 'amount', 'dest'].includes(tamper), 'BAD_TAMPER_MODE', `Unknown --tamper=${tamper}`);
  const policy = loadPolicy();
  check(Boolean(policy.account), 'NOT_DEPLOYED', 'No deployed account. Run npm run account:deploy first.');
  check(/^\d+$/.test(amountArg), 'INVALID_AMOUNT', 'Amount must be a positive integer in token base units.');
  const amount = BigInt(amountArg);
  check(amount > 0n && amount < (1n << 100n), 'INVALID_AMOUNT', 'Require 0 < amount < 2^100.');

  let destField;
  try { destField = addrToField(to); } catch { throw new PayError('INVALID_ADDRESS', `Invalid Stellar address: ${to}`); }
  const member = policy.members.find((m) => m.destField === destField);
  check(Boolean(member), 'DEST_NOT_ALLOWLISTED', 'Destination is not in the private allowlist; no proof was generated and no transaction was sent.');

  const feePayer = signerFromEnv();
  const sourcePk = feePayer.publicKey();

  // 1. Read effective hidden spent commitment. On rollover it equals Poseidon(0,0).
  const epoch = (await simulateView(policy.account, 'epoch_status', [], sourcePk)).native;
  const expectedBefore = String(epoch.spent_commitment);
  let spent, nonce;
  if (expectedBefore === policy.zeroSpentCommitment) {
    spent = 0n; nonce = 0n;
  } else {
    spent = BigInt(policy.localState?.spent ?? '0');
    nonce = BigInt(policy.localState?.nonce ?? '0');
    check((await poseidonHash([spent, nonce])) === expectedBefore, 'STATE_DRIFT',
      'Local spent state does not match on-chain spent commitment. Restore policy.private.json or wait for the next epoch.');
  }

  // 2. Fast local precheck (UX only; circuit + contract enforce the same rules independently).
  if (!noPrecheck) {
    check(amount <= BigInt(policy.perTxCap), 'OVER_PER_TX_CAP', 'Amount exceeds the private per-transaction cap.');
    check(spent + amount <= BigInt(policy.dailyCap), 'OVER_DAILY_CAP', 'Payment would exceed the private daily budget.');
  }

  // Negative controls keep the proof valid for the original to/amount, while changing what
  // the transaction actually asks the token to do. __check_auth's binding checks must catch it.
  let callTo = to;
  let callAmount = amount;
  if (tamper === 'amount') {
    callAmount = amount + 1n;
    log('[tamper] proof for X, transfer asks X+1 -> expect BadAmountBinding (#4)');
  } else if (tamper === 'dest') {
    callTo = process.env.TAMPER_DEST || feePayer.publicKey();
    check(callTo !== to, 'BAD_TAMPER', 'TAMPER_DEST must differ from the proven destination.');
    log('[tamper] proof for allowlisted payee, transfer redirects elsewhere -> expect BadDestBinding (#5)');
  }

  // 3. Simulate transfer to obtain our account's auth entry.
  const makeOp = (args, auth) => SDK.Operation.invokeContractFunction({
    contract: policy.token, function: 'transfer', args, ...(auth ? { auth } : {}),
  });
  const opArgs = [addr(policy.account), addr(callTo), i128(callAmount)];
  let tx1 = new SDK.TransactionBuilder(await rpc.getAccount(sourcePk), { fee: '1000000', networkPassphrase: NETWORK_PASS })
    .addOperation(makeOp(opArgs)).setTimeout(120).build();
  const sim1 = await rpc.simulateTransaction(tx1);
  if (SDK.rpc.Api.isSimulationError(sim1)) throw new PayError('SIM1_FAILED', `Transfer simulation failed: ${sim1.error}`);
  const entry = sim1.result.auth.find((e) => {
    const c = e.credentials();
    return c.switch() === SDK.xdr.SorobanCredentialsType.sorobanCredentialsAddress()
      && SDK.Address.fromScAddress(c.address().address()).toString() === policy.account;
  });
  check(Boolean(entry), 'NO_AUTH_ENTRY', 'Simulation returned no auth entry for the ZkAgentPay account.');

  // 4. Fresh nonce + expiration, then hash the exact payload __check_auth will receive.
  const nonce64 = BigInt(Date.now()) * 1000n + BigInt(crypto.randomInt(0, 1000));
  entry.credentials().address().nonce(SDK.xdr.Int64.fromString(nonce64.toString()));
  entry.credentials().address().signatureExpirationLedger(sim1.latestLedger + 120);
  const { hi, lo } = payloadHalves(sorobanAuthPayload(entry, NETWORK_PASS));

  // 5. Prove locally in zero knowledge. No secret leaves this process.
  const spentAfter = spent + amount;
  const spentAfterCommitment = await poseidonHash([spentAfter, nonce + 1n]);
  const witness = {
    amount: amount.toString(), dest: member.destField,
    policyCommitment: policy.commitment, allowlistRoot: policy.allowlistRoot,
    spentBeforeCommitment: expectedBefore, spentAfterCommitment,
    sigPayloadHi: hi, sigPayloadLo: lo,
    perTxCap: policy.perTxCap, dailyCap: policy.dailyCap, policySalt: policy.salt,
    spentBefore: spent.toString(), spentNonce: nonce.toString(),
    path: member.path, indexBits: member.indexBits,
  };
  const wasmPath = path.join(ROOT, 'build', 'policy_js', 'policy.wasm');
  const zkeyPath = path.join(ROOT, 'build', 'policy_final.zkey');
  check(fs.existsSync(wasmPath) && fs.existsSync(zkeyPath), 'MISSING_PROVER_ARTIFACTS', 'Run npm run circuit:setup first.');
  const t0 = Date.now();
  let proof, publicSignals;
  if (jsonMode) console.log = (...a) => console.error(...a); // keep stdout pure JSON
  try {
    ({ proof, publicSignals } = await snarkjs.groth16.fullProve(witness, wasmPath, zkeyPath));
  } catch (err) {
    throw new PayError('PROOF_WITNESS_FAILED',
      `Circuit refused to create a proof (private policy violated): ${String(err.message || err).split('\n')[0]}`);
  } finally { console.log = realLog; }
  const proofMs = Date.now() - t0;
  check(publicSignals.length === 8
    && BigInt(publicSignals[0]) === amount
    && BigInt(publicSignals[4]) === BigInt(expectedBefore)
    && BigInt(publicSignals[5]) === BigInt(spentAfterCommitment), 'BAD_PUBLIC_SIGNALS', 'Unexpected public signals.');

  // 6. Attach the proof as the account's signature.
  let usedProof = proof;
  if (tamper === 'proof') {
    usedProof = { ...proof, pi_a: proof.pi_c, pi_c: proof.pi_a };
    log('[tamper] swapped proof A/C -> expect BadProof (#2)');
  }
  entry.credentials().address().signature(proofSigScVal(usedProof, publicSignals));

  // 7. Rebuild with signed auth entry, simulate, submit, wait.
  let tx2 = new SDK.TransactionBuilder(await rpc.getAccount(sourcePk), { fee: '30000000', networkPassphrase: NETWORK_PASS })
    .addOperation(makeOp([addr(policy.account), addr(callTo), i128(callAmount)], [entry])).setTimeout(120).build();
  const sim2 = await rpc.simulateTransaction(tx2);
  if (SDK.rpc.Api.isSimulationError(sim2)) {
    const parsed = parseContractError(sim2.error, diagnosticContractCode(sim2));
    const detail = parsed.name ? `${sim2.error} (custom account ${parsed.name} #${parsed.code})` : sim2.error;
    throw new PayError(parsed.name || 'SIM2_FAILED', detail, {
      rejected: true, stage: 'simulate2', contractErrorCode: parsed.code, expected: tamper !== 'none',
    });
  }
  const instructions = Number(sim2.transactionData.build().resources().instructions());
  tx2 = SDK.rpc.assembleTransaction(tx2, sim2).build();
  tx2.sign(feePayer);
  const sent = await rpc.sendTransaction(tx2);
  if (sent.status === 'ERROR') throw new PayError('SEND_FAILED', `sendTransaction failed: ${JSON.stringify(sent.errorResult || sent)}`);
  const final = await waitForTx(sent.hash);
  check(final && final.status === 'SUCCESS', 'TX_FAILED',
    `Transaction ${sent.hash} did not succeed (${final ? final.status : 'timeout'}).`, { txHash: sent.hash });

  // 8. Advance hidden local spend state only after on-chain success.
  policy.localState = { spent: spentAfter.toString(), nonce: (nonce + 1n).toString(), updatedAt: new Date().toISOString(), lastTxHash: sent.hash };
  savePolicy(policy);
  const result = {
    ok: true, txHash: sent.hash, status: final.status, ledger: final.ledger,
    from: policy.account, to: callTo, amount: callAmount.toString(),
    spentAfter: spentAfter.toString(), remainingDaily: (BigInt(policy.dailyCap) - spentAfter).toString(),
    spentCommitment: spentAfterCommitment, proofMs, instructions, explorer: `${EXPLORER}/tx/${sent.hash}`,
  };
  if (jsonMode) console.log(JSON.stringify(result)); else log(JSON.stringify(result, null, 2));
}

main().then(() => process.exit(0)).catch((err) => {
  const out = { ok: false, reason: err.reason || 'ERROR', error: err.message, ...(err.extra || {}) };
  if (jsonMode) console.log(JSON.stringify(out));
  else console.error(`[${out.reason}] ${out.error}${out.contractErrorCode ? ` (contract error #${out.contractErrorCode})` : ''}`);
  process.exit(err.extra?.rejected ? 2 : 1);
});
