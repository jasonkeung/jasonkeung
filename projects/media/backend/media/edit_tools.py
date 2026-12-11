from typing import Literal
from uuid import UUID

from fastapi import HTTPException
from pydantic import Field, model_validator

from .router import (
    TITLE,
    CaptionOptions,
    Clip,
    EditCreate,
    Input,
    Overlay,
    _edit_row,
    _speech,
    _utterances,
    derivative_rows,
    edit_frame,
    validate_edit_sources,
)


class ReviewMedia(Input):
    asset_id: UUID | None = Field(default=None, description="Video asset to audition using its proxy.")
    edit_id: UUID | None = Field(default=None, description="Ready edit to review, including baked-in overlays.")
    start_ms: int = Field(default=0, ge=0)
    duration_ms: int = Field(default=6000, ge=500, le=15000)
    frames: int = Field(default=6, ge=1, le=12)
    include_audio: bool = True

    @model_validator(mode="after")
    def one_source(self):
        if (self.asset_id is None) == (self.edit_id is None):
            raise ValueError("Provide exactly one of asset_id or edit_id")
        return self


class Splice(Input):
    index: int = Field(ge=0, le=100, description="Zero-based position in the previous cut. Use clip count to append.")
    delete_count: int = Field(default=0, ge=0, le=100)
    insert: list[Clip] = Field(default_factory=list, max_length=100)


class EditChanges(Input):
    edit_id: UUID | None = Field(default=None, description="Existing cut to use as the starting point.")
    title: TITLE | None = None
    clips: list[Clip] | None = Field(default=None, min_length=1, max_length=100, description="Replace the whole sequence.")
    splice: Splice | None = Field(default=None, description="Replace, remove or insert clips in an existing cut.")
    overlays: list[Overlay] | None = Field(
        default=None, max_length=16,
        description="Ordered layers in output time. Omit to keep absolute times, pass [] to remove all.",
    )
    captions: CaptionOptions | None = None
    quality: Literal["proxy", "original"] | None = None

    def resolve(self, principal, db) -> EditCreate:
        base = {}
        title = "MCP edit"
        if self.edit_id:
            parent = _edit_row(db, principal, self.edit_id)
            if parent is None:
                raise HTTPException(404, "Media edit not found")
            base = parent["instructions"]
            if base.get("source") == "external":
                raise HTTPException(422, "External renders have no reproducible timeline. Start a new cut with clips.")
            title = (parent["title"] or title)[:189] + " (revision)"
        clips = self.clips if self.clips is not None else list(base.get("clips", []))
        if change := self.splice:
            if not self.edit_id or self.clips is not None:
                raise HTTPException(422, "Use splice with edit_id and without clips")
            end = change.index + change.delete_count
            if end > len(clips):
                raise HTTPException(422, "Splice exceeds the previous clip count")
            clips[change.index:end] = change.insert
        return EditCreate(
            title=self.title or title,
            clips=clips,
            quality=self.quality or base.get("quality", "proxy"),
            captions=self.captions or base.get("captions", {}),
            overlays=self.overlays if self.overlays is not None else base.get("overlays", []),
        )


class EditPlan(EditChanges):
    target_ms: int | None = Field(default=None, gt=0, description="Compare planned runtime with this target, e.g. 60000.")


class Revision(EditChanges):
    edit_id: UUID


def plan_edit(plan: EditPlan, principal, db) -> dict:
    data = plan.resolve(principal, db)
    validate_edit_sources(data, principal, db)
    sources = list(dict.fromkeys(str(clip.asset_id) for clip in data.clips))
    proxies = derivative_rows(db, principal, sources, ("proxy",))
    speech = {}
    timeline = []
    elapsed = 0
    for index, clip in enumerate(data.clips):
        if clip.asset_id not in speech:
            speech[clip.asset_id] = _speech(_utterances(db, principal, clip.asset_id), False)
        start = elapsed
        elapsed += clip.end_ms - clip.start_ms
        cuts = []
        for edge, timestamp in (("in", clip.start_ms), ("out", clip.end_ms)):
            for line in speech[clip.asset_id]:
                if line["start_ms"] < timestamp < line["end_ms"]:
                    cuts.append({
                        "edge": edge,
                        "speech_start_ms": line["start_ms"],
                        "speech_end_ms": line["end_ms"],
                        "text": line["text"][:160],
                    })
                    break
        timeline.append({
            "index": index, **clip.model_dump(mode="json"), "timeline_start_ms": start, "timeline_end_ms": elapsed,
            "cuts_inside_speech": cuts,
        })
    return {
        "duration_ms": elapsed,
        "render_frames": edit_frame(elapsed),
        "proxy_unavailable": [key for key in sources if proxies.get((key, "proxy"), {}).get("status") != "ready"],
        "over_target_ms": elapsed - plan.target_ms if plan.target_ms is not None else None,
        "timeline": timeline,
        "overlays": [layer.model_dump(mode="json") for layer in data.overlays],
    }


def with_drive_link(edit: dict) -> dict:
    return {**edit, "drive_url": f"https://drive.jasonkeung.com/?edit={edit['id']}"}
