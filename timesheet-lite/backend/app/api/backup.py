from fastapi import APIRouter, Depends, HTTPException, UploadFile, File
from fastapi.responses import FileResponse
from typing import List
import os
from pydantic import BaseModel
from app.api.deps import get_current_admin_user
from app.services.backup_service import (
    backup_database,
    restore_database,
    verify_super_code,
    resolve_backup_path,
    save_uploaded_backup,
    BACKUP_DIR,
)
from app.models import User

router = APIRouter()

class BackupFile(BaseModel):
    filename: str
    size: int
    created_at: str

class RestoreRequest(BaseModel):
    filename: str
    super_code: str

@router.get("/", response_model=List[BackupFile])
def list_backups(current_user: User = Depends(get_current_admin_user)):
    """List available backup files."""
    if not os.path.exists(BACKUP_DIR):
        return []
        
    backups = []
    for filename in sorted(os.listdir(BACKUP_DIR), reverse=True):
        if filename.endswith(".sqlite"):
            filepath = os.path.join(BACKUP_DIR, filename)
            stats = os.stat(filepath)
            backups.append(BackupFile(
                filename=filename,
                size=stats.st_size,
                created_at=str(stats.st_ctime) # Client can format this
            ))
    return backups

@router.post("/run", status_code=201)
def run_manual_backup(current_user: User = Depends(get_current_admin_user)):
    """Trigger a manual backup immediately."""
    path = backup_database()
    if path:
        return {"message": "Backup created successfully", "path": path}
    raise HTTPException(status_code=500, detail="Backup failed")

@router.get("/{filename}/download")
def download_backup(
    filename: str,
    current_user: User = Depends(get_current_admin_user)
):
    """Download a backup file."""
    try:
        backup_path = resolve_backup_path(filename)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

    if not os.path.isfile(backup_path):
        raise HTTPException(status_code=404, detail="Backup file not found")

    return FileResponse(
        path=backup_path,
        filename=os.path.basename(backup_path),
        media_type="application/x-sqlite3",
    )

@router.post("/upload", status_code=201)
async def upload_backup(
    file: UploadFile = File(...),
    current_user: User = Depends(get_current_admin_user)
):
    """Upload a .sqlite backup file for reuse or restore."""
    try:
        saved_filename, size = save_uploaded_backup(file.file, file.filename or "")
        return {
            "message": "Backup uploaded successfully",
            "filename": saved_filename,
            "size": size,
        }
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        await file.close()

@router.post("/restore")
def restore_backup(
    request: RestoreRequest,
    current_user: User = Depends(get_current_admin_user)
):
    """Restore database from backup using Super Pass Code."""
    # Verify Super Code
    if not verify_super_code(request.super_code, current_user.password_hash):
        raise HTTPException(status_code=403, detail="Invalid Super Pass Code")
        
    try:
        restore_database(request.filename)
        return {"message": "Database restored successfully. Please restart the backend server to ensure consistence."}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Backup file not found")
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
