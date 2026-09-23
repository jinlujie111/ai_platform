"""Schemas for shared market publish / approval / install."""
from __future__ import annotations

from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field


RESOURCE_TYPES = ("skill", "mcp", "agent", "datasource")
PUBLISH_STATUSES = ("pending_approval", "approved", "rejected", "market_offline")


class MarketPublishRequest(BaseModel):
    resource_type: str
    source_id: str
    name: str
    description: str = ""
    version: str = "1.0"
    payload: dict[str, Any] = Field(default_factory=dict)
    tags: list[str] = Field(default_factory=list)


class MarketReviewRequest(BaseModel):
    note: str = ""


class MarketListingOut(BaseModel):
    id: int
    resource_type: str
    owner_id: int | None = None
    owner_username: str = ""
    source_id: str = ""
    name: str = ""
    description: str = ""
    version: str = "1.0"
    payload: dict[str, Any] = Field(default_factory=dict)
    tags: list[str] = Field(default_factory=list)
    publish_status: str = "pending_approval"
    reviewed_by: int | None = None
    reviewed_at: datetime | None = None
    review_note: str = ""
    created_at: datetime | None = None
    updated_at: datetime | None = None


class MarketInstallResult(BaseModel):
    ok: bool = True
    resource_type: str
    listing_id: int
    installed: dict[str, Any] = Field(default_factory=dict)
    message: str = ""
