// Fund a ZkAgentPay account with the pinned SAC token (demo: native XLM SAC) from the relayer.
// Usage: node --use-env-proxy scripts/fund_account.mjs [amount_base_units]  (default 500000000 = 50 XLM)
import * as SDK from '@stellar/stellar-sdk';
import { loadPolicy, signerFromEnv, submitOp, addr, i128, EXPLORER } from '../chain/lib.mjs';

const amount = BigInt(process.argv[2] || process.env.FUND_AMOUNT || '500000000');
if (amount <= 0n) throw new Error('amount must be positive base units');
const policy = loadPolicy();
if (!policy.account) throw new Error('No deployed account. Run npm run account:deploy first.');
const relayer = signerFromEnv();
const op = SDK.Operation.invokeContractFunction({
  contract: policy.token, function: 'transfer',
  args: [addr(relayer.publicKey()), addr(policy.account), i128(amount)],
});
const sent = await submitOp(op, relayer);
console.log(JSON.stringify({ ok: true, token: policy.token, from: relayer.publicKey(), to: policy.account, amount: amount.toString(), txHash: sent.hash, explorer: `${EXPLORER}/tx/${sent.hash}` }, null, 2));