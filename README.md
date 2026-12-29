# ZkAgentPay

**Private policy, verifiable payment.** AI agents spend from a Stellar account only when a zero-knowledge proof proves the transfer follows hidden spending rules.

> **中文速览**：ZkAgentPay 是一个没有 Ed25519 支付私钥的 Soroban 自定义账户。AI Agent 每付一笔钱，都必须先在本地生成 Groth16 证明，证明交易满足链下隐藏的单笔上限、每日预算和收款白名单；链上只保存策略承诺、白名单根和隐藏支出承诺。仓库包含电路、合约、CLI、FastAPI 控制台、x402 付费接口演示以及 Stellar Testnet 实测记录。

## Overview

Autonomous agents need to pay for APIs, data and other agents, but giving an agent a signing key is risky: one prompt injection or compromised tool can drain the account. The usual on-chain allowance contract has the opposite problem — its limits, budgets and allowlist are public for anyone watching the ledger.

ZkAgentPay replaces the payment key with a proof:

- The account is a Soroban custom account (`ZkAgentPayAccount`) with **no Ed25519 payment key**.
- `__check_auth` accepts a `token.transfer` only if it verifies a **BN254 Groth16 proof** bound to that exact authorization payload.
- The proof proves, without revealing them:
  - `amount <= perTxCap`
  - `spentBefore + amount <= dailyCap`
  - the recipient is in a private depth-8 Poseidon Merkle allowlist (256 slots)
  - the hidden spent commitments chain correctly: `Poseidon(spentBefore, nonce)` -> `Poseidon(spentAfter, nonce + 1)`
- The relayer pays network fees only. It does not hold funds and cannot change the amount or destination.
- A local LLM (Ollama + Qwen) only parses natural language into `{payee, amount, purpose}`. It never sees the private policy and never decides compliance; a deterministic regex fallback fills any missing fields.
- Successful payments emit a public `Paid` audit event (`dest`, `amount`, `spent_after`) without exposing caps or salts.

## How It Works

```text
Private policy (off-chain) ──> policyCommitment / allowlistRoot stored on Soroban
                                          │
"Pay 0.1 USDC to G..." ──> local LLM ──> {payee, amount, purpose}
                                          │
                         circom + snarkjs local proof
                                          │
             token.transfer(account, payee, amount) + ProofSig
                                          │
                  __check_auth: policy/root, payload, context,
                  amount/destination bindings, hidden spent chain,
                  BN254 Groth16 pairing check
                                          │
                        on-chain transfer + Paid event
```

1. `chain/pay.mjs` simulates `token.transfer(account, payee, amount)` to obtain the Soroban auth entry and refreshes its nonce/expiry.
2. It computes the full `signature_payload` from `sorobanAuthPayload` and splits it into two 128-bit public signals.
3. It generates a witness and Groth16 proof locally with `snarkjs` — the witness contains the private caps, salt, Merkle path and cumulative spent value.
4. The `ProofSig { a, b, c, pub_signals }` is placed into the auth entry, simulated again and submitted.
5. The contract checks, in order: not frozen; 8 public signals; policy/root binding; payload binding; exactly one context and it is the pinned token's `transfer(from=account, to, amount)`; positive amount and bounds; amount binding; destination binding; current-epoch `spentBefore` matches the stored hidden commitment; BN254 Groth16 pairing. On success it updates the hidden spent commitment and publishes `Paid`.
6. Only after the transaction succeeds does `pay.mjs` advance local `spent/nonce` in `build/policy.private.json`.

## Live on Stellar Testnet

