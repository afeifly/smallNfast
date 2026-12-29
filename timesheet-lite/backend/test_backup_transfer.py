import io
import os
import shutil
import sqlite3
import tempfile
import unittest

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import backup as backup_api
from app.api.deps import get_current_admin_user
from app.models import Role, User
from app.services import backup_service


def create_valid_sqlite_bytes() -> bytes:
    """Creates a minimal valid SQLite database in a temp file and returns its bytes."""
    with tempfile.NamedTemporaryFile(suffix=".sqlite", delete=False) as tmp:
        tmp_path = tmp.name
    try:
        conn = sqlite3.connect(tmp_path)
        conn.execute("CREATE TABLE sample (id INTEGER PRIMARY KEY, name TEXT)")
        conn.execute("INSERT INTO sample (name) VALUES ('instance-a')")
        conn.commit()
        conn.close()
        with open(tmp_path, "rb") as f:
            return f.read()
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)


class TestBackupTransferAPI(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.mkdtemp(prefix="backup_test_")
        self.orig_backup_dir = backup_service.BACKUP_DIR
        backup_service.BACKUP_DIR = self.temp_dir
        backup_api.BACKUP_DIR = self.temp_dir

        self.app = FastAPI()
        self.app.include_router(backup_api.router, prefix="/backups")
        self.admin_user = User(id=1, username="admin", password_hash="x", role=Role.ADMIN)
        self.app.dependency_overrides[get_current_admin_user] = lambda: self.admin_user
        self.client = TestClient(self.app)

    def tearDown(self):
        backup_service.BACKUP_DIR = self.orig_backup_dir
        backup_api.BACKUP_DIR = self.orig_backup_dir
        shutil.rmtree(self.temp_dir, ignore_errors=True)

    def test_upload_and_download_valid_sqlite(self):
        db_bytes = create_valid_sqlite_bytes()

        upload_resp = self.client.post(
            "/backups/upload",
            files={"file": ("db_2026-12-29_09-00-00.sqlite", io.BytesIO(db_bytes), "application/octet-stream")},
        )
        self.assertEqual(upload_resp.status_code, 201)
        payload = upload_resp.json()
        self.assertEqual(payload["filename"], "db_2026-12-29_09-00-00.sqlite")
        self.assertEqual(payload["size"], len(db_bytes))

        list_resp = self.client.get("/backups/")
        self.assertEqual(list_resp.status_code, 200)
        self.assertEqual([item["filename"] for item in list_resp.json()], ["db_2026-12-29_09-00-00.sqlite"])

        download_resp = self.client.get("/backups/db_2026-12-29_09-00-00.sqlite/download")
        self.assertEqual(download_resp.status_code, 200)
        self.assertEqual(download_resp.content, db_bytes)
        self.assertIn("attachment; filename=", download_resp.headers.get("content-disposition", ""))

    def test_upload_duplicate_filename_does_not_overwrite(self):
        db_bytes = create_valid_sqlite_bytes()

        resp1 = self.client.post(
            "/backups/upload",
            files={"file": ("shared.sqlite", io.BytesIO(db_bytes), "application/octet-stream")},
        )
        self.assertEqual(resp1.status_code, 201)
        self.assertEqual(resp1.json()["filename"], "shared.sqlite")

        resp2 = self.client.post(
            "/backups/upload",
            files={"file": ("shared.sqlite", io.BytesIO(db_bytes), "application/octet-stream")},
        )
        self.assertEqual(resp2.status_code, 201)
        self.assertNotEqual(resp2.json()["filename"], "shared.sqlite")
        self.assertTrue(resp2.json()["filename"].startswith("shared_"))
        self.assertTrue(resp2.json()["filename"].endswith(".sqlite"))

    def test_upload_rejects_invalid_extension_and_invalid_content(self):
        bad_ext = self.client.post(
            "/backups/upload",
            files={"file": ("not_a_backup.txt", io.BytesIO(b"hello"), "text/plain")},
        )
        self.assertEqual(bad_ext.status_code, 400)

        bad_sqlite = self.client.post(
            "/backups/upload",
            files={"file": ("fake.sqlite", io.BytesIO(b"not sqlite content" * 20), "application/octet-stream")},
        )
        self.assertEqual(bad_sqlite.status_code, 400)
        self.assertEqual(os.listdir(self.temp_dir), [])

    def test_download_missing_and_path_traversal_rejected(self):
        missing = self.client.get("/backups/missing.sqlite/download")
        self.assertEqual(missing.status_code, 404)

        with self.assertRaises(ValueError):
            backup_service.resolve_backup_path("../outside.sqlite")
        with self.assertRaises(ValueError):
            backup_service.resolve_backup_path("sub/outside.sqlite")
        with self.assertRaises(ValueError):
            backup_service.resolve_backup_path("not_sqlite.db")


if __name__ == "__main__":
    unittest.main()
