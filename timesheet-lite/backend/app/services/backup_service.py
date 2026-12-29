import shutil
import os
import re
import sqlite3
import tempfile
from datetime import datetime, timedelta, date
import logging
from app.core.config import settings
from app.core.security import verify_password
from app.database import engine
from sqlmodel import Session, text
import base64

# Configure logging
logger = logging.getLogger(__name__)

BACKUP_DIR = "backups"
DB_FILE = "database.db"
SQLITE_HEADER = b"SQLite format 3\x00"


def ensure_backup_dir():
    if not os.path.exists(BACKUP_DIR):
        os.makedirs(BACKUP_DIR)


def resolve_backup_path(filename: str) -> str:
    """Validates a backup filename and returns its canonical path inside BACKUP_DIR."""
    if not filename or filename in (".", ".."):
        raise ValueError("Invalid backup filename")
    if os.path.basename(filename) != filename or "/" in filename or "\\" in filename:
        raise ValueError("Invalid backup filename")
    if not filename.endswith(".sqlite"):
        raise ValueError("Backup file must have a .sqlite extension")

    ensure_backup_dir()
    backup_root = os.path.realpath(BACKUP_DIR)
    candidate = os.path.realpath(os.path.join(BACKUP_DIR, filename))
    if not candidate.startswith(backup_root + os.sep):
        raise ValueError("Invalid backup path")
    return candidate

def backup_database():
    """Creates a timestamped copy of the database."""
    ensure_backup_dir()
    timestamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
    backup_filename = f"db_{timestamp}.sqlite"
    backup_path = os.path.join(BACKUP_DIR, backup_filename)
    
    try:
        # For SQLite, a simple file copy works, though WAL mode might have separate files.
        # Ideally we use the SQLite backup API, but for simple usage shutil.copy2 is often "good enough" 
        # if the DB isn't under extremely heavy write load. 
        # With WAL enabled, we should also grab -wal and -shm if they exist, or use the VACUUM INTO command.
        # VACUUM INTO is cleaner for live backups.
        
        with Session(engine) as session:
            # Requires SQLite 3.27+
            session.exec(text(f"VACUUM INTO '{backup_path}'"))
            
        logger.info(f"Database backed up successfully to {backup_path}")
        return backup_path
    except Exception as e:
        logger.error(f"Backup failed: {e}")
        # Fallback to copy if VACUUM INTO fails (e.g. old sqlite version)
        try:
            shutil.copy2(DB_FILE, backup_path)
            logger.info(f"Database backed up (fallback copy) to {backup_path}")
            return backup_path
        except Exception as copy_error:
            logger.error(f"Fallback backup failed: {copy_error}")
            return None

def clean_old_backups(days=30):
    """Deletes backups older than `days`."""
    ensure_backup_dir()
    cutoff_date = datetime.now() - timedelta(days=days)
    
    for filename in os.listdir(BACKUP_DIR):
        if not filename.endswith(".sqlite"):
            continue
            
        file_path = os.path.join(BACKUP_DIR, filename)
        file_mtime = datetime.fromtimestamp(os.path.getmtime(file_path))
        
        if file_mtime < cutoff_date:
            try:
                os.remove(file_path)
                logger.info(f"Deleted old backup: {filename}")
            except Exception as e:
                logger.error(f"Failed to delete {filename}: {e}")

def verify_super_code(super_code: str, admin_hash: str) -> bool:
    """
    Verifies the super code: Base64(password + date).
    Returns True if valid.
    """
    try:
        decoded_bytes = base64.b64decode(super_code)
        decoded_str = decoded_bytes.decode('utf-8')
        
        # Format expected: passwordYYYY-MM-DD
        # We need to extract the date from the end (10 chars)
        if len(decoded_str) < 10:
            return False
            
        input_date_str = decoded_str[-10:]
        input_password = decoded_str[:-10]
        
        # Verify Date == Today
        today_str = date.today().strftime("%Y-%m-%d")
        if input_date_str != today_str:
            logger.warning(f"Super code date mismatch. Input: {input_date_str}, Today: {today_str}")
            return False
            
        # Verify Password
        if verify_password(input_password, admin_hash):
            return True
            
        return False
    except Exception as e:
        logger.error(f"Super code verification error: {e}")
        return False