| Item | Value |
|---|---|
| Network | Stellar Testnet (`https://soroban-testnet.stellar.org`) |
| Contract account | `CDNTRSVXDL4S6FMSDNTSOGRZLWCF4RQVEEPYKWQP4E6WF74P22COZ7OM` |
| Demo token | Native XLM Stellar Asset Contract, 7 decimals: `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |
| WASM SHA-256 / on-chain `wasmHash` | `ae41dfc5ea785d7acbb10af6c1023978b0fdd32095f160bed582c201d2be7fe3` |
| WASM upload tx | `f9348ed20e1fda9ff33cb273ae998a9a7c1bb9ead63c31ccbf00df2eab766b52` |
| Deploy tx | `a6432a9c2748209f5ddd1c7b6750812aa897910bb28331b5c06e027e59b020b2` |
| Demo policy | per-tx cap `0.5`, daily cap `1.0`, epoch `17280` ledgers (~24h) |
| Stellar Expert | <https://stellar.expert/explorer/testnet/contract/CDNTRSVXDL4S6FMSDNTSOGRZLWCF4RQVEEPYKWQP4E6WF74P22COZ7OM> |

The UI labels amounts in demo “USDC” units (7 decimals, matching USDC), while the deployed demo token is the native XLM SAC. Set `TOKEN_SAC` to a real testnet USDC SAC to use USDC without changing the contract or circuit.

### Verified payments

| Flow | Amount | Transaction |
|---|---:|---|
| CLI | 0.5 | [`5d76a553...`](https://stellar.expert/explorer/testnet/tx/5d76a55356f8b996975ee1d8afa36af3ef88c42fb17dc574b56af7fec2b8fe99) |
| CLI | 0.1 | [`6074e047...`](https://stellar.expert/explorer/testnet/tx/6074e0479c2171045a7e10a0f9f08d2991e537414d0e6a698d329cf0f4fe6d77) |
| Natural-language agent (`POST /api/agent/pay`) | 0.1 | [`d76acd24...`](https://stellar.expert/explorer/testnet/tx/d76acd24c74997441f6d875bc8e11b073bde860462cd6843e479daa0264a1ecc) |
| x402 paid API (`POST /api/agent/x402`) | 0.1 | [`7974a0ae...`](https://stellar.expert/explorer/testnet/tx/7974a0ae5dfe513ab1f58435c9d821908961ad2748bd8c8743026dd234e87490) |

Also verified on testnet: **7 negative / tamper cases rejected** (`OVER_PER_TX_CAP`, `PROOF_WITNESS_FAILED`, `OVER_DAILY_CAP`, `DEST_NOT_ALLOWLISTED`, `BadProof #2`, `BadAmountBinding #4`, `BadDestBinding #5`), and the x402 flow (**402 challenge -> ZK payment -> 200 paid data**; no payment and replayed receipts return 402).

Full transaction table, proof timings, state commitments, logs and reproduction commands are in [`RUN_RESULTS.md`](RUN_RESULTS.md).

## Repository Layout

| Path | Responsibility |
|---|---|
| `contracts/zkagentpay_account/` | Soroban custom account: `__check_auth`, BN254 Groth16 verification, hidden spent-commitment epoch chain, `freeze/unfreeze`, `Paid` events |
| `contracts/artifacts/zkagentpay_account.wasm` | Prebuilt contract WASM matching the deployed `wasmHash` |
| `circuits/policy.circom` | Groth16 circuit for private caps, daily budget, Merkle allowlist and hidden spent commitments |
| `chain/` | Node scripts for deploy, state, payment/proof/retry and policy utilities |
| `backend/` | FastAPI demo console, local LLM intent parser and x402-style paid resource |
| `scripts/` | Circuit dev setup, policy builder and account funding helper |
| `run_logs/` | Sample JSON results from the verified testnet run |

## Circuit and Contract Design

**Public signals (fixed order):**
`[amount, dest, policyCommitment, allowlistRoot, spentBeforeCommitment, spentAfterCommitment, sigPayloadHi, sigPayloadLo]`

**Private witness:**
`perTxCap, dailyCap, policySalt, spentBefore, spentNonce, path[8], indexBits[8]`

