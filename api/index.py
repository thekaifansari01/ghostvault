import os

os.environ.setdefault("AWS_REQUEST_CHECKSUM_CALCULATION", "when_required")
os.environ.setdefault("AWS_RESPONSE_CHECKSUM_VALIDATION", "when_required")

from dotenv import load_dotenv

load_dotenv()

import hashlib
import hmac
import html
import json
import mimetypes
import re
import secrets
import time
import uuid
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional, Tuple
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, quote
from urllib.request import Request as UrlRequest, urlopen

import boto3
import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerificationError, VerifyMismatchError
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response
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
MAX_UPLOAD_BYTES = 500 * 1024 * 1024
MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024
PARTIAL_TEXT_BYTES = 512 * 1024
SNIFF_BYTES = 8192
PRESIGN_EXPIRY_SECONDS = 300
SHARE_PRESIGN_EXPIRY_SECONDS = 300
PUBLIC_PRESIGN_EXPIRY_SECONDS = 180
SHARE_MAX_PASSWORD_ATTEMPTS = 10
MAX_BATCH_UPLOAD = 50
MAX_BATCH_DOWNLOAD = 100
MAX_BATCH_MUTATE = 100
SHARE_TTL_OPTIONS = {600, 3600, 86400, 604800}
B2_MAX_WORKERS = 10

AUTH_STATE_KEY = ".ghostvault_auth_state.json"
META_STATE_KEY = ".ghostvault_meta.json"
TRASH_PREFIX = ".trash/"
VERSIONS_PREFIX = ".versions/"
FOLDER_MARKER = ".gvkeep"
TRASH_RETENTION_SECONDS = 7 * 86400
MAX_VERSIONS_PER_FILE = 3
MAX_ACTIVITY_LOG = 50
MAX_TAGS_PER_FILE = 8

MAX_LOGIN_ATTEMPTS = 5
OTP_EXPIRY_SECONDS = 600
OTP_RESEND_COOLDOWN_SECONDS = 60
OTP_MAX_ATTEMPTS = 5

UUID_PREFIX_RE = re.compile(r"^[0-9a-f]{8}_(.+)$")
SHARE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{6,32}$")
TAG_SAFE_RE = re.compile(r"[^a-z0-9_-]+")
LINK_PREVIEW_BOT_RE = re.compile(
    r"(whatsapp|telegrambot|discordbot|twitterbot|facebookexternalhit|facebot|slackbot|linkedinbot|skypeuripreview|applebot|bingpreview|googlebot)",
    re.IGNORECASE,
)

NO_STORE_HEADERS = {
    "Cache-Control": "no-store, no-cache, must-revalidate",
    "Pragma": "no-cache",
    "CDN-Cache-Control": "no-store",
    "Vercel-CDN-Cache-Control": "no-store",
}

PUBLIC_CACHE_HEADERS = {
    **NO_STORE_HEADERS,
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
}

OFFICE_EMBED_EXTENSIONS = {"doc", "docx", "xls", "xlsx", "ppt", "pptx"}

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

SW_SCRIPT = """const SHELL_CACHE = 'gv-shell-v4';
const SHARE_CACHE = 'gv-share-v1';
const SHELL_ASSETS = ['/', '/style.css', '/assets/favicon.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_ASSETS).catch(() => {})),
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys
        .filter((k) => k !== SHELL_CACHE && k !== SHARE_CACHE)
        .map((k) => caches.delete(k)),
    )),
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  if (req.method === 'POST' && url.pathname === '/share-target') {
    event.respondWith((async () => {
      try {
        const formData = await req.formData();
        const title = String(formData.get('title') || '');
        const text = String(formData.get('text') || '');
        const sharedUrl = String(formData.get('url') || '');
        const files = formData.getAll('files').filter((f) => f && typeof f.arrayBuffer === 'function' && f.size > 0);
        const cache = await caches.open(SHARE_CACHE);
        const manifest = [];
        for (let i = 0; i < files.length; i++) {
          const file = files[i];
          const key = `/__shared_file_${Date.now()}_${i}`;
          await cache.put(key, new Response(file, {
            headers: { 'Content-Type': file.type || 'application/octet-stream' },
          }));
          manifest.push({ key, name: file.name || `shared_${i}`, type: file.type || 'application/octet-stream' });
        }
        await cache.put('/__shared_manifest', new Response(JSON.stringify({
          title,
          text,
          url: sharedUrl,
          files: manifest,
          ts: Date.now(),
        }), { headers: { 'Content-Type': 'application/json' } }));
      } catch (_) {}
      return Response.redirect('/?shared=1', 303);
    })());
    return;
  }

  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/s/') || url.pathname.startsWith('/p/') || url.pathname.startsWith('/e/')) return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok && (url.pathname === '/' || url.pathname.startsWith('/js/') || url.pathname.endsWith('.css') || url.pathname.startsWith('/assets/'))) {
          const clone = res.clone();
          caches.open(SHELL_CACHE).then((c) => c.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req).then((cached) => cached || (req.mode === 'navigate' ? caches.match('/') : Response.error()))),
  );
});
"""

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
        max_pool_connections=16,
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
        path = request.url.path
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Permissions-Policy"] = "geolocation=(), microphone=(), camera=()"

        if path.startswith("/p/"):
            response.headers["Content-Security-Policy"] = "frame-ancestors *;"
            return response

        if path.startswith("/e/"):
            response.headers["Content-Security-Policy"] = (
                "default-src 'self'; "
                "img-src 'self' https: data: blob:; "
                "media-src 'self' https: data: blob:; "
                "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
                "font-src 'self' https://fonts.gstatic.com; "
                "frame-src 'self' https: data: blob:; "
                "frame-ancestors *; "
                "object-src 'none'; "
                "base-uri 'self';"
            )
            return response

        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; "
            "img-src 'self' https: data: blob:; "
            "media-src 'self' https: data: blob:; "
            "script-src 'self' https://cdnjs.cloudflare.com; "
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
            "font-src 'self' https://fonts.gstatic.com; "
            "connect-src 'self' https: blob:; "
            "frame-src https: data: blob:; "
            "worker-src 'self' blob: https://cdnjs.cloudflare.com; "
            "child-src 'self' blob:; "
            "object-src 'none'; "
            "base-uri 'self'; "
            "form-action 'self';"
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


def build_public_base_url(request: Request) -> str:
    proto = (request.headers.get("x-forwarded-proto") or request.url.scheme or "https").split(",")[0].strip()
    host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc).split(",")[0].strip()
    return f"{proto}://{host}".rstrip("/")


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


def default_meta_state() -> dict:
    return {
        "pinned": [],
        "tags": {},
        "notes": {},
        "shares": {},
        "public_assets": {},
        "activity": [],
    }


def load_meta_state() -> dict:
    base = default_meta_state()
    try:
        obj = s3.get_object(Bucket=B2_BUCKET_NAME, Key=META_STATE_KEY)
        raw = obj["Body"].read().decode("utf-8", errors="replace")
        data = json.loads(raw)
        if isinstance(data, dict):
            if isinstance(data.get("pinned"), list):
                base["pinned"] = [str(k) for k in data["pinned"] if isinstance(k, str)]
            if isinstance(data.get("tags"), dict):
                base["tags"] = {
                    str(k): [str(t) for t in v if isinstance(t, str)]
                    for k, v in data["tags"].items()
                    if isinstance(v, list)
                }
            if isinstance(data.get("notes"), dict):
                base["notes"] = {
                    str(k): str(v)
                    for k, v in data["notes"].items()
                    if isinstance(v, str)
                }
            if isinstance(data.get("shares"), dict):
                base["shares"] = {
                    str(k): v
                    for k, v in data["shares"].items()
                    if isinstance(v, dict)
                }
            if isinstance(data.get("public_assets"), dict):
                base["public_assets"] = {
                    str(k): v
                    for k, v in data["public_assets"].items()
                    if isinstance(v, dict)
                }
            if isinstance(data.get("activity"), list):
                base["activity"] = [
                    item for item in data["activity"] if isinstance(item, dict)
                ][:MAX_ACTIVITY_LOG]
        return base
    except ClientError as exc:
        code = exc.response.get("Error", {}).get("Code", "")
        if code in ("404", "NoSuchKey", "NotFound"):
            return base
        raise HTTPException(status_code=503, detail="Metadata service error")
    except BotoCoreError:
        raise HTTPException(status_code=503, detail="Metadata service unreachable")
    except (ValueError, TypeError):
        return base


def save_meta_state(meta: dict):
    try:
        s3.put_object(
            Bucket=B2_BUCKET_NAME,
            Key=META_STATE_KEY,
            Body=json.dumps(meta).encode("utf-8"),
            ContentType="application/json",
        )
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Failed to update metadata")


def append_activity(meta: dict, action: str, target: str, detail: str = ""):
    entry = {
        "ts": int(time.time()),
        "action": action,
        "target": target[:200],
        "detail": detail[:200],
    }
    activity = meta.get("activity")
    if not isinstance(activity, list):
        activity = []
    activity.insert(0, entry)
    meta["activity"] = activity[:MAX_ACTIVITY_LOG]


def prune_expired_shares(meta: dict, now: Optional[int] = None) -> bool:
    ts = int(time.time()) if now is None else now
    shares = meta.get("shares", {})
    expired = [sid for sid, item in shares.items() if int(item.get("expires_at", 0)) <= ts]
    if not expired:
        return False
    for sid in expired:
        shares.pop(sid, None)
    return True


def serialize_shares(meta: dict, base_url: str, active_keys: Optional[set] = None) -> List[dict]:
    now = int(time.time())
    out = []
    for sid, item in meta.get("shares", {}).items():
        exp = int(item.get("expires_at", 0))
        if exp <= now:
            continue
        key = item.get("key", "")
        if active_keys is not None and key not in active_keys:
            continue
        out.append({
            "id": sid,
            "url": f"{base_url}/s/{sid}",
            "key": key,
            "filename": item.get("filename") or extract_display_name(key),
            "created_at": int(item.get("created_at", 0)),
            "expires_at": exp,
            "burn_after_read": bool(item.get("burn_after_read")),
            "has_password": bool(item.get("has_password")),
            "downloads": int(item.get("downloads", 0)),
        })
    out.sort(key=lambda x: x["created_at"], reverse=True)
    return out


def build_public_urls(base_url: str, asset_id: str, filename: str) -> Tuple[str, str]:
    safe_slug = quote(filename, safe="._-")
    direct_url = f"{base_url}/p/{asset_id}/{safe_slug}"
    embed_url = f"{base_url}/e/{asset_id}"
    return direct_url, embed_url


def serialize_public_assets(meta: dict, base_url: str, active_keys: Optional[set] = None) -> List[dict]:
    out = []
    for aid, item in meta.get("public_assets", {}).items():
        key = item.get("key", "")
        if not key or (active_keys is not None and key not in active_keys):
            continue
        filename = item.get("filename") or extract_display_name(key)
        if filename.lower().endswith(".gvenc"):
            continue
        ct = item.get("content_type") or guess_content_type_for_name(filename)
        direct_url, embed_url = build_public_urls(base_url, aid, filename)
        out.append({
            "id": aid,
            "key": key,
            "filename": filename,
            "content_type": ct,
            "created_at": int(item.get("created_at", 0)),
            "direct_url": direct_url,
            "embed_url": embed_url,
        })
    out.sort(key=lambda x: x["created_at"], reverse=True)
    return out


