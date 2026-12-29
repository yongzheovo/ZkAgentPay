# DoraHacks Submission Copy — ZkAgentPay

> Copy-paste material for the DoraHacks BUIDL form. Put a public repo link (or this zip) where the form asks for source code; do **not** upload `.env` or `build/`.

## Project name

ZkAgentPay

## One-line tagline

Private policy, verifiable payment: AI agents spend only when a zero-knowledge proof proves they follow hidden spending rules on Stellar.

## Short description (≈50 words)

ZkAgentPay is a Soroban custom account whose only payment signature is a Groth16 proof. An AI agent can spend from it only if it proves a transfer satisfies a private per-tx cap, a private daily budget and a private allowlist. Rules stay off-chain; only a policy commitment and a hidden spent-commitment chain live on-chain.

## Long description

AI agents with signing keys are dangerous: a hijacked prompt or injected tool call can drain a wallet, while ordinary on-chain allowance contracts expose the entire spending policy to anyone watching the ledger.

ZkAgentPay removes the Ed25519 payment key entirely. Funds sit in a Soroban custom account (`ZkAgentPayAccount`), and the account's `__check_auth` accepts a transfer only when it verifies a BN254 Groth16 proof bound to that exact authorization payload. The proof demonstrates — without revealing them — that:

- `amount <= perTxCap`
- `spentBefore + amount <= dailyCap`
- the recipient is in an 8-level Poseidon Merkle allowlist (256 slots)
- the old and new hidden spent commitments correctly chain from `Poseidon(spentBefore, nonce)` to `Poseidon(spentAfter, nonce + 1)`

The relayer only pays network fees; it does not hold the account's funds and cannot change amount or destination. The local LLM (Ollama + Qwen) only parses natural-language intent into `{payee, amount, purpose}`; it never sees the private policy and never decides compliance.

The repo also includes a local FastAPI demo console, a CLI payment flow, and a self-hosted x402-style paid API: `GET /paid/market-data` returns a 402 challenge without `X-PAYMENT`, and after a ZK-constrained payment it returns the paid resource once (replay is rejected).

## What is actually working (Stellar Testnet)

- Contract account: `CDNTRSVXDL4S6FMSDNTSOGRZLWCF4RQVEEPYKWQP4E6WF74P22COZ7OM`
- WASM upload tx: `f9348ed20e1fda9ff33cb273ae998a9a7c1bb9ead63c31ccbf00df2eab766b52`
- Deploy tx: `a6432a9c2748209f5ddd1c7b6750812aa897910bb28331b5c06e027e59b020b2`
- 4 successful payments:
  - `5d76a55356f8b996975ee1d8afa36af3ef88c42fb17dc574b56af7fec2b8fe99` (0.5, CLI)
  - `6074e0479c2171045a7e10a0f9f08d2991e537414d0e6a698d329cf0f4fe6d77` (0.1, CLI)
  - `d76acd24c74997441f6d875bc8e11b073bde860462cd6843e479daa0264a1ecc` (0.1, natural-language Agent)
  - `7974a0ae5dfe513ab1f58435c9d821908961ad2748bd8c8743026dd234e87490` (0.1, x402 flow)
- 7 negative/tamper tests all rejected as expected: `OVER_PER_TX_CAP`, `PROOF_WITNESS_FAILED`, `OVER_DAILY_CAP`, `DEST_NOT_ALLOWLISTED`, `BadProof (#2)`, `BadAmountBinding (#4)`, `BadDestBinding (#5)`.
- x402: no-payment returns HTTP 402; paid retry returns 200 + demo market data; replay of a used `txHash` returns HTTP 402.

Full tx table, proof timings, state commitments and log filenames: see `RUN_RESULTS.md`.

## How it is built