**Constraints:**
- `amount <= perTxCap`
- `spentBefore + amount <= dailyCap`
- `Poseidon(3)(perTxCap, dailyCap, salt) == policyCommitment`
- Depth-8 Poseidon Merkle membership of `dest` in `allowlistRoot` (256 slots, empty leaf = 0)
- `Poseidon(spentBefore, nonce) == spentBeforeCommitment`
- `Poseidon(spentAfter, nonce + 1) == spentAfterCommitment`
- 100-bit range checks to prevent field wrap-around

`AccError` codes from `contracts/zkagentpay_account/src/lib.rs`:
`1 NotInit`, `2 BadProof`, `3 BadPolicyBinding`, `4 BadAmountBinding`, `5 BadDestBinding`, `6 BadContext`, `7 BadSignalCount`, `8 BadTokenBinding`, `9 BadFromBinding`, `10 AmountTooLarge`, `11 BadSigPayload`, `12 MalformedVk`, `13 NoContext`, `14 TooManyContexts`, `15 AccountFrozen`, `16 ZeroAmount`, `17 NegativeAmount`, `18 EpochCommitMismatch`.

## Quick Start

**Prerequisites:** Node.js 22+, Python 3.10+, `circom` 2.2.x (only needed to rebuild the circuit), Rust with `wasm32v1-none` target (optional — a prebuilt WASM is included), a funded testnet relayer secret key, and optionally Ollama for local LLM parsing.

```bash
git clone https://github.com/yongzheovo/ZkAgentPay.git
cd ZkAgentPay

npm ci
cp .env.example .env          # set STELLAR_SECRET, TOKEN_SAC, ALLOWLIST, X402_PAYEE, etc.

# Optional: local LLM for natural-language intent parsing.
# Any local Ollama model works; without a model the backend falls back to regex.
ollama pull qwen3:8b

# 1) Compile circuit + local dev Groth16 setup (requires circom in PATH)
npm run circuit:setup

# 2) Build private policy: 0.5 per-tx, 1.0 daily (7-decimal base units)
PER_TX_CAP=5000000 DAILY_CAP=10000000 ALLOWLIST=G...,G... npm run policy:build

# 3) Deploy the custom account (uses prebuilt WASM if Rust is not installed)
npm run account:deploy

# 4) Fund the account with the pinned token from the relayer (default 50 XLM)
npm run account:fund -- 500000000

# 5) Start the local console
python3 -m venv .venv && . .venv/bin/activate
pip install -r backend/requirements.txt
uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

Open <http://127.0.0.1:8000> for the console.

Key `.env` values:

| Variable | Purpose |
|---|---|
| `STELLAR_SECRET` | Relayer / fee payer secret key; only pays fees, must not be the account's funds |
| `TOKEN_SAC` | Pinned Stellar Asset Contract address |
| `ALLOWLIST` | Comma-separated initial allowlist for `policy:build` |
| `EPOCH_LEDGERS` | Hidden daily budget window in ledgers (`17280` ~= 24h) |
| `X402_PAYEE`, `X402_PRICE_STROOPS` | Recipient and price for the paid demo resource |
| `USE_LLM`, `OLLAMA_URL`, `OLLAMA_MODEL` | Local intent parser settings (`USE_LLM=0` forces regex mode) |

**Windows note:** run the equivalent PowerShell commands. If `circom` is in a local folder, add it to `PATH` before `npm run circuit:setup`. Node scripts use `--use-env-proxy`; if network access requires a proxy, set `HTTP_PROXY` / `HTTPS_PROXY` in `.env`.

## Usage

### Console and API

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/status` | Local policy state, on-chain commitments and remaining demo budget |
| `POST` | `/api/agent/pay` | Body: `{"instruction": "Pay <payee> 0.1 USDC for data"}` -> parse intent -> prove -> pay |
| `POST` | `/api/agent/x402` | Body: `{"instruction": "Buy market data"}` -> 402 challenge -> prove -> pay -> fetch paid data |
| `GET` | `/paid/market-data` | Requires `X-PAYMENT: <txHash>` from a valid payment; returns `402` challenge otherwise |

```bash
# CLI payment (payee must be in the private allowlist)
node chain/pay.mjs --json <PAYEE_ADDRESS> 1000000

# Inspect local + on-chain state
npm run account:state
```

