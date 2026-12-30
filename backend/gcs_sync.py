from __future__ import annotations

import json
import logging
import os
import sqlite3
import threading
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

logger = logging.getLogger("house.gcs_sync")

METADATA_TOKEN_URL = (
    "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token"
)
GCS_OBJECT_NAME = os.environ.get("GCS_BACKUP_OBJECT", "house_schedule.db")


def get_bucket_name() -> str:
    return os.environ.get("GCS_BACKUP_BUCKET", "").strip()


def _fetch_metadata_token() -> str | None:
    req = urllib.request.Request(
        METADATA_TOKEN_URL,
        headers={"Metadata-Flavor": "Google"},
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=2.0) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            return data.get("access_token")
    except Exception:
        return None


def restore_db_from_gcs(db_path: Path) -> bool:
    """Restore SQLite database file from GCS on container startup if configured."""
    bucket = get_bucket_name()
    if not bucket:
        return False

    token = _fetch_metadata_token()
    if not token:
        logger.info("GCS_BACKUP_BUCKET set but metadata token unavailable; skipping restore.")
        return False

    obj = urllib.parse.quote(GCS_OBJECT_NAME, safe="")
    url = f"https://storage.googleapis.com/storage/v1/b/{bucket}/o/{obj}?alt=media"
    req = urllib.request.Request(
        url,
        headers={"Authorization": f"Bearer {token}"},
        method="GET",
    )
    try:
        db_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = db_path.with_suffix(".restore.tmp")
        with urllib.request.urlopen(req, timeout=15.0) as resp:
            tmp_path.write_bytes(resp.read())
        os.replace(tmp_path, db_path)
        logger.info("Restored SQLite database from gs://%s/%s", bucket, GCS_OBJECT_NAME)
        return True
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            logger.info("No existing backup found at gs://%s/%s; starting fresh.", bucket, GCS_OBJECT_NAME)
            return False
        logger.warning("Failed to restore DB from GCS (HTTP %s).", exc.code)
        return False
    except Exception as exc:
        logger.warning("Failed to restore DB from GCS: %s", exc)
        return False


class GCSBackupManager:
    """Debounced background SQLite snapshot uploader for Cloud Run persistence."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._timer: threading.Timer | None = None
        self._dirty = False

    def schedule(self, db_path: Path) -> None:
        if not get_bucket_name():
            return
        with self._lock:
            self._dirty = True
            if self._timer is not None:
                self._timer.cancel()
            self._timer = threading.Timer(1.5, self.flush_now, args=(db_path,))
            self._timer.daemon = True
            self._timer.start()

    def flush_now(self, db_path: Path) -> bool:
        bucket = get_bucket_name()
        if not bucket or not db_path.exists():
            return False

        with self._lock:
            if self._timer is not None:
                self._timer.cancel()
                self._timer = None
            if not self._dirty:
                return False
            self._dirty = False

        token = _fetch_metadata_token()
        if not token:
            return False

        snap_path = db_path.with_suffix(".snap.tmp")
        try:
            with sqlite3.connect(db_path, timeout=10.0) as src:
                with sqlite3.connect(snap_path) as dst:
                    src.backup(dst)

            payload = snap_path.read_bytes()
            obj = urllib.parse.quote(GCS_OBJECT_NAME, safe="")
            url = (
                f"https://storage.googleapis.com/upload/storage/v1/b/{bucket}/o"
                f"?uploadType=media&name={obj}"
            )
            req = urllib.request.Request(
                url,
                data=payload,
                headers={
                    "Authorization": f"Bearer {token}",
                    "Content-Type": "application/x-sqlite3",
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=15.0) as resp:
                if 200 <= resp.status < 300:
                    logger.info("Backed up SQLite snapshot to gs://%s/%s", bucket, GCS_OBJECT_NAME)
                    return True
        except Exception as exc:
            logger.warning("GCS backup failed: %s", exc)
            with self._lock:
                self._dirty = True
        finally:
            try:
                if snap_path.exists():
                    snap_path.unlink()
            except Exception:
                pass
        return False


backup_manager = GCSBackupManager()
