import os

os.environ.setdefault("AWS_REQUEST_CHECKSUM_CALCULATION", "when_required")
os.environ.setdefault("AWS_RESPONSE_CHECKSUM_VALIDATION", "when_required")

from dotenv import load_dotenv

load_dotenv()

import hashlib
import hmac
import json
import mimetypes
import re
import secrets
import time
import uuid
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import List
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import Request as UrlRequest, urlopen

import boto3
import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerificationError, VerifyMismatchError
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from starlette.middleware.base import BaseHTTPMiddleware

REQUIRED_ENV = [
    "APP_USERNAME",
    "APP_PASSWORD_HASH",
    "JWT_SECRET",
    "B2_ENDPOINT",
    "B2_KEY_ID",
    "B2_APPLICATION_KEY",
    "B2_BUCKET_NAME",
    "OWNER_EMAIL",
    "RESEND_API_KEY",
]
missing = [k for k in REQUIRED_ENV if not os.environ.get(k)]
if missing:
    raise RuntimeError(f"Missing required environment variables: {', '.join(missing)}")

APP_USERNAME = os.environ["APP_USERNAME"]
APP_PASSWORD_HASH = os.environ["APP_PASSWORD_HASH"]
JWT_SECRET = os.environ["JWT_SECRET"]
OWNER_EMAIL = os.environ["OWNER_EMAIL"].strip().lower()
RESEND_API_KEY = os.environ["RESEND_API_KEY"].strip()
MAIL_FROM = os.environ.get("MAIL_FROM", "GhostVault <onboarding@resend.dev>").strip()

raw_origins = os.environ.get("ALLOWED_ORIGINS", "*").strip()
CORS_ORIGINS = (
    ["*"]
    if not raw_origins or raw_origins == "*"
    else [o.strip().rstrip("/") for o in raw_origins.split(",") if o.strip()]
)

raw_endpoint = os.environ["B2_ENDPOINT"].strip().rstrip("/")
B2_ENDPOINT = raw_endpoint if raw_endpoint.startswith("http") else f"https://{raw_endpoint}"
B2_KEY_ID = os.environ["B2_KEY_ID"]
B2_APPLICATION_KEY = os.environ["B2_APPLICATION_KEY"]
B2_BUCKET_NAME = os.environ["B2_BUCKET_NAME"]

region_match = re.search(r"s3\.([a-z0-9-]+)\.backblazeb2\.com", B2_ENDPOINT, re.IGNORECASE)
B2_REGION = os.environ.get("B2_REGION") or (region_match.group(1) if region_match else "us-west-004")

JWT_ALGORITHM = "HS256"
JWT_EXPIRY_MINUTES = 15
MAX_UPLOAD_BYTES = 100 * 1024 * 1024
MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024
PARTIAL_TEXT_BYTES = 512 * 1024
SNIFF_BYTES = 8192
PRESIGN_EXPIRY_SECONDS = 300
MAX_BATCH_UPLOAD = 50
MAX_BATCH_DOWNLOAD = 100
MAX_BATCH_MUTATE = 100
SHARE_TTL_OPTIONS = {600, 3600, 86400}

AUTH_STATE_KEY = ".ghostvault_auth_state.json"
TRASH_PREFIX = ".trash/"
FOLDER_MARKER = ".gvkeep"
TRASH_RETENTION_SECONDS = 7 * 86400

MAX_LOGIN_ATTEMPTS = 5
OTP_EXPIRY_SECONDS = 600
OTP_RESEND_COOLDOWN_SECONDS = 60
OTP_MAX_ATTEMPTS = 5

UUID_PREFIX_RE = re.compile(r"^[0-9a-f]{8}_(.+)$")

BLOCKED_EXTENSIONS = {
    "exe", "bat", "cmd", "com", "msi", "dll", "scr", "vbs", "vbe",
    "jse", "wsf", "wsh", "ps1", "psm1", "jar", "app", "deb",
    "rpm", "dmg", "pkg", "run", "bin",
}

TEXT_EXTENSIONS = {
    "txt", "md", "markdown", "mdx", "py", "js", "mjs", "cjs", "ts", "jsx", "tsx",
    "html", "htm", "xhtml", "svg", "css", "scss", "sass", "less",
    "json", "jsonl", "ndjson", "xml", "yaml", "yml", "toml", "ini", "cfg", "conf", "env",
    "csv", "tsv", "log", "sh", "bash", "zsh", "fish", "sql", "go", "rs", "java",
    "c", "cpp", "cc", "cxx", "h", "hpp", "cs", "rb", "php", "swift",
    "kt", "kts", "dart", "r", "lua", "pl", "vim", "dockerfile", "makefile",
    "gitignore", "dockerignore", "editorconfig", "vue", "svelte", "astro",
    "prisma", "graphql", "gql", "proto", "tf", "hcl", "nix", "zig", "diff",
    "patch", "srt", "vtt", "ass", "properties", "gradle", "cmake", "lock",
}

MEDIA_IMAGE_EXTENSIONS = {"jpg", "jpeg", "png", "gif", "webp", "bmp", "ico", "avif", "heic"}
MEDIA_VIDEO_EXTENSIONS = {"mp4", "webm", "mov", "ogv", "m4v", "mkv"}
MEDIA_AUDIO_EXTENSIONS = {"mp3", "wav", "ogg", "flac", "m4a", "aac", "opus"}
OFFICE_PREVIEW_EXTENSIONS = {"docx", "xlsx", "xls"}
ARCHIVE_PREVIEW_EXTENSIONS = {"zip"}

s3 = boto3.client(
    "s3",
    endpoint_url=B2_ENDPOINT,
    region_name=B2_REGION,
    aws_access_key_id=B2_KEY_ID,
    aws_secret_access_key=B2_APPLICATION_KEY,
    config=Config(
        signature_version="s3v4",
        s3={"addressing_style": "path"},
        connect_timeout=10,
        read_timeout=20,
    ),
)

ph = PasswordHasher()

