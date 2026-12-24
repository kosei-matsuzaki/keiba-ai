"""Settings endpoints: GET /api/settings, PUT /api/settings."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException

from api.deps import get_settings_store
from api.schemas import SettingsResponse, SettingsUpdate
from core.settings_store import SettingsStore

router = APIRouter()


def _dict_to_response(data: dict) -> SettingsResponse:
    return SettingsResponse(**{k: float(data[k]) for k in SettingsResponse.model_fields})


@router.get("/settings", response_model=SettingsResponse)
def get_settings(
    store: Annotated[SettingsStore, Depends(get_settings_store)],
) -> SettingsResponse:
    return _dict_to_response(store.load())


@router.put("/settings", response_model=SettingsResponse)
def put_settings(
    body: SettingsUpdate,
    store: Annotated[SettingsStore, Depends(get_settings_store)],
) -> SettingsResponse:
    data = store.load() | body.model_dump(exclude_none=True)
    if data["rate_max_seconds"] < data["rate_min_seconds"]:
        raise HTTPException(status_code=422, detail="取得間隔の上限は、下限以上の値にしてください")
    store.save(data)
    return _dict_to_response(data)
