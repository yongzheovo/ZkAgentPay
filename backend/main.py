"""ZkAgentPay backend: local policy console + LLM agent + x402-style 402 gate.
Python orchestrates; Node (chain/pay.mjs) owns stellar-sdk auth entries + snarkjs proving."""
from __future__ import annotations

import json
import os
import subprocess
import threading
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel

from .agent import OLLAMA_MODEL, OLLAMA_URL, parse_payment_intent, usdc_to_stroops

ROOT = Path(__file__).resolve().parent.parent
STATIC_DIR = Path(__file__).resolve().parent / "static"
POLICY_FILE = Path(os.getenv("POLICY_FILE", str(ROOT / "build" / "policy.private.json")))
NODE_BIN = os.getenv("NODE_BIN", "node")
RESOURCE = "/paid/market-data"
app = FastAPI(title="ZkAgentPay", version="0.1.0")

# Demo-only in-memory receipt cache, filled ONLY after chain/pay.mjs reports an on-chain SUCCESS.
# Production: use a persistent indexer that re-verifies the tx, or an x402 facilitator.
RECEIPTS: dict[str, dict[str, Any]] = {}
LOCK = threading.Lock()


def read_policy() -> dict[str, Any]:
    if not POLICY_FILE.exists():
        raise FileNotFoundError("build/policy.private.json not found. Run npm run policy:build.")
    return json.loads(POLICY_FILE.read_text(encoding="utf-8"))


def node_json(script: str, *args: str, timeout: int = 240) -> dict[str, Any]:
    try:
        proc = subprocess.run([NODE_BIN, "--use-env-proxy", "--no-warnings", str(ROOT / "chain" / script), *args], cwd=str(ROOT),
                              capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return {"ok": False, "reason": "TIMEOUT", "error": f"{script} timed out"}
    except FileNotFoundError as exc:
        return {"ok": False, "reason": "NODE_NOT_FOUND", "error": str(exc)}
    raw = (proc.stdout or "").strip()
    candidates = [raw] + list(reversed(raw.splitlines()))
    for text in candidates:
        try:
            obj = json.loads(text)
            if isinstance(obj, dict):
                return obj
        except json.JSONDecodeError:
            continue
    return {"ok": False, "reason": "NODE_OUTPUT_ERROR", "error": (proc.stderr or raw or "no output")[-1200:]}


def execute_payment(payee: str, amount: int, purpose: str, source: str) -> dict[str, Any]:
    pay = node_json("pay.mjs", "--json", payee, str(amount))
    if pay.get("ok") and pay.get("txHash"):
        pay.update({"purpose": purpose, "source": source})
        with LOCK:
            RECEIPTS[pay["txHash"]] = {"to": pay["to"], "amount": str(pay["amount"]), "used": set()}
    return pay


def x402_config() -> dict[str, str]:
    policy = read_policy()
    return {
        "price": os.getenv("X402_PRICE_STROOPS", "1000000"),  # 0.1 USDC
        "payee": os.getenv("X402_PAYEE") or (policy["members"][0]["address"] if policy.get("members") else ""),
        "token": policy.get("token") or os.getenv("TOKEN_SAC", ""),
    }


def x402_challenge(cfg: dict[str, str], error: str = "X-PAYMENT header is required") -> dict[str, Any]:
    return {"x402Version": 2, "error": error, "accepts": [{
        "scheme": "exact", "network": f"stellar:{os.getenv('STELLAR_NETWORK', 'testnet')}",
        "asset": cfg["token"], "amount": cfg["price"], "payTo": cfg["payee"], "resource": RESOURCE,
        "description": "ZkAgentPay demo market-data API (one paid call)", "mimeType": "application/json",
        "maxTimeoutSeconds": 120, "extra": {"name": "USDC", "version": "2"},
    }]}


def consume_paid_resource(payment_header: str | None) -> tuple[int, dict[str, Any]]:
    try:
        cfg = x402_config()
    except FileNotFoundError as exc:
        return 503, {"ok": False, "error": str(exc)}
    if not cfg["token"] or not cfg["payee"]:
        return 503, {"ok": False, "error": "Set TOKEN_SAC and X402_PAYEE first."}
    if not payment_header:
        return 402, x402_challenge(cfg)
    with LOCK:
        r = RECEIPTS.get(payment_header)
        valid = bool(r and r["to"] == cfg["payee"] and int(r["amount"]) >= int(cfg["price"]) and RESOURCE not in r["used"])
        if valid:
            r["used"].add(RESOURCE)
    if not valid:
        return 402, x402_challenge(cfg, "invalid, underpaid, wrong-payee, or replayed payment")
    return 200, {
        "ok": True, "resource": RESOURCE,
        "settlement": {"txHash": payment_header, "network": f"stellar:{os.getenv('STELLAR_NETWORK', 'testnet')}",
                       "payTo": cfg["payee"], "amount": cfg["price"], "asset": cfg["token"]},
        "data": {"note": "DEMO DATA", "pair": "XLM/USDC", "price": "0.1842", "confidence": 0.91},
    }


class AgentPayRequest(BaseModel):
    instruction: str


class X402Request(BaseModel):
    instruction: str = "帮我买一份市场数据"


class ManualPayRequest(BaseModel):
    payee: str
    amount: str
    purpose: str = "manual payment"


@app.get("/")
def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/status")
def api_status() -> dict[str, Any]:
    try:
        policy = read_policy()
    except FileNotFoundError as exc:
        return {"ok": False, "error": str(exc)}
    chain_state = node_json("state.mjs", "--json") if policy.get("account") else {"ok": False, "error": "account not deployed"}
    spent = str(policy.get("localState", {}).get("spent", "0"))
    epoch = (chain_state.get("onchain") or {}).get("epoch") if chain_state.get("ok") else None
    if epoch and epoch.get("spentCommitment") == policy.get("zeroSpentCommitment"):
        spent = "0"
    try:
        remaining = max(int(policy["dailyCap"]) - int(spent), 0)
    except (KeyError, ValueError):
        remaining = 0
    return {
        "ok": True, "network": policy.get("network", "testnet"), "account": policy.get("account") or "",
        "token": policy.get("token") or "",
        "onchain": chain_state.get("onchain") if chain_state.get("ok") else None,
        "chain_error": None if chain_state.get("ok") else chain_state.get("error"),
        "local": {
            "perTxCap": policy.get("perTxCap"), "dailyCap": policy.get("dailyCap"), "spent": spent,
            "remainingDaily": str(remaining), "nonce": policy.get("localState", {}).get("nonce", "0"),
            "allowlist": [m["address"] for m in policy.get("members", [])],
        },
        "x402": {
            "resource": RESOURCE, "price": os.getenv("X402_PRICE_STROOPS", "1000000"),
            "payee": os.getenv("X402_PAYEE") or (policy["members"][0]["address"] if policy.get("members") else ""),
        },
        "llm": {"enabled": os.getenv("USE_LLM", "1") not in {"0", "false", "False"}, "url": OLLAMA_URL, "model": OLLAMA_MODEL},
    }


@app.post("/api/agent/pay")
def api_agent_pay(req: AgentPayRequest) -> dict[str, Any]:
    intent = parse_payment_intent(req.instruction)
    if not intent.get("payee") or not intent.get("amount_usdc"):
        return {"ok": False, "reason": "NEED_CLARIFICATION", "intent": intent,
                "error": "Could not extract both a Stellar payee address and a USDC amount."}
    try:
        stroops = usdc_to_stroops(intent["amount_usdc"])
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "reason": "BAD_AMOUNT", "intent": intent, "error": str(exc)}
    pay = execute_payment(intent["payee"], stroops, intent.get("purpose") or "agent payment", "agent")
    return {"ok": bool(pay.get("ok")), "intent": intent, "payment": pay}