app = FastAPI(title="GhostVault")

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Permissions-Policy"] = "geolocation=(), microphone=(), camera=()"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; "
            "img-src 'self' https: data: blob:; "
            "media-src 'self' https: data: blob:; "
            "script-src 'self' https://cdnjs.cloudflare.com; "
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
            "font-src 'self' https://fonts.gstatic.com; "
            "connect-src 'self' https: blob:; "
            "frame-src https: data: blob:; "
            "object-src 'none'; "
            "base-uri 'self';"
        )
        return response


app.add_middleware(SecurityHeadersMiddleware)

rate_limit_store = defaultdict(list)


def get_client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        ip = forwarded.split(",")[0].strip()
        if ip:
            return ip
    return request.client.host if request.client else "unknown"


def rate_limit(bucket: str, client_id: str, max_requests: int, window_seconds: int):
    key = f"{bucket}:{client_id}"
    now = time.time()
    attempts = [t for t in rate_limit_store[key] if now - t < window_seconds]
    rate_limit_store[key] = attempts
    if len(attempts) >= max_requests:
        raise HTTPException(status_code=429, detail="Rate limit exceeded. Try again later.")
    rate_limit_store[key].append(now)


def default_auth_state() -> dict:
    return {
        "failed_attempts": 0,
        "locked": False,
        "locked_at": 0,
        "otp_hash": "",
        "otp_expires_at": 0,
        "otp_attempts": 0,
        "otp_sent_at": 0,
    }


def load_auth_state() -> dict:
    base = default_auth_state()
    try:
        obj = s3.get_object(Bucket=B2_BUCKET_NAME, Key=AUTH_STATE_KEY)
        raw = obj["Body"].read().decode("utf-8", errors="replace")
        data = json.loads(raw)
        if isinstance(data, dict):
            base.update(data)
        return base
    except ClientError as exc:
        code = exc.response.get("Error", {}).get("Code", "")
        if code in ("404", "NoSuchKey", "NotFound"):
            return base
        raise HTTPException(status_code=503, detail="Auth service error")
    except BotoCoreError:
        raise HTTPException(status_code=503, detail="Auth service unreachable")
    except (ValueError, TypeError):
        return base


def save_auth_state(state: dict):
    try:
        s3.put_object(
            Bucket=B2_BUCKET_NAME,
            Key=AUTH_STATE_KEY,
            Body=json.dumps(state).encode("utf-8"),
            ContentType="application/json",
        )
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Failed to update auth state")


def hash_otp(code: str) -> str:
    return hmac.new(JWT_SECRET.encode("utf-8"), code.encode("utf-8"), hashlib.sha256).hexdigest()


def send_unlock_otp_email(to_email: str, code: str):
    payload = {
        "from": MAIL_FROM,
        "to": [to_email],
        "subject": "GhostVault — Unlock Verification Code",
        "html": (
            "<div style='font-family:sans-serif;background:#0a0a12;color:#f5f5fa;padding:28px;border-radius:14px;max-width:460px;margin:0 auto;'>"
            "<h2 style='margin:0 0 10px;color:#a855f7;'>GhostVault Security</h2>"
            "<p style='color:#9a9ab0;font-size:14px;line-height:1.6;'>Login was locked after 5 failed attempts. Use this code to reset your login attempt limit:</p>"
            f"<div style='font-size:32px;font-weight:700;letter-spacing:8px;padding:16px 20px;margin:20px 0;text-align:center;background:#13131f;border:1px solid rgba(168,85,247,0.45);border-radius:10px;color:#f5f5fa;'>{code}</div>"
            "<p style='color:#9a9ab0;font-size:12px;line-height:1.5;'>Expires in 10 minutes. Your password will not be reset. Ignore this email if you didn't request it.</p>"
            "</div>"
        ),
        "text": f"GhostVault Unlock Code: {code}\n\nExpires in 10 minutes. Your password will not be reset.",
    }
    req = UrlRequest(
        "https://api.resend.com/emails",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {RESEND_API_KEY}",
            "Content-Type": "application/json",
            "User-Agent": "GhostVault/1.0",
        },
        method="POST",
    )
    try:
        with urlopen(req, timeout=10) as resp:
            if resp.status < 200 or resp.status >= 300:
                raise HTTPException(status_code=503, detail="Unable to send verification email right now.")
    except (HTTPError, URLError, TimeoutError):
        raise HTTPException(status_code=503, detail="Unable to send verification email right now.")


def is_protected_key(key: str) -> bool:
    if not key:
        return True
    if key == AUTH_STATE_KEY or key == ".trash" or key.startswith(TRASH_PREFIX):
        return True
    leaf = key.rsplit("/", 1)[-1]
    return leaf == FOLDER_MARKER


def ensure_active_file_key(key: str):
    if is_protected_key(key) or ".." in key.split("/") or "\x00" in key:
        raise HTTPException(status_code=404, detail="File not found")


def sanitize_folder_path(folder: str) -> str:
    cleaned = (folder or "").replace("\\", "/").strip().strip("/")
    if not cleaned:
        return ""
    parts = cleaned.split("/")
    if len(parts) > 15:
        raise HTTPException(status_code=400, detail="Folder nesting too deep")
    safe_parts = []
    for part in parts:
        seg = part.replace("\x00", "").strip()
        if not seg or seg in (".", "..", ".trash", AUTH_STATE_KEY, FOLDER_MARKER):
            raise HTTPException(status_code=400, detail="Invalid folder path")
        if len(seg) > 120:
            raise HTTPException(status_code=400, detail="Folder name too long")
        safe_parts.append(seg)
    result = "/".join(safe_parts)
    if len(result) > 500:
        raise HTTPException(status_code=400, detail="Folder path too long")
    return result


