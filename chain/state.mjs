// Read local policy metadata + live on-chain account state. Usage: node chain/state.mjs [--json]
import { loadPolicy, simulateView, signerFromEnv, EXPLORER, NETWORK } from './lib.mjs';

const jsonMode = process.argv.includes('--json');
async function main() {
  const policy = loadPolicy();
  if (!policy.account) throw new Error('No deployed account. Run npm run account:deploy first.');
  signerFromEnv(); // view simulation needs an existing source account
  const view = async (fn) => (await simulateView(policy.account, fn, [])).native;
  const [status, pol, root, zero, frozen] = await Promise.all([
    view('epoch_status'), view('policy_commitment'), view('allowlist_root'), view('zero_spent_commitment'), view('is_frozen'),
  ]);
  const out = {
    ok: true, network: NETWORK, account: policy.account, token: policy.token,
    explorer: `${EXPLORER}/contract/${policy.account}`,
    onchain: {
      policyCommitment: String(pol), allowlistRoot: String(root), zeroSpentCommitment: String(zero), frozen: Boolean(frozen),
      epoch: {
        anchorLedger: Number(status.anchor_ledger), epochLedgers: Number(status.epoch_ledgers),
        currentLedger: Number(status.current_ledger), spentCommitment: String(status.spent_commitment),
      },
    },
    local: {
      perTxCap: policy.perTxCap, dailyCap: policy.dailyCap, spent: policy.localState?.spent || '0',
      nonce: policy.localState?.nonce || '0', allowlistCount: policy.members.length,
    },
  };
  if (jsonMode) console.log(JSON.stringify(out)); else console.log(JSON.stringify(out, null, 2));
}
main().then(() => process.exit(0)).catch((err) => {
  if (jsonMode) console.log(JSON.stringify({ ok: false, error: err.message })); else console.error(err.message);
  process.exit(1);
});