def save_uploaded_backup(file_obj, original_filename: str) -> tuple[str, int]:
    """Validates and saves an uploaded SQLite backup file into BACKUP_DIR."""
    base_name = os.path.basename(original_filename or "")
    if not base_name.lower().endswith(".sqlite"):
        raise ValueError("Only .sqlite backup files are supported")

    stem = re.sub(r"[^A-Za-z0-9._-]", "_", base_name[:-7]).strip("._")
    if not stem:
        stem = "uploaded_backup"

    ensure_backup_dir()
    temp_path = None
    total_size = 0

    try:
        with tempfile.NamedTemporaryFile(
            dir=BACKUP_DIR, prefix=".tmp_upload_", suffix=".sqlite", delete=False
        ) as tmp:
            temp_path = tmp.name
            while True:
                chunk = file_obj.read(64 * 1024)
                if not chunk:
                    break
                tmp.write(chunk)
                total_size += len(chunk)

        if total_size < 100:
            raise ValueError("Uploaded file is empty or not a valid SQLite database")

        with open(temp_path, "rb") as f:
            header = f.read(16)
        if header != SQLITE_HEADER:
            raise ValueError("Invalid SQLite database file")

        conn = sqlite3.connect(temp_path)
        try:
            check_row = conn.execute("PRAGMA quick_check;").fetchone()
            if not check_row or check_row[0] != "ok":
                raise ValueError("Uploaded SQLite file failed integrity check")
            conn.execute("SELECT count(*) FROM sqlite_master WHERE type='table';").fetchone()
        finally:
            conn.close()

        candidate_name = f"{stem}.sqlite"
        dest_path = resolve_backup_path(candidate_name)
        if os.path.exists(dest_path):
            timestamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
            candidate_name = f"{stem}_{timestamp}.sqlite"
            dest_path = resolve_backup_path(candidate_name)
            counter = 1
            while os.path.exists(dest_path):
                candidate_name = f"{stem}_{timestamp}_{counter}.sqlite"
                dest_path = resolve_backup_path(candidate_name)
                counter += 1

        os.replace(temp_path, dest_path)
        temp_path = None
        logger.info(f"Uploaded backup saved as {candidate_name} ({total_size} bytes)")
        return candidate_name, total_size
    except sqlite3.DatabaseError as e:
        raise ValueError(f"Invalid SQLite database file: {e}")
    finally:
        if temp_path and os.path.exists(temp_path):
            try:
                os.remove(temp_path)
            except OSError:
                pass


def restore_database(filename: str):
    """Restores the database from a backup file."""
    backup_path = resolve_backup_path(filename)
    if not os.path.exists(backup_path):
        raise FileNotFoundError(f"Backup file {filename} not found")
        
    # We must be careful here. Replacing the DB file while the app is running is risky.
    # Ideally, we should stop the app, swap, and restart.
    # But for a simple app, we can try to close connections.
    # Since we can't easily "stop" the app from within (it's running via uvicorn),
    # we will overwrite the file.
    
    # 1. Create a "restore_safety" backup of current state just in case
    timestamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
    safety_backup = f"pre_restore_{timestamp}.sqlite"
    try:
        shutil.copy2(DB_FILE, os.path.join(BACKUP_DIR, safety_backup))
    except:
        pass # If fails, proceed anyway? strict? let's proceed.

    # 2. Overwrite DB
    try:
        # Dispose engine to close connections
        engine.dispose()
        
        # Copy backup to DB_FILE
        shutil.copy2(backup_path, DB_FILE)
        
        # IMPORTANT: Since we are in WAL mode, we must remove the old WAL/SHM files
        # otherwise SQLite might try to use the old WAL with the new DB file, causing corruption or seeing old state.
        for ext in ["-wal", "-shm"]:
            wal_file = f"{DB_FILE}{ext}"
            if os.path.exists(wal_file):
                try:
                    os.remove(wal_file)
                    logger.info(f"Removed stale {ext} file during restore")
                except Exception as wal_error:
                    logger.warning(f"Could not remove {wal_file}: {wal_error}")
        
        # Re-create engine/connection? 
        # SQLAlchemy engine usually reconnects automatically.
        logger.info(f"Database restored from {filename}")
        return True
    except Exception as e:
        logger.error(f"Restore failed: {e}")
        raise e