def sanitize_filename(name: str) -> str:
    safe = os.path.basename((name or "").replace("\\", "/")).replace("/", "_").replace("\x00", "").strip()
    if not safe or safe in (".", "..", AUTH_STATE_KEY, FOLDER_MARKER, ".trash"):
        raise HTTPException(status_code=400, detail="Invalid file name")
    if len(safe) > 200:
        raise HTTPException(status_code=400, detail="File name too long")
    return safe


def check_file_extension(filename: str):
    base = filename[:-6] if filename.lower().endswith(".gvenc") else filename
    for candidate in (filename, base):
        if "." not in candidate:
            continue
        ext = candidate.rsplit(".", 1)[-1].lower()
        if ext in BLOCKED_EXTENSIONS:
            raise HTTPException(
                status_code=400,
                detail=f"File type '.{ext}' is not allowed for security reasons.",
            )


def split_key_path(key: str):
    if "/" in key:
        folder, leaf = key.rsplit("/", 1)
        return folder, leaf
    return "", key


def extract_display_name(key: str) -> str:
    _, leaf = split_key_path(key)
    match = UUID_PREFIX_RE.match(leaf)
    return match.group(1) if match else leaf


def extract_extension(filename: str) -> str:
    if "." not in filename:
        return ""
    return filename.rsplit(".", 1)[-1].lower()


def build_content_disposition(filename: str, inline: bool = False) -> str:
    mode = "inline" if inline else "attachment"
    ascii_name = "".join(
        c if 32 <= ord(c) < 127 and c not in '"\\' else "_" for c in filename
    ).strip() or "file"
    utf8_name = quote(filename, safe="")
    return f'{mode}; filename="{ascii_name}"; filename*=UTF-8\'\'{utf8_name}'


def head_object_or_404(key: str):
    ensure_active_file_key(key)
    try:
        return s3.head_object(Bucket=B2_BUCKET_NAME, Key=key)
    except ClientError as exc:
        code = exc.response.get("Error", {}).get("Code", "")
        if code in ("404", "NoSuchKey", "NotFound"):
            raise HTTPException(status_code=404, detail="File not found")
        raise HTTPException(status_code=503, detail="Storage service error")
    except BotoCoreError:
        raise HTTPException(status_code=503, detail="Storage service unreachable")


def object_exists(key: str) -> bool:
    try:
        s3.head_object(Bucket=B2_BUCKET_NAME, Key=key)
        return True
    except ClientError as exc:
        code = exc.response.get("Error", {}).get("Code", "")
        if code in ("404", "NoSuchKey", "NotFound"):
            return False
        raise HTTPException(status_code=503, detail="Storage service error")
    except BotoCoreError:
        raise HTTPException(status_code=503, detail="Storage service unreachable")


def resolve_content_type(key: str, stored_type: str) -> str:
    ct = (stored_type or "").split(";")[0].strip().lower()
    if ct and ct != "application/octet-stream":
        return ct
    guessed, _ = mimetypes.guess_type(extract_display_name(key))
    return guessed or "application/octet-stream"


def guess_content_type_for_name(filename: str, fallback: str = "application/octet-stream") -> str:
    if filename.lower().endswith(".gvenc"):
        return "application/octet-stream"
    guessed, _ = mimetypes.guess_type(filename)
    if guessed:
        return guessed
    ext = extract_extension(filename)
    if ext in TEXT_EXTENSIONS:
        return "text/plain; charset=utf-8"
    return fallback or "application/octet-stream"


def is_probably_text(sample: bytes) -> bool:
    if not sample:
        return True
    if sample.startswith((b"\xff\xfe", b"\xfe\xff")):
        return True
    if b"\x00" in sample:
        return False
    text = None
    for cut in range(0, min(4, len(sample))):
        try:
            text = sample[: len(sample) - cut].decode("utf-8")
            break
        except UnicodeDecodeError:
            continue
    if text is None:
        return False
    if not text:
        return True
    bad = sum(1 for ch in text if ord(ch) < 32 and ch not in ("\n", "\r", "\t", "\f", "\b"))
    return (bad / len(text)) <= 0.05


def decode_text_bytes(raw: bytes) -> str:
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        try:
            return raw.decode("utf-16")
        except UnicodeDecodeError:
            pass
    return raw.decode("utf-8-sig", errors="replace")


def delete_keys_in_chunks(keys: List[str]):
    unique = [k for k in dict.fromkeys(keys) if k and k != AUTH_STATE_KEY]
    for i in range(0, len(unique), 1000):
        chunk = unique[i : i + 1000]
        s3.delete_objects(
            Bucket=B2_BUCKET_NAME,
            Delete={"Objects": [{"Key": k} for k in chunk], "Quiet": True},
        )


def parse_trash_key(trash_key: str):
    if not trash_key or not trash_key.startswith(TRASH_PREFIX):
        return None
    rest = trash_key[len(TRASH_PREFIX) :]
    if "/" not in rest:
        return None
    ts_part, orig_key = rest.split("/", 1)
    if not ts_part.isdigit() or not orig_key or orig_key == AUTH_STATE_KEY:
        return None
    return int(ts_part), orig_key


def add_folder_ancestors(folder_set: set, folder_path: str):
    if not folder_path:
        return
    parts = folder_path.split("/")
    acc = []
    for seg in parts:
        if not seg:
            continue
        acc.append(seg)
        folder_set.add("/".join(acc))


class LoginRequest(BaseModel):
    username: str
    password: str


class UnlockRequest(BaseModel):
    email: str


class VerifyUnlockRequest(BaseModel):
    code: str


class UploadUrlRequest(BaseModel):
    filename: str
    size: int
    content_type: str = "application/octet-stream"
    folder: str = ""


class BatchUploadUrlRequest(BaseModel):
    items: List[UploadUrlRequest]


class OverwriteUrlRequest(BaseModel):
    key: str
    size: int
    content_type: str = "text/plain; charset=utf-8"


class BatchDownloadRequest(BaseModel):
    keys: List[str]
    inline: bool = False


class RenameRequest(BaseModel):
    key: str
    new_name: str


class FolderPathRequest(BaseModel):
    path: str


