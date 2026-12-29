"""Local LLM intent parser. The LLM only extracts (payee, amount, purpose); it never sees
the private policy and never decides compliance. If Ollama/Qwen is offline, fall back to regex."""
from __future__ import annotations

import json
import os
import re
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

import httpx
from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parent.parent / ".env")

USDC_DECIMALS = 7
ADDR_RE = re.compile(r"\b[GC][A-Z2-7]{55}\b")
AMOUNT_RE = re.compile(r"(\d+(?:\.\d+)?)\s*(?:USDC|usdc|美元|刀)(?![A-Za-z0-9])")
JSON_RE = re.compile(r"\{.*\}", re.S)
OLLAMA_URL = os.getenv("OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "qwen3:8b")
USE_LLM = os.getenv("USE_LLM", "1") not in {"0", "false", "False"}

SYSTEM_PROMPT = """你是支付指令解析器，只做信息抽取，不执行付款，不判断规则。
从用户指令中抽取 payee（Stellar 地址 G/C 开头，没有就 null）、amount_usdc（USDC 数字字符串，没有就 null）、purpose（不超过30字）。
只输出 JSON：{"payee": "...或null", "amount_usdc": "...或null", "purpose": "..."}"""


def _json_from_text(text: str) -> dict[str, Any]:
    try:
        obj = json.loads(text)
        if isinstance(obj, dict):
            return obj
    except json.JSONDecodeError:
        pass
    m = JSON_RE.search(text or "")
    if not m:
        raise ValueError("model did not return JSON")
    obj = json.loads(m.group(0))
    if not isinstance(obj, dict):
        raise ValueError("model JSON is not an object")
    return obj


def _normalize(obj: dict[str, Any]) -> dict[str, Any]:
    raw_payee = obj.get("payee")
    payee = raw_payee.strip() if isinstance(raw_payee, str) and ADDR_RE.fullmatch(raw_payee.strip()) else None
    amount_usdc = None
    raw_amount = obj.get("amount_usdc")
    if raw_amount is not None and str(raw_amount).strip().lower() not in {"", "null", "none"}:
        try:
            d = Decimal(str(raw_amount).upper().replace("USDC", "").strip())
            if d > 0:
                amount_usdc = format(d.normalize(), "f")
        except InvalidOperation:
            pass
    return {"payee": payee, "amount_usdc": amount_usdc, "purpose": str(obj.get("purpose") or "").strip()[:120]}


def _call_ollama(instruction: str) -> dict[str, Any]:
    payload = {
        "model": OLLAMA_MODEL, "stream": False, "think": False, "format": "json",
        "messages": [{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": instruction}],
        "options": {"temperature": 0},
    }
    with httpx.Client(timeout=45.0) as client:
        r = client.post(f"{OLLAMA_URL}/api/chat", json=payload)
        if r.status_code == 400 and "think" in r.text.lower():
            payload.pop("think", None)
            r = client.post(f"{OLLAMA_URL}/api/chat", json=payload)
        r.raise_for_status()
        content = r.json().get("message", {}).get("content", "")
    return _normalize(_json_from_text(content))


def _regex_fallback(text: str) -> dict[str, Any]:
    addr = ADDR_RE.search(text)
    amt = AMOUNT_RE.search(text)
    return {
        "payee": addr.group(0) if addr else None,
        "amount_usdc": format(Decimal(amt.group(1)).normalize(), "f") if amt else None,
        "purpose": text.strip()[:120],
    }


def parse_payment_intent(instruction: str) -> dict[str, Any]:
    instruction = (instruction or "").strip()
    if not instruction:
        return {"payee": None, "amount_usdc": None, "purpose": "", "parser": "empty"}
    llm_error = None
    if USE_LLM:
        try:
            out = _call_ollama(instruction)
            fallback = _regex_fallback(instruction)
            filled = []
            for key in ("payee", "amount_usdc", "purpose"):
                if not out.get(key) and fallback.get(key):
                    out[key] = fallback[key]
                    filled.append(key)
            out["parser"] = f"ollama:{OLLAMA_MODEL}" + ("+regex-fill" if filled else "")
            return out
        except Exception as exc:  # noqa: BLE001 - demo fallback is intentional
            llm_error = f"{type(exc).__name__}: {str(exc)[:160]}"
    out = _regex_fallback(instruction)
    out["parser"] = "regex-fallback"
    if llm_error:
        out["llm_error"] = llm_error
    return out


def usdc_to_stroops(amount_usdc: str) -> int:
    d = Decimal(str(amount_usdc).strip())
    if not d.is_finite() or d <= 0:
        raise ValueError("amount must be positive")
    scaled = d * (Decimal(10) ** USDC_DECIMALS)
    if scaled != scaled.to_integral_value():
        raise ValueError("amount has more than 7 decimal places")
    return int(scaled)
