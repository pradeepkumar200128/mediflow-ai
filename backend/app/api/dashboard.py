from fastapi import APIRouter, Depends

from app.auth import AuthActor, require_staff
from app.database import DatabaseManager, get_db
from app.services.dashboard_service import DashboardService

router = APIRouter(prefix="/dashboard", tags=["Dashboard"])


@router.get("/overview")
def get_dashboard_overview(
    actor: AuthActor = Depends(require_staff),
    db: DatabaseManager = Depends(get_db),
):
    return DashboardService(db).get_overview_stats()