class FolderRenameRequest(BaseModel):
    old_path: str
    new_path: str


class MoveRequest(BaseModel):
    keys: List[str]
    target_folder: str = ""


class BulkDeleteRequest(BaseModel):
    keys: List[str]


class TrashRestoreRequest(BaseModel):
    trash_keys: List[str]


class TrashDeleteRequest(BaseModel):
    trash_keys: List[str] = []
    empty_all: bool = False


class ShareRequest(BaseModel):
    key: str
    expires_in: int = 3600


def create_token(username: str) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": username,
        "iat": now,
        "exp": now + timedelta(minutes=JWT_EXPIRY_MINUTES),
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


def verify_token(authorization: str = Header(None)) -> str:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing token")
    token = authorization.split(" ", 1)[1]
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Token expired")
    except jwt.InvalidTokenError:
        raise HTTPException(status_code=401, detail="Invalid token")
    return payload["sub"]


def build_presigned_upload(req: UploadUrlRequest) -> dict:
    folder = sanitize_folder_path(req.folder)
    safe_name = sanitize_filename(req.filename or "unnamed")
    check_file_extension(safe_name)

    if req.size <= 0:
        raise HTTPException(status_code=400, detail=f"Empty file not allowed: {safe_name}")
    if req.size > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"File too large. Maximum {MAX_UPLOAD_BYTES // (1024 * 1024)} MB allowed.",
        )

    leaf = f"{uuid.uuid4().hex[:8]}_{safe_name}"
    key = f"{folder}/{leaf}" if folder else leaf
    content_type = (req.content_type or "").strip() or guess_content_type_for_name(safe_name)

    try:
        url = s3.generate_presigned_url(
            "put_object",
            Params={
                "Bucket": B2_BUCKET_NAME,
                "Key": key,
                "ContentType": content_type,
                "ContentLength": req.size,
            },
            ExpiresIn=PRESIGN_EXPIRY_SECONDS,
        )
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Failed to generate upload URL")

    return {
        "url": url,
        "key": key,
        "content_type": content_type,
        "filename": safe_name,
        "folder": folder,
    }


@app.get("/api/health")
def health():
    return {"status": "ok", "service": "GhostVault"}


@app.get("/api/auth/lock-status")
def auth_lock_status(request: Request):
    client_ip = get_client_ip(request)
    rate_limit("lock_status", client_ip, max_requests=60, window_seconds=900)
    state = load_auth_state()
    locked = bool(state.get("locked") or int(state.get("failed_attempts", 0)) >= MAX_LOGIN_ATTEMPTS)
    return {"locked": locked}


@app.post("/api/auth/request-unlock")
def request_unlock(req: UnlockRequest, request: Request):
    client_ip = get_client_ip(request)
    rate_limit("unlock_req", client_ip, max_requests=10, window_seconds=900)

    submitted_email = (req.email or "").strip().lower()
    if not submitted_email or "@" not in submitted_email or len(submitted_email) > 254:
        raise HTTPException(status_code=400, detail="Enter a valid email address.")

    state = load_auth_state()
    is_locked = bool(state.get("locked") or int(state.get("failed_attempts", 0)) >= MAX_LOGIN_ATTEMPTS)
    if not is_locked:
        return {"status": "unlocked", "message": "Vault is not locked."}

    now = int(time.time())
    if hmac.compare_digest(submitted_email, OWNER_EMAIL):
        last_sent = int(state.get("otp_sent_at", 0))
        if now - last_sent >= OTP_RESEND_COOLDOWN_SECONDS:
            code = f"{secrets.randbelow(1000000):06d}"
            send_unlock_otp_email(OWNER_EMAIL, code)
            state["otp_hash"] = hash_otp(code)
            state["otp_expires_at"] = now + OTP_EXPIRY_SECONDS
            state["otp_attempts"] = 0
            state["otp_sent_at"] = now
            save_auth_state(state)

    return {
        "status": "processed",
        "message": "If this email matches the vault owner, a verification code has been sent.",
    }


@app.post("/api/auth/verify-unlock")
def verify_unlock(req: VerifyUnlockRequest, request: Request):
    client_ip = get_client_ip(request)
    rate_limit("unlock_verify", client_ip, max_requests=15, window_seconds=900)

    code = re.sub(r"\s+", "", req.code or "")
    if not re.fullmatch(r"\d{6}", code):
        raise HTTPException(status_code=400, detail="Enter a valid 6-digit code.")

    state = load_auth_state()
    is_locked = bool(state.get("locked") or int(state.get("failed_attempts", 0)) >= MAX_LOGIN_ATTEMPTS)
    if not is_locked:
        return {"status": "unlocked", "message": "Login limit is already active."}

    now = int(time.time())
    stored_hash = state.get("otp_hash") or ""
    expires_at = int(state.get("otp_expires_at", 0))
    attempts = int(state.get("otp_attempts", 0))

    if not stored_hash or now > expires_at or attempts >= OTP_MAX_ATTEMPTS:
        raise HTTPException(status_code=400, detail="Invalid or expired code.")

    if not hmac.compare_digest(hash_otp(code), stored_hash):
        attempts += 1
        state["otp_attempts"] = attempts
        if attempts >= OTP_MAX_ATTEMPTS:
            state["otp_hash"] = ""
            state["otp_expires_at"] = 0
            save_auth_state(state)
            raise HTTPException(status_code=400, detail="Too many wrong codes. Request a new code.")
        save_auth_state(state)
        raise HTTPException(status_code=400, detail="Invalid or expired code.")

    save_auth_state(default_auth_state())
    rate_limit_store.pop(f"login:{client_ip}", None)
    return {"status": "unlocked", "message": "Login limit reset. You can sign in now."}


