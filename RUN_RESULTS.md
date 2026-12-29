# ZkAgentPay — 本机运行与测试网实测结果

运行环境：Windows 本机  
运行日期：2026-12-29（Asia/Shanghai）

> 所有链上操作均发生在 **Stellar Testnet**。本机没有安装 Rust；合约 WASM 使用同源码、同 `soroban-sdk 26.1.0` 在 Linux 构建环境编译的产物（SHA-256 见下），上传、部署、账户充值、ZK 证明生成、付款、后端与 x402 流程均在本机完成。
>
> 提醒：不要把本机 `.env`（含 `STELLAR_SECRET` 私钥）和 `build/`（含策略 salt / Merkle path）打包提交；提交包只包含源码、`contracts/artifacts/zkagentpay_account.wasm`、README、RUN_RESULTS 与脱敏后的 `run_logs`。

## 1. 测试网部署信息

| 条目 | 值 |
|---|---|
| 网络 | Stellar Testnet |
| RPC | `https://soroban-testnet.stellar.org` |
| 合约账户（Soroban Custom Account） | `CDNTRSVXDL4S6FMSDNTSOGRZLWCF4RQVEEPYKWQP4E6WF74P22COZ7OM` |
| WASM 上传交易 | `f9348ed20e1fda9ff33cb273ae998a9a7c1bb9ead63c31ccbf00df2eab766b52` |
| 合约部署交易 | `a6432a9c2748209f5ddd1c7b6750812aa897910bb28331b5c06e027e59b020b2` |
| WASM SHA-256 / on-chain `wasmHash` | `ae41dfc5ea785d7acbb10af6c1023978b0fdd32095f160bed582c201d2be7fe3` |
| relayer / fee payer / admin（只付手续费，不持有账户资金） | `GCNZPNE4WUHWE3XPFS7NPLAMOHMZH6CBHASFZHBJERO5U4HLTXF3UAQS` |
| payee（白名单收款方 & x402 收款方） | `GAZPV3MRYCWYHFGO4GKC3AI3OJ4EDHBPUJ5D4Q7NPTBLLLHJKNKCSCHK` |
| token（Testnet native XLM SAC，7 位小数） | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |
| 给账户充值 50 XLM 的交易 | `b577d4d9d85b535e7db851158db4292fde85944f77bba8c26ff792008170a318` |

说明：Demo 沿用 `USDC` 作为 7 位小数金额单位，但实际部署最方便的是测试网原生 XLM 的 SAC（`symbol = native`，`decimals = 7`）；因此 0.5 “USDC” = `5000000` base units = 0.5 XLM。替换 `TOKEN_SAC` 为真实测试网 USDC SAC 后，合约与脚本无需改动。

### 私有策略（链下，链上只存承诺）

| 字段 | 值 |
|---|---|
| `perTxCap` | `5000000`（0.5） |
| `dailyCap` | `10000000`（1.0） |
| `epochLedgers` | `17280`（约 24 小时） |
| `policyCommitment` | `7642832750744812962394061411380813263027287293455785945787917402959857120918` |
| `allowlistRoot` | `11819741704321671579058741698417348004088875168922272363292826160492027076537` |
| `zeroSpentCommitment` | `14744269619966411208579211824598458697587494354926760081771325075741142829156` |
| epoch anchor ledger | `6506716` |

## 2. 成功付款记录（4 笔，全部 `SUCCESS`）

| # | 入口 | 金额（base units） | 交易哈希 | Ledger | proofMs | CPU instructions | spentAfter | remainingDaily |
|---|---|---|---:|---|---:|---:|---:|---:|
| 1 | CLI：`node chain/pay.mjs --json <payee> 5000000` | 5,000,000（0.5） | `5d76a55356f8b996975ee1d8afa36af3ef88c42fb17dc574b56af7fec2b8fe99` | 6506724 | 649 | 39,562,140 | 5,000,000 | 5,000,000 |
| 2 | CLI：`node chain/pay.mjs --json <payee> 1000000` | 1,000,000（0.1） | `6074e0479c2171045a7e10a0f9f08d2991e537414d0e6a698d329cf0f4fe6d77` | 6506729 | 746 | 39,562,140 | 6,000,000 | 4,000,000 |
| 3 | 后端自然语言：`POST /api/agent/pay` | 1,000,000（0.1） | `d76acd24c74997441f6d875bc8e11b073bde860462cd6843e479daa0264a1ecc` | 6506790 | 977 | 39,562,140 | 7,000,000 | 3,000,000 |
| 4 | 后端 x402：`POST /api/agent/x402` | 1,000,000（0.1） | `7974a0ae5dfe513ab1f58435c9d821908961ad2748bd8c8743026dd234e87490` | 6506796 | 697 | 39,562,140 | 8,000,000 | 2,000,000 |