def remap_meta_keys(meta: dict, key_map: Dict[str, str]) -> bool:
    if not key_map:
        return False
    changed = False
    pinned = meta.get("pinned", [])
    new_pinned = []
    for k in pinned:
        nk = key_map.get(k, k)
        if nk != k:
            changed = True
        if nk not in new_pinned:
            new_pinned.append(nk)
    meta["pinned"] = new_pinned

    tags = meta.get("tags", {})
    for old_k, new_k in key_map.items():
        if old_k in tags:
            tags[new_k] = tags.pop(old_k)
            changed = True

    notes = meta.get("notes", {})
    for old_k, new_k in key_map.items():
        if old_k in notes:
            notes[new_k] = notes.pop(old_k)
            changed = True

    shares = meta.get("shares", {})
    for item in shares.values():
        old_k = item.get("key")
        if old_k in key_map:
            new_k = key_map[old_k]
            item["key"] = new_k
            item["filename"] = extract_display_name(new_k)
            changed = True

    public_assets = meta.get("public_assets", {})
    for item in public_assets.values():
        old_k = item.get("key")
        if old_k in key_map:
            new_k = key_map[old_k]
            new_name = extract_display_name(new_k)
            item["key"] = new_k
            item["filename"] = new_name
            item["content_type"] = guess_content_type_for_name(new_name)
            changed = True

    return changed


def clean_meta_on_trash(meta: dict, keys: set) -> bool:
    if not keys:
        return False
    changed = False
    pinned = meta.get("pinned", [])
    new_pinned = [k for k in pinned if k not in keys]
    if len(new_pinned) != len(pinned):
        meta["pinned"] = new_pinned
        changed = True

    shares = meta.get("shares", {})
    dead_shares = [sid for sid, item in shares.items() if item.get("key") in keys]
    for sid in dead_shares:
        shares.pop(sid, None)
        changed = True

    public_assets = meta.get("public_assets", {})
    dead_public = [aid for aid, item in public_assets.items() if item.get("key") in keys]
    for aid in dead_public:
        public_assets.pop(aid, None)
        changed = True

    return changed


def clean_meta_permanently(meta: dict, keys: set) -> bool:
    if not keys:
        return False
    changed = clean_meta_on_trash(meta, keys)
    tags = meta.get("tags", {})
    notes = meta.get("notes", {})
    for k in keys:
        if k in tags:
            tags.pop(k, None)
            changed = True
        if k in notes:
            notes.pop(k, None)
            changed = True
    return changed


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
    if key in (AUTH_STATE_KEY, META_STATE_KEY, ".trash", ".versions"):
        return True
    if key.startswith(TRASH_PREFIX) or key.startswith(VERSIONS_PREFIX):
        return True
    leaf = key.rsplit("/", 1)[-1]
    return leaf == FOLDER_MARKER


def is_valid_active_key(key: str) -> bool:
    return bool(key) and not is_protected_key(key) and ".." not in key.split("/") and "\x00" not in key


def ensure_active_file_key(key: str):
    if not is_valid_active_key(key):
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
        if not seg or seg in (".", "..", ".trash", ".versions", AUTH_STATE_KEY, META_STATE_KEY, FOLDER_MARKER):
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
    if not safe or safe in (".", "..", AUTH_STATE_KEY, META_STATE_KEY, FOLDER_MARKER, ".trash", ".versions"):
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


def get_object_head_or_none(key: str) -> Optional[dict]:
    try:
        return s3.head_object(Bucket=B2_BUCKET_NAME, Key=key)
    except ClientError as exc:
        code = exc.response.get("Error", {}).get("Code", "")
        if code in ("404", "NoSuchKey", "NotFound"):
            return None
        raise HTTPException(status_code=503, detail="Storage service error")
    except BotoCoreError:
        raise HTTPException(status_code=503, detail="Storage service unreachable")


def object_exists(key: str) -> bool:
    return get_object_head_or_none(key) is not None


def folder_has_display_name(folder: str, target_name: str, exclude_key: str = "") -> bool:
    prefix = f"{folder}/" if folder else ""
    target_lower = target_name.lower()
    paginator = s3.get_paginator("list_objects_v2")
    for page in paginator.paginate(Bucket=B2_BUCKET_NAME, Prefix=prefix, Delimiter="/"):
        for obj in page.get("Contents", []):
            k = obj["Key"]
            if k == exclude_key or is_protected_key(k):
                continue
            if extract_display_name(k).lower() == target_lower:
                return True
    return False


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
    unique = [k for k in dict.fromkeys(keys) if k and k not in (AUTH_STATE_KEY, META_STATE_KEY)]
    for i in range(0, len(unique), 1000):
        chunk = unique[i : i + 1000]
        s3.delete_objects(
            Bucket=B2_BUCKET_NAME,
            Delete={"Objects": [{"Key": k} for k in chunk], "Quiet": True},
        )


def parallel_copy_objects(tasks: List[Tuple[str, str, dict]]) -> Tuple[List[Tuple[str, str]], int]:
    if not tasks:
        return [], 0

    def _copy(item: Tuple[str, str, dict]):
        src_key, dst_key, extra = item
        params = {
            "Bucket": B2_BUCKET_NAME,
            "CopySource": {"Bucket": B2_BUCKET_NAME, "Key": src_key},
            "Key": dst_key,
            "MetadataDirective": "COPY",
        }
        if extra:
            params.update(extra)
        s3.copy_object(**params)
        return src_key, dst_key

    succeeded: List[Tuple[str, str]] = []
    failed = 0
    workers = min(B2_MAX_WORKERS, len(tasks))
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [pool.submit(_copy, t) for t in tasks]
        for fut in as_completed(futures):
            try:
                succeeded.append(fut.result())
            except (ClientError, BotoCoreError):
                failed += 1
    return succeeded, failed


def delete_versions_for_keys(orig_keys: List[str]):
    to_delete = []
    paginator = s3.get_paginator("list_objects_v2")
    for orig_key in dict.fromkeys(orig_keys):
        if not orig_key or orig_key.endswith(f"/{FOLDER_MARKER}"):
            continue
        prefix = f"{VERSIONS_PREFIX}{orig_key}/"
        try:
            for page in paginator.paginate(Bucket=B2_BUCKET_NAME, Prefix=prefix):
                for obj in page.get("Contents", []):
                    to_delete.append(obj["Key"])
        except (ClientError, BotoCoreError):
            continue
    if to_delete:
        try:
            delete_keys_in_chunks(to_delete)
        except (ClientError, BotoCoreError):
            pass


def move_versions_for_keys(key_map: Dict[str, str]):
    if not key_map:
        return
    tasks: List[Tuple[str, str, dict]] = []
    paginator = s3.get_paginator("list_objects_v2")
    for old_key, new_key in key_map.items():
        if not old_key or not new_key or old_key == new_key:
            continue
        if old_key.endswith(f"/{FOLDER_MARKER}") or new_key.endswith(f"/{FOLDER_MARKER}"):
            continue
        old_prefix = f"{VERSIONS_PREFIX}{old_key}/"
        new_prefix = f"{VERSIONS_PREFIX}{new_key}/"
        try:
            for page in paginator.paginate(Bucket=B2_BUCKET_NAME, Prefix=old_prefix):
                for obj in page.get("Contents", []):
                    src_vk = obj["Key"]
                    suffix = src_vk[len(old_prefix) :]
                    if not suffix:
                        continue
                    tasks.append((src_vk, f"{new_prefix}{suffix}", {}))
        except (ClientError, BotoCoreError):
            continue
    if not tasks:
        return
    succeeded, _ = parallel_copy_objects(tasks)
    if succeeded:
        try:
            delete_keys_in_chunks([src_k for src_k, _ in succeeded])
        except (ClientError, BotoCoreError):
            pass


def parse_trash_key(trash_key: str):
    if not trash_key or not trash_key.startswith(TRASH_PREFIX):
        return None
    rest = trash_key[len(TRASH_PREFIX) :]
    if "/" not in rest:
        return None
    ts_part, orig_key = rest.split("/", 1)
    if not ts_part.isdigit() or not orig_key or orig_key in (AUTH_STATE_KEY, META_STATE_KEY):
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


def format_bytes_human(size: Optional[int]) -> str:
    if size is None or size < 0:
        return ""
    if size < 1024:
        return f"{size} B"
    if size < 1024 * 1024:
        return f"{size / 1024:.1f} KB"
    if size < 1024 * 1024 * 1024:
        return f"{size / (1024 * 1024):.1f} MB"
    return f"{size / (1024 * 1024 * 1024):.2f} GB"