@app.post("/api/pay")
def api_manual_pay(req: ManualPayRequest) -> dict[str, Any]:
    try:
        stroops = usdc_to_stroops(req.amount)
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "reason": "BAD_AMOUNT", "error": str(exc)}
    pay = execute_payment(req.payee.strip(), stroops, req.purpose, "manual")
    return {"ok": bool(pay.get("ok")), "payment": pay}


@app.post("/api/agent/x402")
def api_agent_x402(req: X402Request) -> dict[str, Any]:
    """402 challenge -> pay challenge's payee/price with ZK proof -> retry with X-PAYMENT."""
    try:
        cfg = x402_config()
    except FileNotFoundError as exc:
        return {"ok": False, "error": str(exc)}
    if not cfg["token"] or not cfg["payee"]:
        return {"ok": False, "error": "Set TOKEN_SAC and X402_PAYEE first."}
    challenge = x402_challenge(cfg)
    intent = parse_payment_intent(req.instruction) if req.instruction.strip() else {"purpose": "x402 paid API call"}
    pay = execute_payment(cfg["payee"], int(cfg["price"]), intent.get("purpose") or "x402 paid API call", "x402")
    if not pay.get("ok"):
        return {"ok": False, "stage": "payment", "intent": intent, "challenge": challenge, "payment": pay}
    code, resource = consume_paid_resource(pay["txHash"])
    return {"ok": code == 200, "stage": "resource" if code == 200 else "settlement_check",
            "intent": intent, "challenge": challenge, "payment": pay, "resource": resource}


@app.get("/paid/market-data")
def paid_market_data(request: Request) -> JSONResponse:
    code, payload = consume_paid_resource(request.headers.get("x-payment"))
    return JSONResponse(status_code=code, content=payload)