对应隐藏支出承诺链（`spentCommitment = Poseidon(spent, nonce)`）：

1. 第 1 笔后：`12847590546856914978730622659200991585175870600795541991259687353625815993357`
2. 第 2 笔后：`4350684549069577911167053843162859912823985844628223574722621617473586859983`
3. 第 3 笔后：`993292096607623592860669164355701076342801171323889362778424547093806685096`
4. 第 4 笔后：`11194129529996548176253215315355223783707884606213201430277983757477766539808`

第 3 笔（自然语言 Agent 付款）本地 Qwen 解析结果：

```json
{
  "payee": "GAZPV3MRYCWYHFGO4GKC3AI3OJ4EDHBPUJ5D4Q7NPTBLLLHJKNKCSCHK",
  "amount_usdc": "0.1",
  "purpose": "调用数据接口",
  "parser": "ollama:qwen3vl-8b:latest+regex-fill"
}
```

日志：`run_logs/05_agent_pay_0.1.json`。  
说明：本机 `qwen3vl-8b:latest` 能正确抽出金额与用途，但漏掉了 56 位 Stellar 地址；已在 `backend/agent.py` 加入最小兜底（模型漏抽的 `payee / amount / purpose` 字段用正则补齐），合规判断仍完全由电路 + 合约决定。

第 4 笔（x402 闭环）结果：挑战金额 `1000000`、收款方 `payee`；付款成功后带 `txHash` 重试 `/paid/market-data` 返回 200 与 `DEMO DATA`（`XLM/USDC = 0.1842`，`confidence = 0.91`）。日志：`run_logs/06_x402_flow.json`。

## 3. 负向 / 篡改测试（7 项全部按预期拦截）

策略：`perTxCap = 5000000`（0.5），`dailyCap = 10000000`（1.0）。所有拒绝都发生在本地预检、witness 生成或 `simulate2`，**没有广播失败交易**。

| # | 测试 | 结果 | 合约错误码 | 日志 |
|---|---|---|---:|---|
| 1 | 超出单笔上限：`9000000` | `OVER_PER_TX_CAP`（未生成证明、未发交易） | — | `run_logs/neg_01_over_per_tx.json` |
| 2 | 跳过预检 + 超单笔上限：`--no-precheck 9000000` | `PROOF_WITNESS_FAILED`（Assert Failed，`ZkAgentPayPolicy_147 line: 83`） | — | `run_logs/neg_02_over_per_tx_noprecheck.json` |
| 3 | 超每日总额：已花 0.6 后再付 0.5 | `OVER_DAILY_CAP` | — | `run_logs/neg_03_over_daily.json` |
| 4 | 非白名单收款方（使用合法 relayer 地址测试） | `DEST_NOT_ALLOWLISTED` | — | `run_logs/neg_04_not_allowlisted.json` |
| 5 | 篡改证明：`--tamper=proof` | `BadProof`，`simulate2` 拒绝，exit 2 | `2` | `run_logs/neg_05_tamper_proof.json` |
| 6 | 篡改金额：`--tamper=amount` | `BadAmountBinding`，`simulate2` 拒绝，exit 2 | `4` | `run_logs/neg_06_tamper_amount.json` |
| 7 | 篡改收款方：`--tamper=dest` | `BadDestBinding`，`simulate2` 拒绝，exit 2 | `5` | `run_logs/neg_07_tamper_dest.json` |

第 5–7 项链上顶层报错都是 `HostError: Error(Auth, InvalidAction)`，`chain/lib.mjs` 已解析诊断事件中的自定义账户 `AccError` 码，因此能明确区分 `#2 / #4 / #5`。

## 4. 后端控制台与 API 验证

启动命令（Windows PowerShell）：