### x402-style paid API

1. `GET /paid/market-data` without `X-PAYMENT` returns a `402` JSON challenge with `accepts[0].payTo`, `amount` and `asset`.
2. `POST /api/agent/x402` pays the challenge amount to the challenge payee through the ZK-constrained account.
3. After on-chain success, the backend consumes the payment receipt and returns the paid demo data (`200`).
4. Replaying the same `X-PAYMENT` receipt returns `402`.

This is a self-hosted demo implementation for the flow, not the official `@x402/stellar` facilitator. Receipts are cached in process memory; a production integration should verify on-chain/indexer state and use a persistent receipt store.

## Testing and Negative Cases

Policy used in the verified run: per-tx cap `5000000` (0.5), daily cap `10000000` (1.0).

| Case | Command | Expected result |
|---|---|---|
| Over per-tx cap | `node chain/pay.mjs --json <PAYEE> 9000000` | `OVER_PER_TX_CAP`; no proof, no transaction |
| Circuit witness fails | `node chain/pay.mjs --json --no-precheck <PAYEE> 9000000` | `PROOF_WITNESS_FAILED` (less-than-or-equal assertion fails) |
| Over daily budget | two `5000000` payments, then a third `100000` | `OVER_DAILY_CAP` |
| Recipient not allowlisted | `node chain/pay.mjs --json <NON_ALLOWLISTED> 5000000` | `DEST_NOT_ALLOWLISTED` |
| Tampered proof | `node chain/pay.mjs --json --tamper=proof <PAYEE> 1000000` | `simulate2` rejects with `BadProof (#2)` |
| Tampered amount | `node chain/pay.mjs --json --tamper=amount <PAYEE> 1000000` | `simulate2` rejects with `BadAmountBinding (#4)` |
| Tampered destination | `node chain/pay.mjs --json --tamper=dest <PAYEE> 1000000` | `simulate2` rejects with `BadDestBinding (#5)` |

Failed simulations are not broadcast. `--tamper` obtains the payload from the tampered call during the first simulation and submits a proof for the original amount/destination, so the binding checks — rather than witness generation — are exercised.

## Security Model and Limitations

- **Trust boundary:** the circuit and Soroban contract enforce all spending rules. The relayer only pays fees; the local LLM never sees or decides policy; the admin can only `freeze` / `unfreeze`, not move funds or edit rules.
- **Privacy scope:** the per-tx cap, daily budget, allowlist and cumulative spent value are hidden; amounts, destination, token, timestamp and `from` remain public via Soroban auth context and token events. Confidential Token is not integrated in this build.
- **Groth16 setup:** `scripts/dev_setup.mjs` is a single-party local setup for demo purposes. Production requires a multi-party trusted ceremony or a universal setup.
- **Local state:** proof generation uses `build/policy.private.json` for `localState.spent/nonce`. Losing or copying it across machines causes `STATE_DRIFT` (the on-chain commitment exposes the mismatch; double-spend is not possible). Concurrent payments in one epoch must be serialized. After `EPOCH_LEDGERS`, the contract treats the epoch as fresh and the local script resets automatically.
- **Policy rotation:** deploying a new policy requires deploying a new account; in-place rotation is not implemented.
- **x402 scope:** single-process, in-memory receipt cache; not the official facilitator.
- **Not implemented:** Confidential Token, MPP SDK integration, event indexer, policy revocation/rotation, third-party security audit. **Not audited; do not deploy to mainnet.**

## Design References

- Soroban `__check_auth`, BN254 serialization (G1 64 B, G2 128 B with c1 before c0) and `sorobanAuthPayload` computation follow patterns from the public [Nulth](https://github.com/winsznx/nulth) project (MIT) and soroban-examples; the contract, circuit and scripts in this repository are an independent implementation.
- Stellar Protocol 25 introduced BN254 host functions and Protocol 26 introduced Fr operations; this project pins `soroban-sdk 26.1.0`.