def format_time_remaining(expires_at: Optional[int]) -> str:
    if not expires_at:
        return ""
    rem = int(expires_at) - int(time.time())
    if rem <= 0:
        return ""
    if rem >= 86400:
        days = max(1, (rem + 86399) // 86400)
        return f"{days}d left"
    if rem >= 3600:
        hours = max(1, (rem + 3599) // 3600)
        return f"{hours}h left"
    mins = max(1, (rem + 59) // 60)
    return f"{mins}m left"


def get_file_visual(filename: str) -> Tuple[str, str, str]:
    ext = extract_extension(filename or "")
    label = ext.upper()[:8] if ext else "FILE"
    if ext in MEDIA_IMAGE_EXTENSIONS or ext == "svg":
        return "🖼️", "ico-pink", label
    if ext in MEDIA_VIDEO_EXTENSIONS:
        return "🎬", "ico-violet", label
    if ext in MEDIA_AUDIO_EXTENSIONS:
        return "🎵", "ico-cyan", label
    if ext == "pdf":
        return "📕", "ico-rose", label
    if ext in OFFICE_EMBED_EXTENSIONS:
        return "📊", "ico-blue", label
    if ext in ARCHIVE_PREVIEW_EXTENSIONS or ext in {"rar", "7z", "tar", "gz"}:
        return "📦", "ico-amber", label
    if ext in TEXT_EXTENSIONS:
        return "💻", "ico-emerald", label
    return "📄", "ico-neutral", label


def render_share_page(
    title: str,
    heading: str,
    message: str,
    form_action: Optional[str] = None,
    require_password: bool = False,
    button_label: str = "download file",
    error_text: str = "",
    badge_text: str = "",
    download_url: Optional[str] = None,
    auto_download: bool = False,
    filename: str = "",
    file_size: Optional[int] = None,
    expires_at: Optional[int] = None,
    tone: str = "default",
) -> str:
    safe_title = html.escape(title)
    safe_heading = html.escape(heading)
    safe_message = html.escape(message)
    safe_error = html.escape(error_text)
    safe_badge = html.escape(badge_text)

    tone_map = {
        "burn": "badge-burn",
        "lock": "badge-lock",
        "success": "badge-success",
        "danger": "badge-danger",
        "info": "badge-info",
    }
    badge_cls = tone_map.get(tone, "badge-info")
    badge_html = f'<div class="badge {badge_cls}">{safe_badge}</div>' if safe_badge else ""
    error_html = f'<div class="err" role="alert">{safe_error}</div>' if safe_error else ""
    refresh_html = ""
    action_html = ""
    file_tile_html = ""

    if filename:
        icon, ico_cls, ext_label = get_file_visual(filename)
        meta_parts = [ext_label]
        size_str = format_bytes_human(file_size)
        if size_str:
            meta_parts.append(size_str)
        rem_str = format_time_remaining(expires_at)
        if rem_str:
            meta_parts.append(rem_str)
        meta_html = '<span class="dot"></span>'.join(
            f"<span>{html.escape(p)}</span>" for p in meta_parts
        )
        file_tile_html = (
            '<div class="file-tile">'
            f'<div class="file-ico {ico_cls}">{icon}</div>'
            '<div class="file-meta-col">'
            f'<div class="file-title" title="{html.escape(filename, quote=True)}">{html.escape(filename)}</div>'
            f'<div class="file-sub">{meta_html}</div>'
            "</div>"
            "</div>"
        )
    elif tone == "danger":
        file_tile_html = '<div class="state-ico state-danger">✕</div>'

    if download_url:
        safe_url = html.escape(download_url, quote=True)
        if auto_download:
            refresh_html = f'<meta http-equiv="refresh" content="0; url={safe_url}">'
        action_html = (
            f'<a class="cta" href="{safe_url}" rel="noopener">'
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" width="16" height="16">'
            '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>'
            '<path d="m7 10 5 5 5-5"/><path d="M12 15V3"/></svg>'
            f'<span>{html.escape(button_label)}</span></a>'
        )
    elif form_action:
        pw_html = (
            '<div class="field">'
            '<label for="pw">link password</label>'
            '<input id="pw" type="password" name="password" placeholder="enter passphrase..." required autofocus autocomplete="off">'
            "</div>"
            if require_password
            else ""
        )
        action_html = (
            f'<form method="POST" action="{html.escape(form_action, quote=True)}">'
            f"{pw_html}"
            f'<button class="cta" type="submit"><span>{html.escape(button_label)}</span>'
            '<svg class="arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" width="16" height="16"><path d="M5 12h14M12 5l7 7-7 7"/></svg>'
            "</button></form>"
        )

    heading_html = f"<h1>{safe_heading}</h1>" if not filename else ""

    return (
        "<!DOCTYPE html><html lang='en'><head><meta charset='UTF-8'>"
        "<meta name='viewport' content='width=device-width,initial-scale=1,viewport-fit=cover'>"
        "<meta name='theme-color' content='#050509'>"
        f"{refresh_html}"
        f"<title>{safe_title} · GhostVault</title>"
        "<link rel='icon' type='image/png' href='/assets/favicon.png'>"
        "<link rel='preconnect' href='https://fonts.googleapis.com'>"
        "<link rel='preconnect' href='https://fonts.gstatic.com' crossorigin>"
        "<link href='https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap' rel='stylesheet'>"
        "<style>"
        "*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}"
        "html,body{height:100%}"
        "body{font-family:'Space Grotesk',-apple-system,BlinkMacSystemFont,sans-serif;background:#050509;color:#f5f5fa;min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:24px;overflow-x:hidden;-webkit-font-smoothing:antialiased;position:relative}"
        ".bg-grid{position:fixed;inset:0;z-index:-2;pointer-events:none;background-image:linear-gradient(rgba(255,255,255,.024) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.024) 1px,transparent 1px);background-size:52px 52px;mask-image:radial-gradient(ellipse 75% 65% at 50% 45%,#000 35%,transparent 100%);-webkit-mask-image:radial-gradient(ellipse 75% 65% at 50% 45%,#000 35%,transparent 100%)}"
        ".bg-aura{position:fixed;inset:0;z-index:-3;pointer-events:none;background:radial-gradient(ellipse 55% 40% at 15% 10%,rgba(168,85,247,.16),transparent 62%),radial-gradient(ellipse 50% 42% at 85% 90%,rgba(34,211,238,.12),transparent 62%)}"
        ".shell{width:100%;max-width:440px;display:flex;flex-direction:column;align-items:center;gap:16px;animation:fadeUp .42s cubic-bezier(.22,1,.36,1) both}"
        "@keyframes fadeUp{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:translateY(0)}}"
        ".card{width:100%;background:rgba(16,16,26,.78);backdrop-filter:blur(26px) saturate(160%);-webkit-backdrop-filter:blur(26px) saturate(160%);border:1px solid rgba(255,255,255,.08);border-radius:22px;padding:30px 26px 26px;position:relative;overflow:hidden;box-shadow:0 20px 50px rgba(0,0,0,.48)}"
        ".card::before{content:'';position:absolute;top:0;left:20px;right:20px;height:1px;background:linear-gradient(90deg,transparent,rgba(168,85,247,.6),rgba(34,211,238,.45),transparent)}"
        ".top-brand{display:flex;align-items:center;justify-content:center;gap:9px;margin-bottom:20px}"
        ".top-brand img{width:24px;height:24px;object-fit:contain}"
        ".top-brand span{font-size:14.5px;font-weight:700;letter-spacing:-.4px;background:linear-gradient(135deg,#c084fc,#ec4899 52%,#67e8f9);-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent}"
        ".badge-row{display:flex;justify-content:center;margin-bottom:16px}"
        ".badge{display:inline-flex;align-items:center;gap:6px;padding:5px 12px;border-radius:999px;font-size:11px;font-family:'JetBrains Mono',monospace;letter-spacing:.2px;border:1px solid transparent}"
        ".badge-burn{background:rgba(251,191,36,.12);border-color:rgba(251,191,36,.32);color:#fde68a}"
        ".badge-lock{background:rgba(168,85,247,.14);border-color:rgba(168,85,247,.34);color:#e9d5ff}"
        ".badge-success{background:rgba(34,211,170,.12);border-color:rgba(34,211,170,.34);color:#5eead4}"
        ".badge-danger{background:rgba(255,77,109,.12);border-color:rgba(255,77,109,.32);color:#fda4af}"
        ".badge-info{background:rgba(34,211,238,.12);border-color:rgba(34,211,238,.3);color:#a5f3fc}"
        ".file-tile{display:flex;align-items:center;gap:14px;padding:14px;border-radius:14px;background:rgba(255,255,255,.035);border:1px solid rgba(255,255,255,.07);margin-bottom:16px;text-align:left}"
        ".file-ico{width:46px;height:46px;border-radius:12px;display:flex;align-items:center;justify-content:center;font-size:22px;flex-shrink:0}"
        ".ico-pink{background:rgba(236,72,153,.16)}.ico-violet{background:rgba(168,85,247,.16)}.ico-cyan{background:rgba(34,211,238,.16)}.ico-rose{background:rgba(239,68,68,.16)}.ico-blue{background:rgba(59,130,246,.16)}.ico-amber{background:rgba(251,191,36,.16)}.ico-emerald{background:rgba(34,211,170,.16)}.ico-neutral{background:rgba(255,255,255,.07)}"
        ".file-meta-col{min-width:0;flex:1}"
        ".file-title{font-size:15px;font-weight:600;color:#f5f5fa;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-bottom:4px}"
        ".file-sub{display:flex;align-items:center;gap:7px;flex-wrap:wrap;font-size:11px;font-family:'JetBrains Mono',monospace;color:#9a9ab4}"
        ".dot{width:3px;height:3px;border-radius:50%;background:#6b6b84}"
        ".state-ico{width:52px;height:52px;border-radius:16px;margin:0 auto 16px;display:flex;align-items:center;justify-content:center;font-size:22px;font-weight:700}"
        ".state-danger{background:rgba(255,77,109,.12);border:1px solid rgba(255,77,109,.3);color:#fda4af}"
        "h1{font-size:19px;font-weight:700;letter-spacing:-.4px;text-align:center;margin-bottom:8px;word-break:break-word}"
        ".msg{font-size:13.5px;color:#9a9ab4;line-height:1.6;text-align:center;margin-bottom:20px;word-break:break-word}"
        "form{display:flex;flex-direction:column;gap:14px}"
        ".field{text-align:left}"
        ".field label{display:block;font-size:11px;font-family:'JetBrains Mono',monospace;color:#8e8ea8;letter-spacing:.8px;margin-bottom:7px}"
        "input{width:100%;padding:13px 15px;background:rgba(0,0,0,.44);border:1px solid rgba(255,255,255,.1);border-radius:11px;color:#f5f5fa;font-size:15px;font-family:inherit;outline:none;transition:border-color .2s,background .2s}"
        "input:focus{border-color:#a855f7;background:rgba(0,0,0,.62)}"
        "input::placeholder{color:#666680}"
        ".cta{width:100%;padding:14px 18px;border:none;border-radius:11px;background:linear-gradient(135deg,#a855f7 0%,#ec4899 52%,#22d3ee 100%);color:#fff;font-size:14.5px;font-weight:600;font-family:inherit;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;justify-content:center;gap:8px;position:relative;overflow:hidden;transition:transform .2s,opacity .2s}"
        ".cta::after{content:'';position:absolute;inset:0;background:linear-gradient(110deg,transparent 30%,rgba(255,255,255,.18) 50%,transparent 70%);transform:translateX(-100%);transition:transform .6s}"
        ".cta:hover::after{transform:translateX(100%)}"
        ".cta:hover{transform:translateY(-1px)}"
        ".cta:active{transform:scale(.985)}"
        ".cta .arrow{transition:transform .2s}"
        ".cta:hover .arrow{transform:translateX(3px)}"
        ".err{margin-top:14px;padding:10px 12px;border-radius:10px;background:rgba(255,77,109,.1);border:1px solid rgba(255,77,109,.28);color:#fda4af;font-size:12.5px;text-align:center}"
        ".foot{font-size:11.5px;font-family:'JetBrains Mono',monospace;color:#62627a;letter-spacing:.3px}"
        "@media (max-width:480px){body{padding:16px}.card{padding:24px 18px 20px;border-radius:18px}.file-tile{padding:12px}.file-ico{width:40px;height:40px;font-size:19px}}"
        "</style></head><body>"
        "<div class='bg-aura'></div><div class='bg-grid'></div>"
        "<main class='shell'><section class='card'>"
        "<div class='top-brand'><img src='/assets/favicon.png' alt=''><span>GhostVault</span></div>"
        f"{f'<div class=\"badge-row\">{badge_html}</div>' if badge_html else ''}"
        f"{file_tile_html}{heading_html}<p class='msg'>{safe_message}</p>{action_html}{error_html}"
        "</section><div class='foot'>private transfer · zero traces</div></main>"
        "</body></html>"
    )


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
    burn_after_read: bool = False
    password: str = ""


class PublicPublishRequest(BaseModel):
    key: str


class PinRequest(BaseModel):
    key: str
    pinned: bool


class TagsRequest(BaseModel):
    key: str
    tags: List[str]


class FileNoteRequest(BaseModel):
    key: str
    note: str = ""


class SnapshotRequest(BaseModel):
    key: str


class RestoreVersionRequest(BaseModel):
    key: str
    version_key: str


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


@app.get("/manifest.json")
def pwa_manifest():
    manifest = {
        "name": "GhostVault",
        "short_name": "GhostVault",
        "description": "Your files, your rules, zero traces.",
        "start_url": "/",
        "scope": "/",
        "display": "standalone",
        "background_color": "#050509",
        "theme_color": "#050509",
        "icons": [
            {"src": "/assets/favicon.png", "sizes": "192x192", "type": "image/png", "purpose": "any maskable"},
            {"src": "/assets/favicon.png", "sizes": "512x512", "type": "image/png", "purpose": "any maskable"},
        ],
        "share_target": {
            "action": "/share-target",
            "method": "POST",
            "enctype": "multipart/form-data",
            "params": {
                "title": "title",
                "text": "text",
                "url": "url",
                "files": [
                    {"name": "files", "accept": ["*/*"]},
                ],
            },
        },
    }
    return JSONResponse(
        content=manifest,
        media_type="application/manifest+json",
        headers={"Cache-Control": "public, max-age=3600"},
    )


@app.get("/sw.js")
def pwa_service_worker():
    return Response(
        content=SW_SCRIPT,
        media_type="application/javascript",
        headers={
            "Cache-Control": "no-cache, no-store, must-revalidate",
            "Service-Worker-Allowed": "/",
        },
    )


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
    expired_orig_keys = []
    total_size = 0
    trash_size = 0
    versions_size = 0
    now = int(time.time())

    try:
        paginator = s3.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=B2_BUCKET_NAME):
            for obj in page.get("Contents", []):
                key = obj["Key"]
                if key in (AUTH_STATE_KEY, META_STATE_KEY):
                    continue

                size = int(obj.get("Size", 0))
                lm = obj.get("LastModified")
                lm_iso = lm.astimezone(timezone.utc).isoformat() if lm else ""

                if key.startswith(VERSIONS_PREFIX):
                    versions_size += size
                    continue

                if key.startswith(TRASH_PREFIX):
                    parsed = parse_trash_key(key)
                    if not parsed:
                        continue
                    deleted_at, original_key = parsed
                    if now - deleted_at >= TRASH_RETENTION_SECONDS:
                        expired_trash_keys.append(key)
                        expired_orig_keys.append(original_key)
                        continue
                    is_folder_entry = original_key.endswith(f"/{FOLDER_MARKER}")
                    trash_size += size
                    trash.append({
                        "trash_key": key,
                        "original_key": original_key,
                        "is_folder": is_folder_entry,
                        "folder_path": original_key[: -(len(FOLDER_MARKER) + 1)] if is_folder_entry else "",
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
        delete_versions_for_keys(expired_orig_keys)

    meta = load_meta_state()
    meta_dirty = False
    if expired_orig_keys and clean_meta_permanently(meta, set(expired_orig_keys)):
        meta_dirty = True
    if prune_expired_shares(meta, now):
        meta_dirty = True
    if meta_dirty:
        try:
            save_meta_state(meta)
        except HTTPException:
            pass

    active_key_set = {f["key"] for f in files}
    base_url = build_public_base_url(request)

    files.sort(key=lambda x: x["last_modified"], reverse=True)
    trash.sort(key=lambda x: x["deleted_at"], reverse=True)

    return {
        "files": files,
        "folders": sorted(folders),
        "trash": trash,
        "total_size": total_size,
        "trash_size": trash_size,
        "versions_size": versions_size,
        "count": len(files),
        "trash_count": len(trash),
        "meta": {
            "pinned": [k for k in meta.get("pinned", []) if k in active_key_set],
            "tags": {k: v for k, v in meta.get("tags", {}).items() if k in active_key_set and v},
            "notes": {k: v for k, v in meta.get("notes", {}).items() if k in active_key_set and v},
            "shares": serialize_shares(meta, base_url, active_key_set),
            "public_assets": serialize_public_assets(meta, base_url, active_key_set),
            "activity": meta.get("activity", [])[:MAX_ACTIVITY_LOG],
        },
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
    head = head_object_or_404(req.key)

    if req.size <= 0:
        raise HTTPException(status_code=400, detail="Empty file not allowed.")
    if req.size > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"File too large. Maximum {MAX_UPLOAD_BYTES // (1024 * 1024)} MB allowed.",
        )

    disp_name = extract_display_name(req.key)
    if disp_name.lower().endswith(".gvenc"):
        content_type = "application/octet-stream"
    else:
        guessed = guess_content_type_for_name(disp_name, fallback="")
        if guessed and guessed != "application/octet-stream":
            content_type = guessed
        else:
            existing_ct = (head.get("ContentType") or "").strip()
            content_type = (req.content_type or "").strip() or existing_ct or "application/octet-stream"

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


@app.post("/api/file/snapshot")
def create_file_snapshot(req: SnapshotRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("upload", user, max_requests=120, window_seconds=3600)
    head_object_or_404(req.key)

    ts = int(time.time())
    prefix = f"{VERSIONS_PREFIX}{req.key}/"
    version_key = f"{prefix}{ts}"

    try:
        s3.copy_object(
            Bucket=B2_BUCKET_NAME,
            CopySource={"Bucket": B2_BUCKET_NAME, "Key": req.key},
            Key=version_key,
            MetadataDirective="COPY",
        )
        existing = []
        paginator = s3.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=B2_BUCKET_NAME, Prefix=prefix):
            for obj in page.get("Contents", []):
                existing.append(obj["Key"])

        existing.sort(reverse=True)
        if len(existing) > MAX_VERSIONS_PER_FILE:
            delete_keys_in_chunks(existing[MAX_VERSIONS_PER_FILE:])
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Failed to save file snapshot")

    return {"status": "saved", "version_key": version_key, "ts": ts}


@app.get("/api/file/versions")
def list_file_versions(key: str, request: Request, user: str = Depends(verify_token)):
    rate_limit("list", user, max_requests=180, window_seconds=3600)
    head_object_or_404(key)

    prefix = f"{VERSIONS_PREFIX}{key}/"
    versions = []
    try:
        paginator = s3.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=B2_BUCKET_NAME, Prefix=prefix):
            for obj in page.get("Contents", []):
                vk = obj["Key"]
                suffix = vk[len(prefix) :]
                if not suffix.isdigit():
                    continue
                lm = obj.get("LastModified")
                versions.append({
                    "version_key": vk,
                    "ts": int(suffix),
                    "size": int(obj.get("Size", 0)),
                    "last_modified": lm.astimezone(timezone.utc).isoformat() if lm else "",
                })
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Failed to list versions")

    versions.sort(key=lambda x: x["ts"], reverse=True)
    return {"versions": versions}


@app.post("/api/file/restore-version")
def restore_file_version(req: RestoreVersionRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("upload", user, max_requests=60, window_seconds=3600)
    head_object_or_404(req.key)

    expected_prefix = f"{VERSIONS_PREFIX}{req.key}/"
    if not req.version_key.startswith(expected_prefix) or not req.version_key[len(expected_prefix) :].isdigit():
        raise HTTPException(status_code=400, detail="Invalid version reference")

    if not object_exists(req.version_key):
        raise HTTPException(status_code=404, detail="Version not found")

    try:
        s3.copy_object(
            Bucket=B2_BUCKET_NAME,
            CopySource={"Bucket": B2_BUCKET_NAME, "Key": req.version_key},
            Key=req.key,
            MetadataDirective="COPY",
        )
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Failed to restore version")

    meta = load_meta_state()
    append_activity(meta, "restore_version", extract_display_name(req.key))
    save_meta_state(meta)

    return {"status": "restored", "key": req.key}


@app.post("/api/meta/pin")
def set_file_pin(req: PinRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("meta", user, max_requests=180, window_seconds=3600)
    head_object_or_404(req.key)

    meta = load_meta_state()
    pinned = meta.get("pinned", [])
    if req.pinned:
        if req.key not in pinned:
            pinned.insert(0, req.key)
    else:
        pinned = [k for k in pinned if k != req.key]
    meta["pinned"] = pinned
    append_activity(meta, "pin" if req.pinned else "unpin", extract_display_name(req.key))
    save_meta_state(meta)

    return {"status": "ok", "pinned": req.pinned}


@app.post("/api/meta/tags")
def set_file_tags(req: TagsRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("meta", user, max_requests=180, window_seconds=3600)
    head_object_or_404(req.key)

    clean_tags = []
    for raw in req.tags:
        tag = TAG_SAFE_RE.sub("", str(raw or "").strip().lower())[:24]
        if tag and tag not in clean_tags:
            clean_tags.append(tag)
        if len(clean_tags) >= MAX_TAGS_PER_FILE:
            break

    meta = load_meta_state()
    if clean_tags:
        meta["tags"][req.key] = clean_tags
    else:
        meta["tags"].pop(req.key, None)
    append_activity(meta, "tags", extract_display_name(req.key), ", ".join(clean_tags))
    save_meta_state(meta)

    return {"status": "ok", "tags": clean_tags}


@app.post("/api/meta/note")
def set_file_note(req: FileNoteRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("meta", user, max_requests=180, window_seconds=3600)
    head_object_or_404(req.key)

    note = (req.note or "").strip()[:500]
    meta = load_meta_state()
    if note:
        meta["notes"][req.key] = note
    else:
        meta["notes"].pop(req.key, None)
    save_meta_state(meta)

    return {"status": "ok", "note": note}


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

    keys = [k for k in dict.fromkeys(req.keys) if is_valid_active_key(k)]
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

    def presign_inline(ct_override: Optional[str] = None) -> str:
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

    meta = load_meta_state()
    append_activity(meta, "folder_create", folder)
    save_meta_state(meta)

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

        tasks = []
        for old_key in keys_to_move:
            suffix = old_key[len(old_prefix) :]
            new_key = f"{new_prefix}{suffix}"
            tasks.append((old_key, new_key, {}))

        succeeded, failed = parallel_copy_objects(tasks)
        if succeeded:
            delete_keys_in_chunks([old_k for old_k, _ in succeeded])
            key_map = {old_k: new_k for old_k, new_k in succeeded if not old_k.endswith(f"/{FOLDER_MARKER}")}
            move_versions_for_keys(key_map)
            meta = load_meta_state()
            remap_meta_keys(meta, key_map)
            append_activity(meta, "folder_rename", f"{old_path} -> {new_path}")
            save_meta_state(meta)

        if failed > 0:
            raise HTTPException(status_code=503, detail="Some files could not be renamed. Refresh and retry.")
    except HTTPException:
        raise
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Failed to rename folder")

    return {"status": "renamed", "path": new_path, "count": len(succeeded)}


@app.post("/api/folder/delete")
def delete_folder(req: FolderPathRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("delete", user, max_requests=60, window_seconds=3600)
    folder = sanitize_folder_path(req.path)
    if not folder:
        raise HTTPException(status_code=400, detail="Invalid folder path")

    prefix = f"{folder}/"
    ts = int(time.time())

    try:
        all_keys = []
        paginator = s3.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=B2_BUCKET_NAME, Prefix=prefix):
            for obj in page.get("Contents", []):
                all_keys.append(obj["Key"])

        if not all_keys:
            raise HTTPException(status_code=404, detail="Folder not found")

        file_keys = []
        marker_keys = []
        for key in all_keys:
            _, leaf = split_key_path(key)
            if leaf == FOLDER_MARKER:
                marker_keys.append(key)
            else:
                file_keys.append(key)

        if file_keys:
            empty_leaf_markers = []
            for mk in marker_keys:
                mk_folder = mk[: -(len(FOLDER_MARKER) + 1)]
                mk_prefix = f"{mk_folder}/"
                has_files = any(fk.startswith(mk_prefix) for fk in file_keys)
                has_child_marker = any(other != mk and other.startswith(mk_prefix) for other in marker_keys)
                if not has_files and not has_child_marker:
                    empty_leaf_markers.append(mk)

            keys_to_trash = file_keys + empty_leaf_markers
            tasks = [(k, f"{TRASH_PREFIX}{ts}/{k}", {}) for k in keys_to_trash]
            succeeded, failed = parallel_copy_objects(tasks)
            to_delete = [old_k for old_k, _ in succeeded]
            if failed == 0:
                to_delete.extend(marker_keys)
            if to_delete:
                delete_keys_in_chunks(to_delete)

            trashed_file_set = {old_k for old_k, _ in succeeded if not old_k.endswith(f"/{FOLDER_MARKER}")}
            meta = load_meta_state()
            clean_meta_on_trash(meta, trashed_file_set)
            append_activity(meta, "folder_trash", folder, f"{len(trashed_file_set)} files")
            save_meta_state(meta)

            if failed > 0:
                raise HTTPException(status_code=503, detail="Some files failed to move to trash. Refresh and retry.")

            return {"status": "trashed", "path": folder, "count": len(trashed_file_set), "empty_folder": False}

        leaf_markers = []
        for mk in marker_keys:
            mk_folder = mk[: -(len(FOLDER_MARKER) + 1)]
            mk_prefix = f"{mk_folder}/"
            if not any(other != mk and other.startswith(mk_prefix) for other in marker_keys):
                leaf_markers.append(mk)
        if not leaf_markers:
            leaf_markers = [marker_keys[0]]

        tasks = [(mk, f"{TRASH_PREFIX}{ts}/{mk}", {}) for mk in leaf_markers]
        succeeded, failed = parallel_copy_objects(tasks)
        if failed == 0:
            delete_keys_in_chunks(marker_keys)
        elif succeeded:
            delete_keys_in_chunks([old_k for old_k, _ in succeeded])
            raise HTTPException(status_code=503, detail="Some folders failed to move to trash. Refresh and retry.")

        meta = load_meta_state()
        append_activity(meta, "folder_trash", folder, "empty folder")
        save_meta_state(meta)

        return {"status": "trashed", "path": folder, "count": 0, "empty_folder": True}
    except HTTPException:
        raise
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Failed to delete folder")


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

    try:
        if folder_has_display_name(folder, safe_name, exclude_key=old_key):
            raise HTTPException(status_code=409, detail="A file with that name already exists in this folder")
    except HTTPException:
        raise
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Failed to validate file name")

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

    move_versions_for_keys({old_key: new_key})
    meta = load_meta_state()
    remap_meta_keys(meta, {old_key: new_key})
    append_activity(meta, "rename", f"{extract_display_name(old_key)} -> {safe_name}")
    save_meta_state(meta)

    return {"status": "renamed", "key": new_key}


@app.post("/api/move")
def move_files(req: MoveRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("rename", user, max_requests=60, window_seconds=3600)

    target = sanitize_folder_path(req.target_folder)
    keys = [k for k in dict.fromkeys(req.keys) if is_valid_active_key(k)]
    if not keys:
        raise HTTPException(status_code=400, detail="No files selected")
    if len(keys) > MAX_BATCH_MUTATE:
        raise HTTPException(status_code=400, detail=f"Maximum {MAX_BATCH_MUTATE} files at once")

    try:
        existing_in_target = set()
        target_prefix = f"{target}/" if target else ""
        paginator = s3.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=B2_BUCKET_NAME, Prefix=target_prefix, Delimiter="/"):
            for obj in page.get("Contents", []):
                existing_in_target.add(obj["Key"])

        tasks = []
        for old_key in keys:
            _, leaf = split_key_path(old_key)
            new_key = f"{target}/{leaf}" if target else leaf
            if new_key == old_key:
                continue
            if new_key in existing_in_target:
                disp = extract_display_name(old_key)
                new_leaf = f"{uuid.uuid4().hex[:8]}_{disp}"
                new_key = f"{target}/{new_leaf}" if target else new_leaf
            existing_in_target.add(new_key)
            tasks.append((old_key, new_key, {}))

        succeeded, failed = parallel_copy_objects(tasks)
        if succeeded:
            delete_keys_in_chunks([old_k for old_k, _ in succeeded])
            key_map = {old_k: new_k for old_k, new_k in succeeded}
            move_versions_for_keys(key_map)
            meta = load_meta_state()
            remap_meta_keys(meta, key_map)
            append_activity(meta, "move", f"{len(succeeded)} file(s)", target or "root")
            save_meta_state(meta)

        if failed > 0:
            raise HTTPException(status_code=503, detail="Some files failed to move. Refresh and retry.")
    except HTTPException:
        raise
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Move failed")

    moved = [{"from": old_k, "to": new_k} for old_k, new_k in succeeded]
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

    meta = load_meta_state()
    clean_meta_on_trash(meta, {key})
    append_activity(meta, "trash", extract_display_name(key))
    save_meta_state(meta)

    return {"status": "trashed", "trash_key": trash_key}


@app.post("/api/delete-bulk")
def delete_bulk(req: BulkDeleteRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("delete", user, max_requests=60, window_seconds=3600)

    keys = [k for k in dict.fromkeys(req.keys) if is_valid_active_key(k)]
    if not keys:
        raise HTTPException(status_code=400, detail="No files selected")
    if len(keys) > MAX_BATCH_MUTATE:
        raise HTTPException(status_code=400, detail=f"Too many files selected at once (max {MAX_BATCH_MUTATE})")

    ts = int(time.time())
    try:
        tasks = [(key, f"{TRASH_PREFIX}{ts}/{key}", {}) for key in keys]
        succeeded, failed = parallel_copy_objects(tasks)
        trashed_keys = [old_k for old_k, _ in succeeded]
        if trashed_keys:
            delete_keys_in_chunks(trashed_keys)
            meta = load_meta_state()
            clean_meta_on_trash(meta, set(trashed_keys))
            append_activity(meta, "trash_bulk", f"{len(trashed_keys)} file(s)")
            save_meta_state(meta)

        if failed > 0:
            raise HTTPException(status_code=503, detail="Some files failed to move to trash. Refresh and retry.")
    except HTTPException:
        raise
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Bulk trash failed")

    return {"status": "trashed", "count": len(trashed_keys)}


@app.post("/api/trash/restore")
def restore_trash(req: TrashRestoreRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("delete", user, max_requests=60, window_seconds=3600)

    trash_keys = [k for k in dict.fromkeys(req.trash_keys) if parse_trash_key(k)]
    if not trash_keys:
        raise HTTPException(status_code=400, detail="No valid trash items selected")
    if len(trash_keys) > MAX_BATCH_MUTATE:
        raise HTTPException(status_code=400, detail=f"Maximum {MAX_BATCH_MUTATE} items at once")

    try:
        tasks = []
        tkey_to_orig: Dict[str, str] = {}
        for tkey in trash_keys:
            parsed = parse_trash_key(tkey)
            if not parsed:
                continue
            _, orig_key = parsed
            tkey_to_orig[tkey] = orig_key
            if orig_key.endswith(f"/{FOLDER_MARKER}"):
                dest_key = orig_key
            else:
                dest_key = orig_key
                if object_exists(dest_key):
                    folder, _ = split_key_path(orig_key)
                    disp = extract_display_name(orig_key)
                    new_leaf = f"{uuid.uuid4().hex[:8]}_{disp}"
                    dest_key = f"{folder}/{new_leaf}" if folder else new_leaf
            tasks.append((tkey, dest_key, {}))

        succeeded, failed = parallel_copy_objects(tasks)
        if succeeded:
            delete_keys_in_chunks([tk for tk, _ in succeeded])
            remapped = {}
            for tk, dest_k in succeeded:
                orig_k = tkey_to_orig.get(tk, "")
                if orig_k and dest_k != orig_k and not orig_k.endswith(f"/{FOLDER_MARKER}"):
                    remapped[orig_k] = dest_k
            if remapped:
                move_versions_for_keys(remapped)
            meta = load_meta_state()
            if remapped:
                remap_meta_keys(meta, remapped)
            append_activity(meta, "restore", f"{len(succeeded)} item(s)")
            save_meta_state(meta)

        if failed > 0:
            raise HTTPException(status_code=503, detail="Some items failed to restore. Refresh and retry.")
    except HTTPException:
        raise
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Restore failed")

    restored = [dest_k for _, dest_k in succeeded]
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
                orig_keys = []
                for tk in all_trash:
                    parsed = parse_trash_key(tk)
                    if parsed:
                        orig_keys.append(parsed[1])
                delete_versions_for_keys(orig_keys)
                meta = load_meta_state()
                clean_meta_permanently(meta, set(orig_keys))
                append_activity(meta, "empty_trash", f"{len(all_trash)} item(s)")
                save_meta_state(meta)
            return {"status": "emptied", "count": len(all_trash)}

        trash_keys = [k for k in dict.fromkeys(req.trash_keys) if parse_trash_key(k)]
        if not trash_keys:
            raise HTTPException(status_code=400, detail="No valid trash items selected")
        if len(trash_keys) > MAX_BATCH_MUTATE:
            raise HTTPException(status_code=400, detail=f"Maximum {MAX_BATCH_MUTATE} items at once")
        delete_keys_in_chunks(trash_keys)

        orig_keys = []
        for tk in trash_keys:
            parsed = parse_trash_key(tk)
            if parsed:
                orig_keys.append(parsed[1])
        delete_versions_for_keys(orig_keys)
        meta = load_meta_state()
        clean_meta_permanently(meta, set(orig_keys))
        append_activity(meta, "purge", f"{len(trash_keys)} item(s)")
        save_meta_state(meta)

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

    head = head_object_or_404(req.key)
    disp_name = extract_display_name(req.key)
    file_size = int(head.get("ContentLength", 0))
    raw_password = (req.password or "").strip()
    if raw_password and len(raw_password) > 100:
        raise HTTPException(status_code=400, detail="Link password too long")

    now = int(time.time())
    expires_at = now + req.expires_in
    share_id = secrets.token_urlsafe(7)
    pass_hash = ph.hash(raw_password) if raw_password else ""

    meta = load_meta_state()
    prune_expired_shares(meta, now)
    while share_id in meta["shares"]:
        share_id = secrets.token_urlsafe(7)

    meta["shares"][share_id] = {
        "key": req.key,
        "filename": disp_name,
        "size": file_size,
        "created_at": now,
        "expires_at": expires_at,
        "burn_after_read": bool(req.burn_after_read),
        "has_password": bool(raw_password),
        "pass_hash": pass_hash,
        "failed_attempts": 0,
        "downloads": 0,
    }
    append_activity(meta, "share", disp_name, "burn" if req.burn_after_read else "")
    save_meta_state(meta)

    base_url = build_public_base_url(request)
    return {
        "id": share_id,
        "url": f"{base_url}/s/{share_id}",
        "expires_in": req.expires_in,
        "expires_at": expires_at,
        "filename": disp_name,
        "burn_after_read": bool(req.burn_after_read),
        "has_password": bool(raw_password),
    }


@app.get("/api/shares")
def list_shares(request: Request, user: str = Depends(verify_token)):
    rate_limit("share", user, max_requests=120, window_seconds=3600)
    meta = load_meta_state()
    if prune_expired_shares(meta):
        save_meta_state(meta)
    base_url = build_public_base_url(request)
    return {"shares": serialize_shares(meta, base_url)}


@app.delete("/api/share/{share_id}")
def revoke_share_link(share_id: str, request: Request, user: str = Depends(verify_token)):
    rate_limit("share", user, max_requests=120, window_seconds=3600)
    if not SHARE_ID_RE.fullmatch(share_id or ""):
        raise HTTPException(status_code=404, detail="Share link not found")

    meta = load_meta_state()
    removed = meta["shares"].pop(share_id, None)
    if not removed:
        raise HTTPException(status_code=404, detail="Share link not found")

    append_activity(meta, "revoke_share", removed.get("filename") or share_id)
    save_meta_state(meta)
    return {"status": "revoked", "id": share_id}


def build_share_download_url(key: str, filename: str) -> str:
    disposition = build_content_disposition(filename, inline=False)
    try:
        return s3.generate_presigned_url(
            "get_object",
            Params={
                "Bucket": B2_BUCKET_NAME,
                "Key": key,
                "ResponseContentDisposition": disposition,
            },
            ExpiresIn=SHARE_PRESIGN_EXPIRY_SECONDS,
        )
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Failed to prepare download")


@app.head("/s/{share_id}")
def access_share_head(share_id: str, request: Request):
    client_ip = get_client_ip(request)
    rate_limit("public_share_get", client_ip, max_requests=40, window_seconds=300)
    if not SHARE_ID_RE.fullmatch(share_id or ""):
        return Response(status_code=404, headers=NO_STORE_HEADERS)
    meta = load_meta_state()
    item = meta["shares"].get(share_id)
    now = int(time.time())
    if not item or int(item.get("expires_at", 0)) <= now:
        return Response(status_code=410, headers=NO_STORE_HEADERS)
    return Response(status_code=200, headers=NO_STORE_HEADERS)


@app.get("/s/{share_id}")
def access_share_get(share_id: str, request: Request):
    client_ip = get_client_ip(request)
    rate_limit("public_share_get", client_ip, max_requests=40, window_seconds=300)

    if not SHARE_ID_RE.fullmatch(share_id or ""):
        return HTMLResponse(
            render_share_page(
                "Link Not Found",
                "link unavailable",
                "This Ghost Link is invalid or has already expired.",
                badge_text="404 · not found",
                tone="danger",
            ),
            status_code=404,
            headers=NO_STORE_HEADERS,
        )

    meta = load_meta_state()
    item = meta["shares"].get(share_id)
    now = int(time.time())
    if not item or int(item.get("expires_at", 0)) <= now:
        if item:
            meta["shares"].pop(share_id, None)
            try:
                save_meta_state(meta)
            except HTTPException:
                pass
        return HTMLResponse(
            render_share_page(
                "Link Expired",
                "ghost link expired",
                "This link has expired, was revoked, or has already been burned.",
                badge_text="link expired",
                tone="danger",
            ),
            status_code=410,
            headers=NO_STORE_HEADERS,
        )

    key = item.get("key", "")
    filename = item.get("filename") or extract_display_name(key)
    file_size = item.get("size")
    expires_at = item.get("expires_at")
    has_pw = bool(item.get("has_password"))
    burn = bool(item.get("burn_after_read"))

    ua = request.headers.get("user-agent", "")
    if LINK_PREVIEW_BOT_RE.search(ua):
        return HTMLResponse(
            render_share_page(
                title=filename,
                heading=filename,
                message="Open this Ghost Link in your browser to download the file.",
                badge_text="secure ghost link",
                filename=filename,
                file_size=file_size,
                expires_at=expires_at,
                tone="info",
            ),
            status_code=200,
            headers=NO_STORE_HEADERS,
        )

    if has_pw or burn:
        badge = "one-time link · burns after download" if burn else "password protected"
        msg = (
            "Enter the passphrase below to unlock and start your download."
            if has_pw
            else "Click below to download. This link self-destructs immediately after."
        )
        return HTMLResponse(
            render_share_page(
                title=filename,
                heading=filename,
                message=msg,
                form_action=f"/s/{share_id}",
                require_password=has_pw,
                button_label="unlock & download" if has_pw else "download now",
                badge_text=badge,
                filename=filename,
                file_size=file_size,
                expires_at=expires_at,
                tone="burn" if burn else "lock",
            ),
            status_code=200,
            headers=NO_STORE_HEADERS,
        )

    if not object_exists(key):
        meta["shares"].pop(share_id, None)
        try:
            save_meta_state(meta)
        except HTTPException:
            pass
        return HTMLResponse(
            render_share_page(
                "File Removed",
                "file no longer available",
                "The file behind this link was removed by the owner.",
                badge_text="removed",
                tone="danger",
            ),
            status_code=410,
            headers=NO_STORE_HEADERS,
        )

    url = build_share_download_url(key, filename)
    item["downloads"] = int(item.get("downloads", 0)) + 1
    try:
        save_meta_state(meta)
    except HTTPException:
        pass
    return RedirectResponse(url=url, status_code=302, headers=NO_STORE_HEADERS)


@app.post("/s/{share_id}")
async def access_share_post(share_id: str, request: Request):
    client_ip = get_client_ip(request)
    rate_limit("public_share_post", client_ip, max_requests=25, window_seconds=300)

    if not SHARE_ID_RE.fullmatch(share_id or ""):
        return HTMLResponse(
            render_share_page(
                "Link Not Found",
                "link unavailable",
                "This Ghost Link is invalid or has already expired.",
                badge_text="404 · not found",
                tone="danger",
            ),
            status_code=404,
            headers=NO_STORE_HEADERS,
        )

    raw_body = (await request.body()).decode("utf-8", errors="replace")
    parsed_form = parse_qs(raw_body)
    submitted_pw = (parsed_form.get("password", [""])[0] or "").strip()

    meta = load_meta_state()
    item = meta["shares"].get(share_id)
    now = int(time.time())
    if not item or int(item.get("expires_at", 0)) <= now:
        if item:
            meta["shares"].pop(share_id, None)
            try:
                save_meta_state(meta)
            except HTTPException:
                pass
        return HTMLResponse(
            render_share_page(
                "Link Expired",
                "ghost link expired",
                "This link has expired, was revoked, or has already been burned.",
                badge_text="link expired",
                tone="danger",
            ),
            status_code=410,
            headers=NO_STORE_HEADERS,
        )

    key = item.get("key", "")
    filename = item.get("filename") or extract_display_name(key)
    file_size = item.get("size")
    expires_at = item.get("expires_at")
    has_pw = bool(item.get("has_password"))
    burn = bool(item.get("burn_after_read"))

    if has_pw:
        failed_pw = int(item.get("failed_attempts", 0))
        if failed_pw >= SHARE_MAX_PASSWORD_ATTEMPTS:
            meta["shares"].pop(share_id, None)
            try:
                save_meta_state(meta)
            except HTTPException:
                pass
            return HTMLResponse(
                render_share_page(
                    "Link Locked",
                    "ghost link locked",
                    "This link was disabled after too many incorrect password attempts.",
                    badge_text="locked",
                    tone="danger",
                ),
                status_code=410,
                headers=NO_STORE_HEADERS,
            )

        valid_pw = False
        pass_hash = item.get("pass_hash", "")
        if pass_hash and submitted_pw:
            try:
                valid_pw = bool(ph.verify(pass_hash, submitted_pw))
            except (VerifyMismatchError, VerificationError):
                valid_pw = False
        if not valid_pw:
            failed_pw += 1
            if failed_pw >= SHARE_MAX_PASSWORD_ATTEMPTS:
                meta["shares"].pop(share_id, None)
                try:
                    save_meta_state(meta)
                except HTTPException:
                    pass
                return HTMLResponse(
                    render_share_page(
                        "Link Locked",
                        "ghost link locked",
                        "This link was disabled after too many incorrect password attempts.",
                        badge_text="locked",
                        tone="danger",
                    ),
                    status_code=410,
                    headers=NO_STORE_HEADERS,
                )
            item["failed_attempts"] = failed_pw
            try:
                save_meta_state(meta)
            except HTTPException:
                pass
            remaining = SHARE_MAX_PASSWORD_ATTEMPTS - failed_pw
            badge = "one-time link · burns after download" if burn else "password protected"
            return HTMLResponse(
                render_share_page(
                    title=filename,
                    heading=filename,
                    message="Enter the passphrase below to unlock and start your download.",
                    form_action=f"/s/{share_id}",
                    require_password=True,
                    button_label="unlock & download",
                    error_text=f"Incorrect password ({remaining} attempts left).",
                    badge_text=badge,
                    filename=filename,
                    file_size=file_size,
                    expires_at=expires_at,
                    tone="burn" if burn else "lock",
                ),
                status_code=401,
                headers=NO_STORE_HEADERS,
            )

    head = get_object_head_or_none(key)
    if not head:
        meta["shares"].pop(share_id, None)
        try:
            save_meta_state(meta)
        except HTTPException:
            pass
        return HTMLResponse(
            render_share_page(
                "File Removed",
                "file no longer available",
                "The file behind this link was removed by the owner.",
                badge_text="removed",
                tone="danger",
            ),
            status_code=410,
            headers=NO_STORE_HEADERS,
        )

    live_size = int(head.get("ContentLength", 0))
    url = build_share_download_url(key, filename)
    if burn:
        meta["shares"].pop(share_id, None)
    else:
        item["downloads"] = int(item.get("downloads", 0)) + 1
        item["failed_attempts"] = 0
    try:
        save_meta_state(meta)
    except HTTPException:
        pass

    msg = (
        "Your download is starting automatically. This link has been burned, and the fallback button below stays valid for 5 minutes."
        if burn
        else "Your download is starting automatically. If it did not begin, use the button below within 5 minutes."
    )
    return HTMLResponse(
        render_share_page(
            title=filename,
            heading=filename,
            message=msg,
            button_label="download file now",
            badge_text="link burned · download ready" if burn else "download ready",
            download_url=url,
            auto_download=True,
            filename=filename,
            file_size=live_size,
            expires_at=None,
            tone="success",
        ),
        status_code=200,
        headers=NO_STORE_HEADERS,
    )


def render_embed_page(
    filename: str,
    content_type: str,
    direct_url: str,
    not_found: bool = False,
    file_size: Optional[int] = None,
    text_preview: Optional[str] = None,
    text_truncated: bool = False,
) -> str:
    safe_name = html.escape(filename or "Asset")
    safe_url = html.escape(direct_url or "", quote=True)
    font_links = (
        "<link rel='preconnect' href='https://fonts.googleapis.com'>"
        "<link rel='preconnect' href='https://fonts.gstatic.com' crossorigin>"
        "<link href='https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap' rel='stylesheet'>"
    )

    if not_found:
        return (
            "<!DOCTYPE html><html lang='en'><head><meta charset='UTF-8'>"
            "<meta name='viewport' content='width=device-width,initial-scale=1'>"
            "<title>Unavailable</title>"
            f"{font_links}"
            "<style>"
            "*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}"
            "body{font-family:'Space Grotesk',-apple-system,BlinkMacSystemFont,sans-serif;background:#050509;color:#f5f5fa;min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:20px;background-image:radial-gradient(ellipse 60% 45% at 50% 0%,rgba(168,85,247,.12),transparent 65%)}"
            ".card{max-width:380px;width:100%;background:rgba(16,16,26,.82);backdrop-filter:blur(22px);border:1px solid rgba(255,255,255,.08);border-radius:20px;padding:30px 24px;text-align:center;position:relative;overflow:hidden}"
            ".card::before{content:'';position:absolute;top:0;left:24px;right:24px;height:1px;background:linear-gradient(90deg,transparent,rgba(255,77,109,.55),transparent)}"
            ".ico{width:46px;height:46px;border-radius:14px;margin:0 auto 14px;display:flex;align-items:center;justify-content:center;background:rgba(255,77,109,.12);border:1px solid rgba(255,77,109,.28);color:#fda4af;font-size:18px;font-weight:700}"
            "h1{font-size:17px;font-weight:700;letter-spacing:-.3px;margin-bottom:8px}"
            "p{font-size:13px;color:#9a9ab4;line-height:1.6}"
            "</style></head><body>"
            "<div class='card'><div class='ico'>✕</div><h1>asset unavailable</h1>"
            "<p>this public link was unpublished or the file was removed.</p></div>"
            "</body></html>"
        )

    ext = extract_extension(filename)
    ct = (content_type or "").split(";")[0].strip().lower()
    icon, ico_cls, ext_label = get_file_visual(filename)
    size_str = format_bytes_human(file_size)

    is_image = ext in MEDIA_IMAGE_EXTENSIONS or ext == "svg" or ct.startswith("image/")
    is_video = ext in MEDIA_VIDEO_EXTENSIONS or ct.startswith("video/")
    is_audio = ext in MEDIA_AUDIO_EXTENSIONS or ct.startswith("audio/")
    is_pdf = ext == "pdf" or ct == "application/pdf"
    is_office = ext in OFFICE_EMBED_EXTENSIONS

    chips_html = f'<span class="chip">{html.escape(ext_label)}</span>'
    if size_str:
        chips_html += f'<span class="chip chip-dim">{html.escape(size_str)}</span>'

    hud_html = (
        '<header class="hud">'
        '<div class="hud-left">'
        f'<span class="hud-ico {ico_cls}">{icon}</span>'
        f'<span class="hud-name" title="{safe_name}">{safe_name}</span>'
        f'<div class="hud-chips">{chips_html}</div>'
        "</div>"
        f'<a class="hud-open" href="{safe_url}" target="_blank" rel="noopener"><span>open</span>'
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" width="13" height="13"><path d="M7 17 17 7M7 7h10v10"/></svg>'
        "</a></header>"
    )

    if is_image:
        stage_cls = "stage center studio-grid"
        img_wrap_cls = "img-frame checker" if ext in {"svg", "png", "webp", "gif", "ico"} else "img-frame"
        stage = f'<main class="{stage_cls}"><div class="{img_wrap_cls}"><img class="media-img" src="{safe_url}" alt="{safe_name}"></div></main>'
    elif is_video:
        stage = f'<main class="stage center theater"><video class="media-video" src="{safe_url}" controls playsinline preload="metadata"></video></main>'
    elif is_audio:
        stage = (
            '<main class="stage center studio-grid">'
            '<div class="media-card">'
            f'<div class="art-tile {ico_cls}"><span>{icon}</span></div>'
            f'<div class="card-name" title="{safe_name}">{safe_name}</div>'
            f'<div class="card-chips">{chips_html}</div>'
            f'<audio class="media-audio" src="{safe_url}" controls preload="metadata"></audio>'
            "</div></main>"
        )
    elif is_pdf:
        stage = f'<main class="stage frame-stage"><iframe class="media-frame" src="{safe_url}" title="{safe_name}"></iframe></main>'
    elif is_office:
        office_src = f"https://view.officeapps.live.com/op/embed.aspx?src={quote(direct_url, safe='')}"
        stage = f'<main class="stage frame-stage"><iframe class="media-frame" src="{html.escape(office_src, quote=True)}" title="{safe_name}" allowfullscreen></iframe></main>'
    elif text_preview is not None:
        notice_html = (
            '<div class="code-notice">showing first 512 KB · click open for full file</div>'
            if text_truncated
            else ""
        )
        stage = (
            '<main class="stage code-stage">'
            '<div class="code-shell">'
            f"{notice_html}"
            f'<pre class="code-pre"><code>{html.escape(text_preview)}</code></pre>'
            "</div></main>"
        )
    else:
        stage = (
            '<main class="stage center studio-grid">'
            '<div class="media-card">'
            f'<div class="art-tile {ico_cls}"><span>{icon}</span></div>'
            f'<div class="card-name" title="{safe_name}">{safe_name}</div>'
            f'<div class="card-chips">{chips_html}</div>'
            f'<a class="open-cta" href="{safe_url}" target="_blank" rel="noopener">open / download</a>'
            "</div></main>"
        )

    return (
        "<!DOCTYPE html><html lang='en'><head><meta charset='UTF-8'>"
        "<meta name='viewport' content='width=device-width,initial-scale=1,viewport-fit=cover'>"
        "<meta name='theme-color' content='#050509'>"
        f"<title>{safe_name}</title>"
        f"{font_links}"
        "<style>"
        "*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}"
        "html,body{width:100%;height:100%;background:#050509;color:#f5f5fa;font-family:'Space Grotesk',-apple-system,BlinkMacSystemFont,sans-serif;overflow:hidden;-webkit-font-smoothing:antialiased}"
        "body{display:flex;flex-direction:column}"
        ".hud{height:48px;flex-shrink:0;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:0 14px;background:rgba(12,12,20,.88);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);border-bottom:1px solid rgba(255,255,255,.07);position:relative;z-index:10}"
        ".hud::after{content:'';position:absolute;bottom:-1px;left:0;right:0;height:1px;background:linear-gradient(90deg,transparent,rgba(168,85,247,.32),rgba(34,211,238,.25),transparent);pointer-events:none}"
        ".hud-left{display:flex;align-items:center;gap:9px;min-width:0;flex:1}"
        ".hud-ico{width:28px;height:28px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;font-size:14px;flex-shrink:0}"
        ".ico-pink{background:rgba(236,72,153,.16)}.ico-violet{background:rgba(168,85,247,.16)}.ico-cyan{background:rgba(34,211,238,.16)}.ico-rose{background:rgba(239,68,68,.16)}.ico-blue{background:rgba(59,130,246,.16)}.ico-amber{background:rgba(251,191,36,.16)}.ico-emerald{background:rgba(34,211,170,.16)}.ico-neutral{background:rgba(255,255,255,.07)}"
        ".hud-name{font-size:13px;font-weight:600;color:#f2f2fa;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}"
        ".hud-chips,.card-chips{display:flex;align-items:center;gap:6px;flex-shrink:0}"
        ".chip{font-size:10px;font-family:'JetBrains Mono',monospace;padding:2px 7px;border-radius:999px;background:rgba(168,85,247,.14);border:1px solid rgba(168,85,247,.3);color:#e9d5ff}"
        ".chip-dim{background:rgba(255,255,255,.05);border-color:rgba(255,255,255,.1);color:#9a9ab4}"
        ".hud-open{display:inline-flex;align-items:center;gap:5px;padding:6px 11px;border-radius:8px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.1);color:#f5f5fa;font-size:11.5px;font-family:'JetBrains Mono',monospace;text-decoration:none;flex-shrink:0;transition:background .18s,border-color .18s}"
        ".hud-open:hover{background:rgba(168,85,247,.2);border-color:rgba(168,85,247,.5)}"
        ".stage{flex:1;min-height:0;width:100%;display:flex;position:relative;overflow:hidden}"
        ".center{align-items:center;justify-content:center;padding:18px}"
        ".studio-grid{background-color:#050509;background-image:radial-gradient(ellipse 60% 45% at 50% 0%,rgba(168,85,247,.11),transparent 65%),linear-gradient(rgba(255,255,255,.02) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.02) 1px,transparent 1px);background-size:100% 100%,44px 44px,44px 44px}"
        ".theater{background:#030306;padding:12px}"
        ".img-frame{max-width:100%;max-height:100%;display:flex;align-items:center;justify-content:center;border-radius:14px;overflow:hidden;border:1px solid rgba(255,255,255,.08);background:rgba(14,14,22,.6);box-shadow:0 18px 46px rgba(0,0,0,.5);animation:fadeIn .3s ease both}"
        ".img-frame.checker{background-image:linear-gradient(45deg,rgba(255,255,255,.04) 25%,transparent 25%),linear-gradient(-45deg,rgba(255,255,255,.04) 25%,transparent 25%),linear-gradient(45deg,transparent 75%,rgba(255,255,255,.04) 75%),linear-gradient(-45deg,transparent 75%,rgba(255,255,255,.04) 75%);background-size:18px 18px;background-position:0 0,0 9px,9px -9px,-9px 0}"
        "@keyframes fadeIn{from{opacity:0;transform:scale(.985)}to{opacity:1;transform:scale(1)}}"
        ".media-img{display:block;max-width:calc(100vw - 38px);max-height:calc(100dvh - 88px);object-fit:contain}"
        ".media-video{max-width:100%;max-height:100%;width:100%;border-radius:12px;border:1px solid rgba(255,255,255,.08);background:#000;box-shadow:0 18px 44px rgba(0,0,0,.55)}"
        ".frame-stage{padding:0;background:#08080f}"
        ".media-frame{width:100%;height:100%;border:none;display:block;background:#08080f}"
        ".code-stage{padding:16px;background:#050509}"
        ".code-shell{width:100%;height:100%;display:flex;flex-direction:column;background:rgba(15,15,24,.92);border:1px solid rgba(255,255,255,.08);border-radius:14px;overflow:hidden}"
        ".code-notice{padding:8px 14px;background:rgba(251,191,36,.1);border-bottom:1px solid rgba(251,191,36,.25);color:#fde68a;font-size:11.5px;font-family:'JetBrains Mono',monospace;flex-shrink:0}"
        ".code-pre{flex:1;overflow:auto;padding:18px 20px;font-family:'JetBrains Mono',monospace;font-size:12.5px;line-height:1.7;color:#d6d8e8;white-space:pre-wrap;word-break:break-word;tab-size:2}"
        ".media-card{width:100%;max-width:420px;background:rgba(16,16,26,.82);backdrop-filter:blur(24px);-webkit-backdrop-filter:blur(24px);border:1px solid rgba(255,255,255,.08);border-radius:20px;padding:28px 24px;text-align:center;position:relative;overflow:hidden;box-shadow:0 20px 50px rgba(0,0,0,.48);animation:fadeIn .32s ease both}"
        ".media-card::before{content:'';position:absolute;top:0;left:24px;right:24px;height:1px;background:linear-gradient(90deg,transparent,rgba(168,85,247,.55),rgba(34,211,238,.4),transparent)}"
        ".art-tile{width:76px;height:76px;border-radius:20px;margin:0 auto 16px;display:flex;align-items:center;justify-content:center;font-size:34px;border:1px solid rgba(255,255,255,.08)}"
        ".card-name{font-size:15.5px;font-weight:600;color:#f5f5fa;word-break:break-word;margin-bottom:10px}"
        ".card-chips{justify-content:center;margin-bottom:18px}"
        ".media-audio{width:100%;height:42px;border-radius:10px;color-scheme:dark}"
        ".open-cta{display:inline-flex;align-items:center;justify-content:center;width:100%;padding:12px 18px;border-radius:11px;background:linear-gradient(135deg,#a855f7 0%,#ec4899 52%,#22d3ee 100%);color:#fff;font-size:14px;font-weight:600;text-decoration:none;transition:transform .18s,opacity .18s}"
        ".open-cta:hover{transform:translateY(-1px);opacity:.94}"
        "::-webkit-scrollbar{width:8px;height:8px}::-webkit-scrollbar-track{background:transparent}::-webkit-scrollbar-thumb{background:rgba(255,255,255,.12);border-radius:8px}"
        "@media (max-width:520px){.hud-chips{display:none}.hud{padding:0 10px}.center{padding:10px}.media-img{max-width:calc(100vw - 22px);max-height:calc(100dvh - 70px)}.code-stage{padding:10px}}"
        "@media (max-height:360px){.hud{position:fixed;top:8px;right:8px;left:auto;height:auto;padding:4px;border-radius:999px;border:1px solid rgba(255,255,255,.14)}.hud::after,.hud-left{display:none}.hud-open{border:none;background:transparent;padding:4px 9px}.center{padding:6px}.media-img{max-width:calc(100vw - 14px);max-height:calc(100dvh - 14px)}}"
        "</style></head><body>"
        f"{hud_html}{stage}"
        "</body></html>"
    )


def build_public_inline_url(key: str, filename: str, content_type: str) -> str:
    ext = extract_extension(filename)
    inline = ext not in {"html", "htm", "xhtml"}
    ct = content_type or guess_content_type_for_name(filename)
    disposition = build_content_disposition(filename, inline=inline)
    try:
        return s3.generate_presigned_url(
            "get_object",
            Params={
                "Bucket": B2_BUCKET_NAME,
                "Key": key,
                "ResponseContentDisposition": disposition,
                "ResponseContentType": ct,
            },
            ExpiresIn=PUBLIC_PRESIGN_EXPIRY_SECONDS,
        )
    except (ClientError, BotoCoreError):
        raise HTTPException(status_code=503, detail="Failed to prepare public asset URL")


def resolve_public_asset_item(asset_id: str) -> Tuple[Optional[dict], Optional[dict]]:
    if not SHARE_ID_RE.fullmatch(asset_id or ""):
        return None, None
    meta = load_meta_state()
    item = meta.get("public_assets", {}).get(asset_id)
    if not item:
        return meta, None
    key = item.get("key", "")
    filename = item.get("filename") or extract_display_name(key)
    if not key or filename.lower().endswith(".gvenc"):
        return meta, None
    return meta, item


@app.post("/api/public/publish")
def publish_public_asset(req: PublicPublishRequest, request: Request, user: str = Depends(verify_token)):
    rate_limit("public_manage", user, max_requests=60, window_seconds=3600)

    head = head_object_or_404(req.key)
    disp_name = extract_display_name(req.key)
    if disp_name.lower().endswith(".gvenc"):
        raise HTTPException(status_code=400, detail="Encrypted files cannot be published publicly.")

    content_type = resolve_content_type(req.key, head.get("ContentType", ""))
    base_url = build_public_base_url(request)
    meta = load_meta_state()
    public_assets = meta.setdefault("public_assets", {})

    for existing_id, existing in public_assets.items():
        if existing.get("key") == req.key:
            direct_url, embed_url = build_public_urls(base_url, existing_id, disp_name)
            return {
                "id": existing_id,
                "key": req.key,
                "filename": disp_name,
                "content_type": existing.get("content_type") or content_type,
                "created_at": int(existing.get("created_at", 0)),
                "direct_url": direct_url,
                "embed_url": embed_url,
                "already_published": True,
            }

    asset_id = secrets.token_urlsafe(7)
    while asset_id in public_assets:
        asset_id = secrets.token_urlsafe(7)

    now = int(time.time())
    public_assets[asset_id] = {
        "key": req.key,
        "filename": disp_name,
        "content_type": content_type,
        "size": int(head.get("ContentLength", 0)),
        "created_at": now,
    }
    append_activity(meta, "publish", disp_name)
    save_meta_state(meta)

    direct_url, embed_url = build_public_urls(base_url, asset_id, disp_name)
    return {
        "id": asset_id,
        "key": req.key,
        "filename": disp_name,
        "content_type": content_type,
        "created_at": now,
        "direct_url": direct_url,
        "embed_url": embed_url,
        "already_published": False,
    }


@app.get("/api/public/assets")
def list_public_assets(request: Request, user: str = Depends(verify_token)):
    rate_limit("public_manage", user, max_requests=120, window_seconds=3600)
    meta = load_meta_state()
    base_url = build_public_base_url(request)
    return {"assets": serialize_public_assets(meta, base_url)}


@app.delete("/api/public/{asset_id}")
def unpublish_public_asset(asset_id: str, request: Request, user: str = Depends(verify_token)):
    rate_limit("public_manage", user, max_requests=120, window_seconds=3600)
    if not SHARE_ID_RE.fullmatch(asset_id or ""):
        raise HTTPException(status_code=404, detail="Public link not found")

    meta = load_meta_state()
    removed = meta.get("public_assets", {}).pop(asset_id, None)
    if not removed:
        raise HTTPException(status_code=404, detail="Public link not found")

    append_activity(meta, "unpublish", removed.get("filename") or asset_id)
    save_meta_state(meta)
    return {"status": "unpublished", "id": asset_id}


@app.options("/p/{asset_id}")
@app.options("/p/{asset_id}/{slug:path}")
def access_public_asset_options(asset_id: str, slug: str = ""):
    return Response(status_code=204, headers=PUBLIC_CACHE_HEADERS)


@app.head("/p/{asset_id}")
@app.head("/p/{asset_id}/{slug:path}")
def access_public_asset_head(asset_id: str, request: Request, slug: str = ""):
    client_ip = get_client_ip(request)
    rate_limit("public_asset", client_ip, max_requests=300, window_seconds=300)

    meta, item = resolve_public_asset_item(asset_id)
    if not item:
        return Response(status_code=404, headers=NO_STORE_HEADERS)

    key = item.get("key", "")
    filename = item.get("filename") or extract_display_name(key)
    try:
        head = s3.head_object(Bucket=B2_BUCKET_NAME, Key=key)
    except ClientError as exc:
        code = exc.response.get("Error", {}).get("Code", "")
        if code in ("404", "NoSuchKey", "NotFound"):
            if meta is not None:
                meta.get("public_assets", {}).pop(asset_id, None)
                try:
                    save_meta_state(meta)
                except HTTPException:
                    pass
            return Response(status_code=404, headers=NO_STORE_HEADERS)
        return Response(status_code=503, headers=NO_STORE_HEADERS)
    except BotoCoreError:
        return Response(status_code=503, headers=NO_STORE_HEADERS)

    ct = item.get("content_type") or resolve_content_type(key, head.get("ContentType", ""))
    ext = extract_extension(filename)
    inline = ext not in {"html", "htm", "xhtml"}
    headers = {
        **PUBLIC_CACHE_HEADERS,
        "Content-Type": ct,
        "Content-Length": str(int(head.get("ContentLength", 0))),
        "Accept-Ranges": "bytes",
        "Content-Disposition": build_content_disposition(filename, inline=inline),
    }
    return Response(status_code=200, headers=headers)


@app.get("/p/{asset_id}")
@app.get("/p/{asset_id}/{slug:path}")
def access_public_asset_get(asset_id: str, request: Request, slug: str = ""):
    client_ip = get_client_ip(request)
    rate_limit("public_asset", client_ip, max_requests=300, window_seconds=300)

    meta, item = resolve_public_asset_item(asset_id)
    if not item:
        return Response(status_code=404, content="Asset not found", media_type="text/plain", headers=NO_STORE_HEADERS)

    key = item.get("key", "")
    filename = item.get("filename") or extract_display_name(key)
    if not object_exists(key):
        if meta is not None:
            meta.get("public_assets", {}).pop(asset_id, None)
            try:
                save_meta_state(meta)
            except HTTPException:
                pass
        return Response(status_code=404, content="Asset not found", media_type="text/plain", headers=NO_STORE_HEADERS)

    ct = item.get("content_type") or guess_content_type_for_name(filename)
    url = build_public_inline_url(key, filename, ct)
    return RedirectResponse(url=url, status_code=302, headers=PUBLIC_CACHE_HEADERS)


@app.head("/e/{asset_id}")
def access_public_embed_head(asset_id: str, request: Request):
    client_ip = get_client_ip(request)
    rate_limit("public_asset", client_ip, max_requests=300, window_seconds=300)

    _, item = resolve_public_asset_item(asset_id)
    if not item or not object_exists(item.get("key", "")):
        return Response(status_code=404, headers=NO_STORE_HEADERS)
    return Response(status_code=200, headers=NO_STORE_HEADERS)


@app.get("/e/{asset_id}")
def access_public_embed_get(asset_id: str, request: Request):
    client_ip = get_client_ip(request)
    rate_limit("public_asset", client_ip, max_requests=300, window_seconds=300)

    meta, item = resolve_public_asset_item(asset_id)
    if not item:
        return HTMLResponse(render_embed_page("", "", "", not_found=True), status_code=404, headers=NO_STORE_HEADERS)

    key = item.get("key", "")
    filename = item.get("filename") or extract_display_name(key)
    head = get_object_head_or_none(key)
    if not head:
        if meta is not None:
            meta.get("public_assets", {}).pop(asset_id, None)
            try:
                save_meta_state(meta)
            except HTTPException:
                pass
        return HTMLResponse(render_embed_page("", "", "", not_found=True), status_code=404, headers=NO_STORE_HEADERS)

    live_size = int(head.get("ContentLength", 0))
    base_url = build_public_base_url(request)
    direct_url, _ = build_public_urls(base_url, asset_id, filename)
    ct = item.get("content_type") or resolve_content_type(key, head.get("ContentType", ""))

    ext = extract_extension(filename)
    ct_base = ct.split(";")[0].strip().lower()
    is_plain_text = (
        ext not in {"html", "htm", "xhtml", "svg"}
        and (ext in TEXT_EXTENSIONS or ct_base.startswith("text/") or ct_base == "application/json")
    )

    text_preview = None
    text_truncated = False
    if is_plain_text:
        try:
            if live_size == 0:
                text_preview = ""
            elif live_size > PARTIAL_TEXT_BYTES:
                obj = s3.get_object(
                    Bucket=B2_BUCKET_NAME,
                    Key=key,
                    Range=f"bytes=0-{PARTIAL_TEXT_BYTES - 1}",
                )
                text_preview = decode_text_bytes(obj["Body"].read())
                text_truncated = True
            else:
                obj = s3.get_object(Bucket=B2_BUCKET_NAME, Key=key)
                text_preview = decode_text_bytes(obj["Body"].read())
        except (ClientError, BotoCoreError):
            text_preview = None

    return HTMLResponse(
        render_embed_page(
            filename,
            ct,
            direct_url,
            not_found=False,
            file_size=live_size,
            text_preview=text_preview,
            text_truncated=text_truncated,
        ),
        status_code=200,
        headers=NO_STORE_HEADERS,
    )