```powershell
cd <项目目录>
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

控制台地址：<http://127.0.0.1:8000>（本机运行后已在后台启动，静态首页返回 200）。

| 检查项 | 结果 | 日志 |
|---|---|---|
| `GET /` | HTTP 200，页面含 `ZkAgentPay` 标题/控制台 | — |
| `GET /api/status` | `ok=true`；链上 `spentCommitment` 与本地 `spent=8000000 / nonce=4` 一致；剩余额度 `2000000` | `run_logs/09_status_final.json` |
| `POST /api/agent/pay`（自然语言 0.1） | `ok=true`，tx `d76acd24...`，`proofMs=977` | `run_logs/05_agent_pay_0.1.json` |
| `POST /api/agent/x402` | `ok=true`，`stage=resource`，付款 tx `7974a0ae...` 后返回付费数据 | `run_logs/06_x402_flow.json` |
| `GET /paid/market-data` 无 `X-PAYMENT` | HTTP 402，`error: X-PAYMENT header is required` | `run_logs/07_x402_no_payment.json` |
| `GET /paid/market-data` 重放已用 `txHash` | HTTP 402，`error: invalid, underpaid, wrong-payee, or replayed payment` | `run_logs/08_x402_replay_rejected.json` |

当前本地状态：`spent = 8000000 (0.8)`，`remainingDaily = 2000000 (0.2)`，`nonce = 4`。该周期初始 anchor ledger 为 `6506716`，约 17280 个 ledger 后自动重置；本地 `pay.mjs` 检测到链上回到 `zeroSpentCommitment` 时会自动从 `spent=0, nonce=0` 重新开始。

## 5. 本次为 Windows 运行做的最小修复 / 增强

1. `chain/lib.mjs`、`chain/pay.mjs`：`@stellar/stellar-sdk 15.1.0` 中交易组装函数是 `SDK.rpc.assembleTransaction`，修正了 `rpc.assembleTransaction is not a function`。
2. `chain/lib.mjs`、`chain/pay.mjs`：新增 `diagnosticContractCode(sim)` 与 `parseContractError(err, hintCode)`，从 Soroban 诊断事件提取自定义账户错误码，`--tamper` 能输出 `BadProof #2 / BadAmountBinding #4 / BadDestBinding #5`。
3. `chain/pay.mjs`：`--tamper=dest` 默认目标改为 `feePayer.publicKey()`（已存在的 relayer 地址），避免先被 SAC 的地址存在性检查拒绝；仍支持 `TAMPER_DEST` 覆盖。
4. `chain/deploy.mjs`：WASM 搜索顺序加入 `contracts/artifacts/${name}.wasm`，可直接部署预编译产物。
5. `scripts/fund_account.mjs`（新增）：通过 relayer 调用 pinned token 的 `transfer` 给自定义账户充值，默认 `500000000` base units（50 XLM）。`package.json` 增加 `npm run account:fund -- <amount>`。
6. `package.json`、`backend/main.py`：Node 脚本统一加 `--use-env-proxy --no-warnings`，适配本机 Node 22 与系统代理，并压掉 `UNDICI-EHPA` 实验警告。
7. `backend/agent.py`：本地模型漏抽字段时用正则兜底补齐（仍保留 `USE_LLM=0` 纯正则模式与 LLM 失败自动降级）。
8. 本机额外生成（不进入提交包）：`tools/circom.exe`（circom 2.2.3）、`.venv/`、`node_modules/`、`build/`、`.env`、`build_keys.json`。

## 6. 如何复现

```powershell
cd <项目目录>

# 1) 查看当前链上与本地状态
npm run account:state

# 2) 启动控制台（已有独立 .venv）
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
# 打开 http://127.0.0.1:8000

# 3) 命令行付款（Payee 必须在白名单；示例地址为本项目 payee）
node chain/pay.mjs --json GAZPV3MRYCWYHFGO4GKC3AI3OJ4EDHBPUJ5D4Q7NPTBLLLHJKNKCSCHK 1000000

# 4) 负向测试（示例）
node chain/pay.mjs --json GAZPV3MRYCWYHFGO4GKC3AI3OJ4EDHBPUJ5D4Q7NPTBLLLHJKNKCSCHK 9000000
node chain/pay.mjs --json --tamper=proof GAZPV3MRYCWYHFGO4GKC3AI3OJ4EDHBPUJ5D4Q7NPTBLLLHJKNKCSCHK 1000000
```

从零重建（需 Rust + wasm32v1-none、circom 2.2.x、Node 22+、Python 3.10+）：

```bash
npm install
cp .env.example .env
npm run circuit:setup
PER_TX_CAP=5000000 DAILY_CAP=10000000 ALLOWLIST=<payee> npm run policy:build
cargo build --release --target wasm32v1-none --manifest-path contracts/Cargo.toml
npm run account:deploy
npm run account:fund -- 500000000
```

## 7. 安全边界与 Demo 限制

- **dev setup**：Groth16 为单方本地 setup，仅 demo；生产必须多方可信仪式或通用 setup。
- **隐私范围**：隐藏单笔上限、每日总额、白名单与累计花费承诺；**不隐藏**付款金额、收款方、代币、时间和 `from`（Soroban auth context 与 token 事件公开）。Confidential Token 未接入（路线图）。
- **admin 权限**：admin 仅能 `freeze / unfreeze`，不能转钱、不能改规则；策略轮换需重部署新账户。
- **本地状态**：`localState.spent / nonce` 存于 `build/policy.private.json`，多机或丢文件会 `STATE_DRIFT`（链上承诺可发现，不会双花）；同周期并发付款需串行。
- **x402**：自托管极简 402 + 进程内 `RECEIPTS` 回执缓存，重启清空、单进程有效；不是 `@x402/stellar` 官方 facilitator。生产应改为链上/索引器校验回执。
- **未实现**：Confidential Token、MPP 官方 SDK 对接、策略撤销/轮换、事件索引器、第三方安全审计。**未审计，请勿上主网。**