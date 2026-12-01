"""只做一件事：验 user JWT（HS256），拿回身份。零依赖，避免为验签装库。"""
import base64
import hashlib
import hmac
import json
import time


def _b64d(segment: str) -> bytes:
    return base64.urlsafe_b64decode(segment + "=" * (-len(segment) % 4))


def verify_user_token(token: str, secret: str) -> dict:
    parts = token.split(".")
    if len(parts) != 3:
        raise ValueError("令牌格式错误")
    signing_input = (parts[0] + "." + parts[1]).encode("utf-8")
    expected = hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest()
    if not hmac.compare_digest(expected, _b64d(parts[2])):
        raise ValueError("令牌签名无效")
    payload = json.loads(_b64d(parts[1]))
    if payload.get("exp") and float(payload["exp"]) < time.time():
        raise ValueError("令牌已过期")
    if payload.get("aud") != "user":
        raise ValueError("令牌受众不是 user")
    return payload
