import os

os.environ.setdefault("AWS_REQUEST_CHECKSUM_CALCULATION", "when_required")
os.environ.setdefault("AWS_RESPONSE_CHECKSUM_VALIDATION", "when_required")

from dotenv import load_dotenv

load_dotenv()

import hmac
import mimetypes
import re
import time
import uuid
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import List
from urllib.parse import quote

import boto3
import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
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
]
missing = [k for k in REQUIRED_ENV if not os.environ.get(k)]
if missing:
    raise RuntimeError(f"Missing required environment variables: {', '.join(missing)}")

APP_USERNAME = os.environ["APP_USERNAME"]
APP_PASSWORD_HASH = os.environ["APP_PASSWORD_HASH"]
JWT_SECRET = os.environ["JWT_SECRET"]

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
PRESIGN_EXPIRY_SECONDS = 300

BLOCKED_EXTENSIONS = {
    "exe", "bat", "cmd", "com", "msi", "dll", "scr", "vbs", "vbe",
    "jse", "wsf", "wsh", "ps1", "psm1", "jar", "app", "deb",
    "rpm", "dmg", "pkg", "run", "bin",
}

TEXT_EXTENSIONS = {
    "txt", "md", "markdown", "py", "js", "mjs", "cjs", "ts", "jsx", "tsx",
    "html", "htm", "xhtml", "svg", "css", "scss", "sass", "less",
    "json", "xml", "yaml", "yml", "toml", "ini", "cfg", "conf", "env",
    "csv", "log", "sh", "bash", "zsh", "fish", "sql", "go", "rs", "java",
    "c", "cpp", "cc", "cxx", "h", "hpp", "cs", "rb", "php", "swift",
    "kt", "dart", "r", "lua", "pl", "vim", "dockerfile", "makefile",
    "gitignore", "vue", "svelte",
}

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
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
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
            "connect-src 'self' https:; "
            "frame-src https: data: blob:;"
        )
        return response


app.add_middleware(SecurityHeadersMiddleware)

rate_limit_store = defaultdict(list)


def rate_limit(bucket: str, client_id: str, max_requests: int, window_seconds: int):
    key = f"{bucket}:{client_id}"
    now = time.time()
    attempts = [t for t in rate_limit_store[key] if now - t < window_seconds]
    rate_limit_store[key] = attempts
    if len(attempts) >= max_requests:
        raise HTTPException(status_code=429, detail="Rate limit exceeded. Try again later.")
    rate_limit_store[key].append(now)


class LoginRequest(BaseModel):
    username: str
    password: str


class UploadUrlRequest(BaseModel):
    filename: str
    size: int
    content_type: str = "application/octet-stream"


class RenameRequest(BaseModel):
    key: str
    new_name: str


class BulkDeleteRequest(BaseModel):
    keys: List[str]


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


def check_file_extension(filename: str):
    if "." not in filename:
        return
    ext = filename.rsplit(".", 1)[-1].lower()
    if ext in BLOCKED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"File type '.{ext}' is not allowed for security reasons.",
        )


def sanitize_filename(name: str) -> str:
    safe = os.path.basename(name).replace("/", "_").replace("\\", "_").replace("\x00", "").strip()
    if not safe:
        raise HTTPException(status_code=400, detail="Invalid file name")
    if len(safe) > 200:
        raise HTTPException(status_code=400, detail="File name too long")
    return safe


def extract_display_name(key: str) -> str:
    idx = key.find("_")
    return key[idx + 1:] if idx > 0 else key


def build_content_disposition(filename: str, inline: bool = False) -> str:
    mode = "inline" if inline else "attachment"
    ascii_name = "".join(
        c if 32 <= ord(c) < 127 and c not in '"\\' else "_" for c in filename
    ).strip() or "file"
    utf8_name = quote(filename, safe="")
    return f'{mode}; filename="{ascii_name}"; filename*=UTF-8\'\'{utf8_name}'


def head_object_or_404(key: str):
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


@app.get("/api/health")
def health():
    return {"status": "ok", "service": "GhostVault"}


@app.post("/api/login")
def login(req: LoginRequest, request: Request):
    client_ip = request.client.host if request.client else "unknown"
    rate_limit("login", client_ip, max_requests=5, window_seconds=900)

    if not hmac.compare_digest(req.username, APP_USERNAME):
        try:
            ph.verify(APP_PASSWORD_HASH, "dummy-password-for-timing")
        except Exception:
            pass
        raise HTTPException(status_code=401, detail="Invalid credentials")

    try:
        ph.verify(APP_PASSWORD_HASH, req.password)
    except VerifyMismatchError:
        raise HTTPException(status_code=401, detail="Invalid credentials")

    return {"token": create_token(req.username), "expires_in": JWT_EXPIRY_MINUTES * 60}


@app.get("/api/list-files")
def list_files(request: Request, user: str = Depends(verify_token)):
    rate_limit("list", user, max_requests=180, window_seconds=3600)

    files = []
    total_size = 0
    try:
        paginator = s3.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=B2_BUCKET_NAME):
            for obj in page.get("Contents", []):
                size = int(obj.get("Size", 0))
                total_size += size
                lm = obj.get("LastModified")
                lm_iso = lm.astimezone(timezone.utc).isoformat() if lm else ""
                files.append({
                    "key": obj["Key"],
                    "size": size,
                    "last_modified": lm_iso,
                })
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Failed to list files")

    files.sort(key=lambda x: x["last_modified"], reverse=True)
    return {"files": files, "total_size": total_size, "count": len(files)}