- **Soroban contract** (`Rust`, `soroban-sdk 26.1.0`): custom account `__check_auth`; validates public signals, auth payload binding, single pinned-token transfer context, hidden spent-commitment epoch chain, and BN254 Groth16 proof; emits `Paid` audit events.
- **Circuit** (`circom 2.2.3` + `circomlib` + `snarkjs 0.7.6`): Poseidon policy commitment, depth-8 allowlist Merkle proof, hidden spent chain, 100-bit range checks.
- **Chain tooling** (`Node 22` + `@stellar/stellar-sdk 15.1.0`): deploy, state inspection, `fund_account`, payment/proof/retry scripts; supports `--no-precheck`, `--tamper=proof|amount|dest` for reproducible negative tests.
- **Backend & console** (`Python 3.10+`, FastAPI + Uvicorn): local policy/status dashboard, natural-language `POST /api/agent/pay`, x402-style `POST /api/agent/x402` and `GET /paid/market-data`.
- **Local LLM** (`Ollama` + local Qwen model): intent extraction only; deterministic regex fills any field the model misses; compliance is enforced on-chain/by circuit.
- **Demo token**: Testnet native XLM SAC (`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`, 7 decimals). The UI demo labels units as USDC; swapping `TOKEN_SAC` to a real testnet USDC SAC requires no contract change.

## Why it fits Stellar Hacks: Full Orbit

It combines this year's priority directions in one working build: **AI Agents**, **payments / machine-to-machine paid APIs (x402-style)**, **ZK proofs on Soroban**, **custom smart accounts**, and a clear path to **Confidential Token** privacy. The key primitive — proof-as-signature over hidden spending policy — is not a simple wallet wrapper; it is a reusable payment authorization layer for autonomous agents on Stellar.

## Judging criteria mapping

- **Working product (30%)**: live testnet contract, deploy/upload txs, 4 on-chain successful payments, 7 rejected negative/tamper cases, backend status/pay/x402 endpoints all verified; JSON logs in `run_logs/`.
- **Innovation (25%)**: private policy commitment + hidden spent-commitment chain + proof bound to Soroban `signature_payload`; proof is the only payment signature; LLM is kept outside the trust boundary.
- **Market fit (25%)**: AI service providers and autonomous agent workflows need bounded, auditable machine payments without exposing treasury rules; x402-style paid API demo shows a concrete agent-to-service use case.
- **Code quality (20%)**: contract validation and payment logic separated in one small audited-surface contract; chain scripts modular; explicit security boundary and demo limits documented in README and `RUN_RESULTS.md`; reproducible negative test flags.

## Demo script (3 minutes)

1. Show deployed contract on Stellar Expert Testnet and the 4 success txs + `Paid` events.
2. Start backend (`uvicorn backend.main:app --port 8000`), open `http://127.0.0.1:8000`; show on-chain policy commitment vs. local private policy dashboard.
3. Natural-language payment through `/api/agent/pay` (or the console): local Qwen extracts intent → local proof → on-chain verification → success with tx hash and updated hidden spent commitment.
4. Trigger `--tamper=amount` or `/api/agent/pay` over the cap: show the proof/binding rejection with custom error code and no on-chain transfer.
5. Click x402 flow: 402 challenge → ZK payment → paid data returned; show replay of the same tx hash is rejected.

## Honest limitations (keep in submission)

- Groth16 setup is a local single-party **dev setup**; production needs a trusted multi-party ceremony or universal setup.
- Hidden: per-tx cap, daily budget, allowlist, cumulative spent value. Public: sender, recipient, amount, token, time, and token/auth events.
- Confidential Token is **roadmap**, not implemented in this build.
- Admin can only `freeze/unfreeze`; policy rotation requires deploying a new account.
- x402 receipt cache is in-memory, single-process, and self-hosted; not the official `@x402/stellar` facilitator.
- No third-party audit; not for mainnet.

## Repository contents to attach

`README.md`, `RUN_RESULTS.md`, `SUBMISSION.md`, `backend/`, `chain/`, `circuits/`, `contracts/` (including `artifacts/zkagentpay_account.wasm`), `scripts/`, `run_logs/*.json` (excluding private policy snapshots), `package.json`, `package-lock.json`, `.env.example`.

## Links for the form (if asked)

- Stellar Expert contract: `https://stellar.expert/explorer/testnet/contract/CDNTRSVXDL4S6FMSDNTSOGRZLWCF4RQVEEPYKWQP4E6WF74P22COZ7OM`
- x402 demo endpoint is local (`http://127.0.0.1:8000/paid/market-data`), not publicly tunneled; evidence is in `RUN_RESULTS.md` and `run_logs/`.