@app.post("/api/login")
def login(req: LoginRequest, request: Request):
    client_ip = get_client_ip(request)
    rate_limit("login", client_ip, max_requests=30, window_seconds=900)

    state = load_auth_state()
    if state.get("locked") or int(state.get("failed_attempts", 0)) >= MAX_LOGIN_ATTEMPTS:
        if not state.get("locked"):
            state["locked"] = True
            state["locked_at"] = int(time.time())
            save_auth_state(state)
        raise HTTPException(
            status_code=423,
            detail="Vault locked after 5 failed attempts. Owner verification required.",
        )

    valid_user = hmac.compare_digest(req.username, APP_USERNAME)
    valid_pass = False
    if valid_user:
        try:
            valid_pass = bool(ph.verify(APP_PASSWORD_HASH, req.password))
        except (VerifyMismatchError, VerificationError):
            valid_pass = False
    else:
        try:
            ph.verify(APP_PASSWORD_HASH, "dummy-password-for-timing")
        except Exception:
            pass

    if not (valid_user and valid_pass):
        failed = int(state.get("failed_attempts", 0)) + 1
        state["failed_attempts"] = failed
        if failed >= MAX_LOGIN_ATTEMPTS:
            state["locked"] = True
            state["locked_at"] = int(time.time())
            save_auth_state(state)
            raise HTTPException(
                status_code=423,
                detail="Vault locked after 5 failed attempts. Owner verification required.",
            )
        save_auth_state(state)
        remaining = MAX_LOGIN_ATTEMPTS - failed
        unit = "attempt" if remaining == 1 else "attempts"
        raise HTTPException(
            status_code=401,
            detail=f"Invalid credentials ({remaining} {unit} left)",
        )

    if int(state.get("failed_attempts", 0)) > 0 or state.get("locked"):
        save_auth_state(default_auth_state())

    return {"token": create_token(req.username), "expires_in": JWT_EXPIRY_MINUTES * 60}


@app.post("/api/auth/refresh")
def refresh_token(request: Request, user: str = Depends(verify_token)):
    rate_limit("refresh", user, max_requests=120, window_seconds=3600)
    return {"token": create_token(user), "expires_in": JWT_EXPIRY_MINUTES * 60}


@app.get("/api/list-files")
def list_files(request: Request, user: str = Depends(verify_token)):
    rate_limit("list", user, max_requests=180, window_seconds=3600)

    files = []
    folders = set()
    trash = []
    expired_trash_keys = []
    total_size = 0
    trash_size = 0
    now = int(time.time())

    try:
        paginator = s3.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=B2_BUCKET_NAME):
            for obj in page.get("Contents", []):
                key = obj["Key"]
                if key == AUTH_STATE_KEY:
                    continue

                size = int(obj.get("Size", 0))
                lm = obj.get("LastModified")
                lm_iso = lm.astimezone(timezone.utc).isoformat() if lm else ""

                if key.startswith(TRASH_PREFIX):
                    parsed = parse_trash_key(key)
                    if not parsed:
                        continue
                    deleted_at, original_key = parsed
                    if now - deleted_at >= TRASH_RETENTION_SECONDS:
                        expired_trash_keys.append(key)
                        continue
                    trash_size += size
                    trash.append({
                        "trash_key": key,
                        "original_key": original_key,
                        "deleted_at": deleted_at,
                        "expires_at": deleted_at + TRASH_RETENTION_SECONDS,
                        "size": size,
                        "last_modified": lm_iso,
                    })
                    continue

                folder, leaf = split_key_path(key)
                add_folder_ancestors(folders, folder)
                if leaf == FOLDER_MARKER:
                    continue

                total_size += size
                files.append({
                    "key": key,
                    "size": size,
                    "last_modified": lm_iso,
                })
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Failed to list files")

    if expired_trash_keys:
        try:
            delete_keys_in_chunks(expired_trash_keys)
        except (ClientError, BotoCoreError):
            pass

    files.sort(key=lambda x: x["last_modified"], reverse=True)
    trash.sort(key=lambda x: x["deleted_at"], reverse=True)

    return {
        "files": files,
        "folders": sorted(folders),
        "trash": trash,
        "total_size": total_size,
        "trash_size": trash_size,
        "count": len(files),
        "trash_count": len(trash),
    }


