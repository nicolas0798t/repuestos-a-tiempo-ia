import hashlib
import hmac
import secrets
from datetime import datetime, timedelta, timezone

import jwt
from fastapi import Depends, Header, HTTPException

from app.core.config import ROLES, settings


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 260_000)
    return f"pbkdf2${salt}${dk.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        _, salt, hexhash = stored.split("$")
        dk = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 260_000)
        return hmac.compare_digest(dk.hex(), hexhash)
    except Exception:
        return False


def create_access_token(username: str, rol: str) -> str:
    exp = datetime.now(timezone.utc) + timedelta(minutes=settings.jwt_expire_minutes)
    payload = {"sub": username, "rol": rol, "exp": exp, "iat": datetime.now(timezone.utc)}
    return jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def decode_token(token: str) -> dict:
    return jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])


def current_user(authorization: str | None = Header(default=None)):
    """Usuario actual cuando AUTH_ENABLED; en modo dev devuelve None (sin fricción)."""
    if not settings.auth_enabled:
        return None
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Token requerido")
    try:
        payload = decode_token(authorization[7:])
    except jwt.PyJWTError:
        raise HTTPException(status_code=401, detail="Token inválido o expirado")
    rol = payload.get("rol")
    if rol not in ROLES:
        raise HTTPException(status_code=403, detail="Rol no reconocido")
    return {"username": payload.get("sub"), "rol": rol}


def require_roles(*roles: str):
    def dep(user=Depends(current_user)):
        if not settings.auth_enabled:
            return user
        if user is None:
            raise HTTPException(status_code=401, detail="Token requerido")
        if "admin" not in roles and user["rol"] == "admin":
            return user  # el admin siempre puede
        if user["rol"] not in roles:
            raise HTTPException(status_code=403, detail=f"Rol {user['rol']} no autorizado para esta acción")
        return user
    return dep