@app.post("/api/upload-url")
def create_upload_url(req: UploadUrlRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("upload", user, max_requests=60, window_seconds=3600)

    safe_name = sanitize_filename(req.filename or "unnamed")
    check_file_extension(safe_name)

    if req.size <= 0:
        raise HTTPException(status_code=400, detail="Empty file not allowed.")
    if req.size > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"File too large. Maximum {MAX_UPLOAD_BYTES // (1024 * 1024)} MB allowed.",
        )

    key = f"{uuid.uuid4().hex[:8]}_{safe_name}"
    guessed, _ = mimetypes.guess_type(safe_name)
    content_type = (req.content_type or "").strip() or guessed or "application/octet-stream"

    try:
        url = s3.generate_presigned_url(
            "put_object",
            Params={
                "Bucket": B2_BUCKET_NAME,
                "Key": key,
                "ContentType": content_type,
            },
            ExpiresIn=PRESIGN_EXPIRY_SECONDS,
        )
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Failed to generate upload URL")

    return {"url": url, "key": key, "content_type": content_type}


@app.get("/api/download/{key:path}")
def download_file(key: str, request: Request, user: str = Depends(verify_token)):
    rate_limit("download", user, max_requests=200, window_seconds=3600)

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


@app.get("/api/preview")
def preview_file(key: str, request: Request, user: str = Depends(verify_token)):
    rate_limit("preview", user, max_requests=200, window_seconds=3600)

    head = head_object_or_404(key)
    size = int(head.get("ContentLength", 0))
    content_type = resolve_content_type(key, head.get("ContentType", ""))

    disp_name = extract_display_name(key)
    ext = disp_name.rsplit(".", 1)[-1].lower() if "." in disp_name else ""

    text_mimes = (
        "text/",
        "application/json",
        "application/xml",
        "application/javascript",
        "application/xhtml+xml",
        "image/svg+xml",
    )
    is_text = ext in TEXT_EXTENSIONS or any(content_type.startswith(t) for t in text_mimes)

    if is_text:
        if size > MAX_TEXT_PREVIEW_BYTES:
            return {"type": "too_large", "content_type": content_type}
        try:
            obj = s3.get_object(Bucket=B2_BUCKET_NAME, Key=key)
            content = obj["Body"].read()
        except (ClientError, BotoCoreError):
            raise HTTPException(status_code=503, detail="Failed to fetch file")
        return {
            "type": "text",
            "content": content.decode("utf-8", errors="replace"),
            "content_type": content_type or "text/plain",
            "extension": ext,
        }

    disposition = build_content_disposition(disp_name, inline=True)
    try:
        url = s3.generate_presigned_url(
            "get_object",
            Params={
                "Bucket": B2_BUCKET_NAME,
                "Key": key,
                "ResponseContentDisposition": disposition,
                "ResponseContentType": content_type,
            },
            ExpiresIn=PRESIGN_EXPIRY_SECONDS,
        )
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Failed to generate preview URL")

    return {"type": "binary", "url": url, "content_type": content_type}


@app.post("/api/rename")
def rename_file(req: RenameRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("rename", user, max_requests=60, window_seconds=3600)

    head_object_or_404(req.key)

    safe_name = sanitize_filename(req.new_name)
    check_file_extension(safe_name)

    old_key = req.key
    idx = old_key.find("_")
    prefix = old_key[:idx] if idx > 0 else uuid.uuid4().hex[:8]
    new_key = f"{prefix}_{safe_name}"

    if new_key == old_key:
        return {"status": "unchanged", "key": old_key}

    if object_exists(new_key):
        raise HTTPException(status_code=409, detail="A file with that name already exists")

    try:
        s3.copy_object(
            Bucket=B2_BUCKET_NAME,
            CopySource={"Bucket": B2_BUCKET_NAME, "Key": old_key},
            Key=new_key,
        )
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Rename failed while copying file")

    try:
        s3.delete_object(Bucket=B2_BUCKET_NAME, Key=old_key)
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Copied file but failed to remove old entry")

    return {"status": "renamed", "key": new_key}


@app.delete("/api/delete-file")
def delete_file(key: str, request: Request, user: str = Depends(verify_token)):
    rate_limit("delete", user, max_requests=100, window_seconds=3600)

    head_object_or_404(key)
    try:
        s3.delete_object(Bucket=B2_BUCKET_NAME, Key=key)
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Delete failed")

    return {"status": "deleted"}


@app.post("/api/delete-bulk")
def delete_bulk(req: BulkDeleteRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("delete", user, max_requests=60, window_seconds=3600)

    keys = [k for k in dict.fromkeys(req.keys) if k]
    if not keys:
        raise HTTPException(status_code=400, detail="No files selected")
    if len(keys) > 100:
        raise HTTPException(status_code=400, detail="Too many files selected at once")

    try:
        s3.delete_objects(
            Bucket=B2_BUCKET_NAME,
            Delete={"Objects": [{"Key": k} for k in keys], "Quiet": True},
        )
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Bulk delete failed")

    return {"status": "deleted", "count": len(keys)}