@app.post("/api/upload-url")
def create_upload_url(req: UploadUrlRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("upload", user, max_requests=120, window_seconds=3600)
    return build_presigned_upload(req)


@app.post("/api/upload-urls-batch")
def create_upload_urls_batch(req: BatchUploadUrlRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("upload_batch", user, max_requests=80, window_seconds=3600)
    if not req.items:
        raise HTTPException(status_code=400, detail="No files provided")
    if len(req.items) > MAX_BATCH_UPLOAD:
        raise HTTPException(status_code=400, detail=f"Maximum {MAX_BATCH_UPLOAD} files per batch")

    results = [build_presigned_upload(item) for item in req.items]
    return {"items": results}


@app.post("/api/overwrite-url")
def create_overwrite_url(req: OverwriteUrlRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("upload", user, max_requests=120, window_seconds=3600)
    head_object_or_404(req.key)

    if req.size <= 0:
        raise HTTPException(status_code=400, detail="Empty file not allowed.")
    if req.size > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"File too large. Maximum {MAX_UPLOAD_BYTES // (1024 * 1024)} MB allowed.",
        )

    disp_name = extract_display_name(req.key)
    content_type = (req.content_type or "").strip() or guess_content_type_for_name(disp_name)

    try:
        url = s3.generate_presigned_url(
            "put_object",
            Params={
                "Bucket": B2_BUCKET_NAME,
                "Key": req.key,
                "ContentType": content_type,
                "ContentLength": req.size,
            },
            ExpiresIn=PRESIGN_EXPIRY_SECONDS,
        )
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Failed to generate save URL")

    return {"url": url, "key": req.key, "content_type": content_type}


@app.get("/api/download/{key:path}")
def download_file(key: str, request: Request, user: str = Depends(verify_token)):
    rate_limit("download", user, max_requests=240, window_seconds=3600)

    head_object_or_404(key)
    disp_name = extract_display_name(key)
    disposition = build_content_disposition(disp_name, inline=False)

    try:
        url = s3.generate_presigned_url(
            "get_object",
            Params={
                "Bucket": B2_BUCKET_NAME,
                "Key": key,
                "ResponseContentDisposition": disposition,
            },
            ExpiresIn=PRESIGN_EXPIRY_SECONDS,
        )
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Failed to generate download URL")

    return {"url": url, "filename": disp_name}


@app.post("/api/download-batch")
def download_batch(req: BatchDownloadRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("download_batch", user, max_requests=180, window_seconds=3600)

    keys = [k for k in dict.fromkeys(req.keys) if k and not is_protected_key(k)]
    if not keys:
        raise HTTPException(status_code=400, detail="No valid files requested")
    if len(keys) > MAX_BATCH_DOWNLOAD:
        raise HTTPException(status_code=400, detail=f"Maximum {MAX_BATCH_DOWNLOAD} files per batch")

    urls = {}
    try:
        for key in keys:
            disp_name = extract_display_name(key)
            params = {
                "Bucket": B2_BUCKET_NAME,
                "Key": key,
                "ResponseContentDisposition": build_content_disposition(disp_name, inline=req.inline),
            }
            if req.inline:
                params["ResponseContentType"] = guess_content_type_for_name(disp_name)
            urls[key] = s3.generate_presigned_url(
                "get_object",
                Params=params,
                ExpiresIn=PRESIGN_EXPIRY_SECONDS,
            )
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Failed to generate batch URLs")

    return {"urls": urls}


@app.get("/api/preview")
def preview_file(key: str, request: Request, user: str = Depends(verify_token)):
    rate_limit("preview", user, max_requests=240, window_seconds=3600)

    head = head_object_or_404(key)
    size = int(head.get("ContentLength", 0))
    content_type = resolve_content_type(key, head.get("ContentType", ""))

    disp_name = extract_display_name(key)
    ext = extract_extension(disp_name)

    def presign_inline(ct_override: str = None) -> str:
        params = {
            "Bucket": B2_BUCKET_NAME,
            "Key": key,
            "ResponseContentDisposition": build_content_disposition(disp_name, inline=True),
        }
        if ct_override:
            params["ResponseContentType"] = ct_override
        try:
            return s3.generate_presigned_url(
                "get_object",
                Params=params,
                ExpiresIn=PRESIGN_EXPIRY_SECONDS,
            )
        except (ClientError, BotoCoreError):
            raise HTTPException(status_code=503, detail="Failed to generate preview URL")

    if disp_name.lower().endswith(".gvenc"):
        return {
            "type": "encrypted",
            "url": presign_inline("application/octet-stream"),
            "size": size,
            "filename": disp_name,
        }

    is_svg = ext == "svg" or content_type == "image/svg+xml"
    is_media_image = (not is_svg) and (ext in MEDIA_IMAGE_EXTENSIONS or content_type.startswith("image/"))
    is_media_video = ext in MEDIA_VIDEO_EXTENSIONS or content_type.startswith("video/")
    is_media_audio = ext in MEDIA_AUDIO_EXTENSIONS or content_type.startswith("audio/")
    is_pdf = ext == "pdf" or content_type == "application/pdf"

    if is_media_image or is_media_video or is_media_audio or is_pdf:
        return {
            "type": "binary",
            "url": presign_inline(content_type),
            "content_type": content_type,
            "size": size,
        }

    if ext in OFFICE_PREVIEW_EXTENSIONS:
        return {
            "type": "office",
            "subtype": ext,
            "url": presign_inline(content_type),
            "content_type": content_type,
            "size": size,
        }

    if ext in ARCHIVE_PREVIEW_EXTENSIONS:
        return {
            "type": "archive",
            "subtype": ext,
            "url": presign_inline(content_type),
            "content_type": content_type,
            "size": size,
        }

    text_mimes = (
        "text/",
        "application/json",
        "application/xml",
        "application/javascript",
        "application/x-javascript",
        "application/xhtml+xml",
        "application/toml",
        "application/x-yaml",
        "application/yaml",
        "application/sql",
        "image/svg+xml",
    )
    is_known_text = is_svg or ext in TEXT_EXTENSIONS or any(content_type.startswith(t) for t in text_mimes)

    if size == 0:
        return {
            "type": "text",
            "content": "",
            "truncated": False,
            "total_size": 0,
            "content_type": content_type or "text/plain",
            "extension": ext,
        }

    if not is_known_text:
        end_byte = min(size - 1, SNIFF_BYTES - 1)
        try:
            probe = s3.get_object(
                Bucket=B2_BUCKET_NAME,
                Key=key,
                Range=f"bytes=0-{end_byte}",
            )
            sample = probe["Body"].read()
        except (ClientError, BotoCoreError):
            raise HTTPException(status_code=503, detail="Failed to inspect file")

        if not is_probably_text(sample):
            return {
                "type": "binary",
                "url": presign_inline(content_type),
                "content_type": content_type,
                "size": size,
            }

        if size <= SNIFF_BYTES:
            return {
                "type": "text",
                "content": decode_text_bytes(sample),
                "truncated": False,
                "total_size": size,
                "content_type": "text/plain",
                "extension": ext,
            }

    if size > MAX_TEXT_PREVIEW_BYTES:
        end_byte = min(size - 1, PARTIAL_TEXT_BYTES - 1)
        try:
            obj = s3.get_object(
                Bucket=B2_BUCKET_NAME,
                Key=key,
                Range=f"bytes=0-{end_byte}",
            )
            raw = obj["Body"].read()
        except (ClientError, BotoCoreError):
            raise HTTPException(status_code=503, detail="Failed to fetch file preview")
        return {
            "type": "text",
            "content": decode_text_bytes(raw),
            "truncated": True,
            "preview_bytes": len(raw),
            "total_size": size,
            "content_type": content_type or "text/plain",
            "extension": ext,
        }

    try:
        obj = s3.get_object(Bucket=B2_BUCKET_NAME, Key=key)
        raw = obj["Body"].read()
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Failed to fetch file")

    return {
        "type": "text",
        "content": decode_text_bytes(raw),
        "truncated": False,
        "total_size": size,
        "content_type": content_type or "text/plain",
        "extension": ext,
    }


@app.post("/api/folder/create")
def create_folder(req: FolderPathRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("folder", user, max_requests=60, window_seconds=3600)
    folder = sanitize_folder_path(req.path)
    if not folder:
        raise HTTPException(status_code=400, detail="Folder name is required")

    marker_key = f"{folder}/{FOLDER_MARKER}"
    try:
        s3.put_object(
            Bucket=B2_BUCKET_NAME,
            Key=marker_key,
            Body=b"",
            ContentType="application/x-directory",
        )
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Failed to create folder")

    return {"status": "created", "path": folder}


@app.post("/api/folder/rename")
def rename_folder(req: FolderRenameRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("folder", user, max_requests=40, window_seconds=3600)
    old_path = sanitize_folder_path(req.old_path)
    new_path = sanitize_folder_path(req.new_path)
    if not old_path or not new_path:
        raise HTTPException(status_code=400, detail="Invalid folder path")
    if old_path == new_path:
        return {"status": "unchanged", "path": old_path}
    if new_path.startswith(old_path + "/"):
        raise HTTPException(status_code=400, detail="Cannot move a folder inside itself")

    old_prefix = f"{old_path}/"
    new_prefix = f"{new_path}/"

    try:
        dest_check = s3.list_objects_v2(Bucket=B2_BUCKET_NAME, Prefix=new_prefix, MaxKeys=1)
        if dest_check.get("KeyCount", 0) > 0:
            raise HTTPException(status_code=409, detail="A folder with that name already exists")

        keys_to_move = []
        paginator = s3.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=B2_BUCKET_NAME, Prefix=old_prefix):
            for obj in page.get("Contents", []):
                keys_to_move.append(obj["Key"])

        if not keys_to_move:
            raise HTTPException(status_code=404, detail="Folder not found")

        copied_old = []
        for old_key in keys_to_move:
            suffix = old_key[len(old_prefix) :]
            new_key = f"{new_prefix}{suffix}"
            s3.copy_object(
                Bucket=B2_BUCKET_NAME,
                CopySource={"Bucket": B2_BUCKET_NAME, "Key": old_key},
                Key=new_key,
                MetadataDirective="COPY",
            )
            copied_old.append(old_key)

        delete_keys_in_chunks(copied_old)
    except HTTPException:
        raise
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Failed to rename folder")

    return {"status": "renamed", "path": new_path, "count": len(copied_old)}


@app.post("/api/folder/delete")
def delete_folder(req: FolderPathRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("delete", user, max_requests=60, window_seconds=3600)
    folder = sanitize_folder_path(req.path)
    if not folder:
        raise HTTPException(status_code=400, detail="Invalid folder path")

    prefix = f"{folder}/"
    ts = int(time.time())
    moved_count = 0

    try:
        all_keys = []
        paginator = s3.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=B2_BUCKET_NAME, Prefix=prefix):
            for obj in page.get("Contents", []):
                all_keys.append(obj["Key"])

        if not all_keys:
            raise HTTPException(status_code=404, detail="Folder not found")

        to_delete = []
        for key in all_keys:
            _, leaf = split_key_path(key)
            if leaf == FOLDER_MARKER:
                to_delete.append(key)
                continue
            trash_key = f"{TRASH_PREFIX}{ts}/{key}"
            s3.copy_object(
                Bucket=B2_BUCKET_NAME,
                CopySource={"Bucket": B2_BUCKET_NAME, "Key": key},
                Key=trash_key,
                MetadataDirective="COPY",
            )
            to_delete.append(key)
            moved_count += 1

        delete_keys_in_chunks(to_delete)
    except HTTPException:
        raise
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Failed to delete folder")

    return {"status": "trashed", "path": folder, "count": moved_count}


@app.post("/api/rename")
def rename_file(req: RenameRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("rename", user, max_requests=60, window_seconds=3600)

    head_object_or_404(req.key)

    safe_name = sanitize_filename(req.new_name)
    check_file_extension(safe_name)

    old_key = req.key
    folder, old_leaf = split_key_path(old_key)
    match = UUID_PREFIX_RE.match(old_leaf)
    prefix = old_leaf[:8] if match else uuid.uuid4().hex[:8]
    new_leaf = f"{prefix}_{safe_name}"
    new_key = f"{folder}/{new_leaf}" if folder else new_leaf
    ensure_active_file_key(new_key)

    if new_key == old_key:
        return {"status": "unchanged", "key": old_key}

    if object_exists(new_key):
        raise HTTPException(status_code=409, detail="A file with that name already exists")

    new_ct = guess_content_type_for_name(safe_name)

    try:
        s3.copy_object(
            Bucket=B2_BUCKET_NAME,
            CopySource={"Bucket": B2_BUCKET_NAME, "Key": old_key},
            Key=new_key,
            ContentType=new_ct,
            MetadataDirective="REPLACE",
        )
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Rename failed while copying file")

    try:
        s3.delete_object(Bucket=B2_BUCKET_NAME, Key=old_key)
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Copied file but failed to remove old entry")

    return {"status": "renamed", "key": new_key}


@app.post("/api/move")
def move_files(req: MoveRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("rename", user, max_requests=60, window_seconds=3600)

    target = sanitize_folder_path(req.target_folder)
    keys = [k for k in dict.fromkeys(req.keys) if k and not is_protected_key(k)]
    if not keys:
        raise HTTPException(status_code=400, detail="No files selected")
    if len(keys) > MAX_BATCH_MUTATE:
        raise HTTPException(status_code=400, detail=f"Maximum {MAX_BATCH_MUTATE} files at once")

    moved = []
    old_to_delete = []

    try:
        for old_key in keys:
            _, leaf = split_key_path(old_key)
            new_key = f"{target}/{leaf}" if target else leaf
            if new_key == old_key:
                continue
            if object_exists(new_key):
                disp = extract_display_name(old_key)
                new_leaf = f"{uuid.uuid4().hex[:8]}_{disp}"
                new_key = f"{target}/{new_leaf}" if target else new_leaf

            s3.copy_object(
                Bucket=B2_BUCKET_NAME,
                CopySource={"Bucket": B2_BUCKET_NAME, "Key": old_key},
                Key=new_key,
                MetadataDirective="COPY",
            )
            old_to_delete.append(old_key)
            moved.append({"from": old_key, "to": new_key})

        if old_to_delete:
            delete_keys_in_chunks(old_to_delete)
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Move failed")

    return {"status": "moved", "count": len(moved), "moved": moved}


@app.delete("/api/delete-file")
def delete_file(key: str, request: Request, user: str = Depends(verify_token)):
    rate_limit("delete", user, max_requests=100, window_seconds=3600)

    head_object_or_404(key)
    ts = int(time.time())
    trash_key = f"{TRASH_PREFIX}{ts}/{key}"

    try:
        s3.copy_object(
            Bucket=B2_BUCKET_NAME,
            CopySource={"Bucket": B2_BUCKET_NAME, "Key": key},
            Key=trash_key,
            MetadataDirective="COPY",
        )
        s3.delete_object(Bucket=B2_BUCKET_NAME, Key=key)
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Failed to move file to trash")

    return {"status": "trashed", "trash_key": trash_key}


@app.post("/api/delete-bulk")
def delete_bulk(req: BulkDeleteRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("delete", user, max_requests=60, window_seconds=3600)

    keys = [k for k in dict.fromkeys(req.keys) if k and not is_protected_key(k)]
    if not keys:
        raise HTTPException(status_code=400, detail="No files selected")
    if len(keys) > MAX_BATCH_MUTATE:
        raise HTTPException(status_code=400, detail=f"Too many files selected at once (max {MAX_BATCH_MUTATE})")

    ts = int(time.time())
    trashed = []
    try:
        for key in keys:
            trash_key = f"{TRASH_PREFIX}{ts}/{key}"
            s3.copy_object(
                Bucket=B2_BUCKET_NAME,
                CopySource={"Bucket": B2_BUCKET_NAME, "Key": key},
                Key=trash_key,
                MetadataDirective="COPY",
            )
            trashed.append(key)
        delete_keys_in_chunks(trashed)
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Bulk trash failed")

    return {"status": "trashed", "count": len(trashed)}


@app.post("/api/trash/restore")
def restore_trash(req: TrashRestoreRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("delete", user, max_requests=60, window_seconds=3600)

    trash_keys = [k for k in dict.fromkeys(req.trash_keys) if parse_trash_key(k)]
    if not trash_keys:
        raise HTTPException(status_code=400, detail="No valid trash items selected")
    if len(trash_keys) > MAX_BATCH_MUTATE:
        raise HTTPException(status_code=400, detail=f"Maximum {MAX_BATCH_MUTATE} items at once")

    restored = []
    to_remove = []
    try:
        for tkey in trash_keys:
            parsed = parse_trash_key(tkey)
            if not parsed:
                continue
            _, orig_key = parsed
            dest_key = orig_key
            if object_exists(dest_key):
                folder, _ = split_key_path(orig_key)
                disp = extract_display_name(orig_key)
                new_leaf = f"{uuid.uuid4().hex[:8]}_{disp}"
                dest_key = f"{folder}/{new_leaf}" if folder else new_leaf

            s3.copy_object(
                Bucket=B2_BUCKET_NAME,
                CopySource={"Bucket": B2_BUCKET_NAME, "Key": tkey},
                Key=dest_key,
                MetadataDirective="COPY",
            )
            to_remove.append(tkey)
            restored.append(dest_key)

        if to_remove:
            delete_keys_in_chunks(to_remove)
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Restore failed")

    return {"status": "restored", "count": len(restored), "keys": restored}


@app.post("/api/trash/delete")
def delete_trash(req: TrashDeleteRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("delete", user, max_requests=60, window_seconds=3600)

    try:
        if req.empty_all:
            all_trash = []
            paginator = s3.get_paginator("list_objects_v2")
            for page in paginator.paginate(Bucket=B2_BUCKET_NAME, Prefix=TRASH_PREFIX):
                for obj in page.get("Contents", []):
                    all_trash.append(obj["Key"])
            if all_trash:
                delete_keys_in_chunks(all_trash)
            return {"status": "emptied", "count": len(all_trash)}

        trash_keys = [k for k in dict.fromkeys(req.trash_keys) if parse_trash_key(k)]
        if not trash_keys:
            raise HTTPException(status_code=400, detail="No valid trash items selected")
        if len(trash_keys) > MAX_BATCH_MUTATE:
            raise HTTPException(status_code=400, detail=f"Maximum {MAX_BATCH_MUTATE} items at once")
        delete_keys_in_chunks(trash_keys)
        return {"status": "deleted", "count": len(trash_keys)}
    except HTTPException:
        raise
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Permanent delete failed")


@app.post("/api/share")
def create_share_link(req: ShareRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("share", user, max_requests=60, window_seconds=3600)

    if req.expires_in not in SHARE_TTL_OPTIONS:
        raise HTTPException(status_code=400, detail="Invalid expiry duration")

    head_object_or_404(req.key)
    disp_name = extract_display_name(req.key)
    disposition = build_content_disposition(disp_name, inline=False)

    try:
        url = s3.generate_presigned_url(
            "get_object",
            Params={
                "Bucket": B2_BUCKET_NAME,
                "Key": req.key,
                "ResponseContentDisposition": disposition,
            },
            ExpiresIn=req.expires_in,
        )
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Failed to generate share link")

    return {
        "url": url,
        "expires_in": req.expires_in,
        "expires_at": int(time.time()) + req.expires_in,
        "filename": disp_name,
    }