"""Pydantic models for the Word Hunt player-stats API."""

from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, Field


class WordHuntStats(BaseModel):
    games_played: int = Field(default=0, ge=0)
    best_score: int = Field(default=0, ge=0)
    best_word: str = ""
    best_word_score: int = Field(default=0, ge=0)


class FoundWord(BaseModel):
    word: str
    score: int = Field(default=0, ge=0)


class WordHuntGame(BaseModel):
    game_id: str
    letters: list[str] = Field(default_factory=list)
    grid_size: int = Field(default=5, ge=2)
    score: int = Field(default=0, ge=0)
    found_words: list[FoundWord] = Field(default_factory=list)
    played_at: datetime
