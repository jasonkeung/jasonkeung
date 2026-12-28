"""Minimal in-memory psycopg Connection/Pool fake for Media API tests."""

from __future__ import annotations

import json
import re
from collections import defaultdict
from contextlib import contextmanager
from copy import deepcopy
from datetime import UTC, datetime
from itertools import combinations, count
from math import hypot
from uuid import uuid4

from psycopg.sql import Composable, Identifier, SQL
from psycopg.types.json import Jsonb


def _render_sql(query) -> str:
    if isinstance(query, str):
        return query
    if isinstance(query, Composable):
        return _flatten_composable(query)
    return str(query)


def _flatten_composable(node) -> str:
    if isinstance(node, SQL):
        return node._obj
    if isinstance(node, Identifier):
        return ".".join(node._obj)
    if hasattr(node, "_obj") and isinstance(node._obj, list):
        return "".join(_flatten_composable(part) for part in node._obj)
    return str(node)


def _unwrap(value):
    if isinstance(value, Jsonb):
        return value.obj
    return value


class FakeCursor:
    def __init__(self, rows: list[dict]):
        self._rows = rows

    def fetchone(self) -> dict | None:
        return dict(self._rows[0]) if self._rows else None

    def fetchall(self) -> list[dict]:
        return [dict(r) for r in self._rows]


class FakePostgres:
    def __init__(self, created: str = "2026-05-01T12:00:00+00:00"):
        self.tables: dict[str, list[dict]] = defaultdict(list)
        self.created = created
        self._clock = count()

    @contextmanager
    def connection(self):
        yield self

    @contextmanager
    def transaction(self):
        snapshot = {
            name: (rows, [(row, deepcopy(row)) for row in rows])
            for name, rows in self.tables.items()
        }
        try:
            yield self
        except Exception:
            self.tables.clear()
            for name, (rows, entries) in snapshot.items():
                for row, original in entries:
                    row.clear()
                    row.update(original)
                rows[:] = [row for row, _ in entries]
                self.tables[name] = rows
            raise

    def execute(self, query, params=()):
        sql = " ".join(_render_sql(query).split())
        if sql.startswith((
            "SELECT pg_advisory_xact_lock(", "alter table public.media_speakers ",
            "create table if not exists public.media_asset_notes ",
            "create table if not exists public.media_person_portraits ",
            "create table if not exists public.media_edit_sharing ",
        )):
            return FakeCursor([])
        if sql.startswith("WITH vector_candidates AS"):
            return FakeCursor(self._search_moments(params))
        args = [_unwrap(p) for p in (params or ())]
        sql = sql.removesuffix(" FOR NO KEY UPDATE").removesuffix(" FOR KEY SHARE").removesuffix(" FOR UPDATE")

        if sql == "SELECT id FROM media_assets WHERE owner_id = %s AND id = ANY(%s::uuid[])":
            owner, ids = args
            return FakeCursor([
                {"id": row["id"]} for row in self.tables["media_assets"]
                if row["owner_id"] == owner and row["id"] in ids
            ])

        if sql.startswith("SELECT e.id, e.title, e.duration_ms FROM media_edits e JOIN media_edit_sharing"):
            shared = {
                row["edit_id"] for row in self.tables["media_edit_sharing"]
                if row["owner_id"] == args[0] and row["mode"] == "public"
            }
            return FakeCursor([
                self._project(row, "id, title, duration_ms") for row in self.tables["media_edits"]
                if row["owner_id"] == args[0] and row["id"] in shared
                and row["status"] == "ready" and row.get("output_storage_key")
            ])

        if sql.startswith("SELECT a.id, a.captured_at, a.metadata, d.storage_key AS thumbnail_key"):
            return FakeCursor([
                self._trip_asset(row) for row in self.tables["media_assets"]
                if row["owner_id"] == args[0] and row.get("captured_at") is not None
            ])

        if sql.startswith((
            "SELECT * FROM media_collections", "SELECT id, suggestion_key FROM media_collections",
            "SELECT i.collection_id, a.id, a.captured_at", "SELECT a.* FROM media_collection_items",
            "INSERT INTO media_collection", "UPDATE media_collections", "DELETE FROM media_collection",
        )):
            return FakeCursor(self._collections(sql, args))

        if sql.startswith((
            "SELECT vp.asset_id, vp.frame_ms, vp.speaker_id, vp.score",
            "SELECT vp.frame_ms, vp.speaker_id", "SELECT DISTINCT s.id AS speaker_id",
            "DELETE FROM media_visual_people vp", "INSERT INTO media_visual_people",
        )):
            return FakeCursor(self._visual_people(sql, args))

        if sql.startswith("SELECT s.id, s.name, s.is_recurring"):
            return FakeCursor(self._list_speakers(args[0]))

        if "register_media_asset(" in sql:
            return FakeCursor([self._register_media_asset(args)])

        if sql.startswith("DELETE FROM media_caption_tracks c"):
            owner_id, asset_ids, _, _ = args
            edits = {
                row["id"]
                for row in self.tables["media_edits"]
                if row["owner_id"] == owner_id
                and (
                    row.get("asset_id") in asset_ids
                    or any(clip["asset_id"] in asset_ids for clip in row["instructions"].get("clips", []))
                )
            }
            self.tables["media_caption_tracks"][:] = [
                row
                for row in self.tables["media_caption_tracks"]
                if row["owner_id"] != owner_id
                or (row.get("asset_id") not in asset_ids and row.get("edit_id") not in edits)
            ]
            return FakeCursor([])

        if sql.startswith("SELECT id FROM media_assets WHERE owner_id = %s AND coalesce"):
            owner_id, day, _ = args
            candidates = []
            for asset in self.tables["media_assets"]:
                if asset["owner_id"] != owner_id:
                    continue
                value = asset.get("captured_at") or asset["created_at"]
                captured = datetime.fromisoformat(value) if isinstance(value, str) else value
                if captured.astimezone(UTC).date() == day:
                    candidates.append((captured, asset["id"]))
            return FakeCursor([{"id": min(candidates)[1]}] if candidates else [])

        if sql.startswith("UPDATE media_jobs SET payload = payload || %s"):
            payload, owner_id, asset_id, job_type = args
            for job in self.tables["media_jobs"]:
                if (
                    (job["owner_id"], job.get("asset_id"), job["job_type"]) == (owner_id, asset_id, job_type)
                    and job["status"] in ("queued", "running")
                ):
                    job["payload"].update(payload)
                    if job["status"] == "running":
                        job["payload"]["refresh_requested"] = True
            return FakeCursor([])

        if sql.startswith("UPDATE media_jobs SET payload = payload ||"):
            for job in self.tables["media_jobs"]:
                if (
                    [job["owner_id"], job.get("asset_id")] == args
                    and job.get("job_type") == "index_transcript"
                    and job.get("status") == "running"
                ):
                    job["payload"]["refresh_requested"] = True
            return FakeCursor([])

        if sql.startswith("SELECT v.speaker_id, v.embedding"):
            owner_id, version = args
            names = {row["id"]: row["name"] for row in self.tables["media_speakers"] if row["owner_id"] == owner_id}
            return FakeCursor([
                dict(row, name=names[row["speaker_id"]], embedding=json.dumps(row["embedding"]))
                for row in self.tables["media_voice_samples"]
                if row["owner_id"] == owner_id and row["model_version"] == version
                and row.get("is_confirmed") and row.get("speaker_id") in names
                and not row.get("ignored") and row.get("quality", 1) >= 0.5
            ])

        if sql.startswith("SELECT v.id, v.asset_id, v.diarization_label"):
            owner_id, version, asset_id, _ = args
            return FakeCursor([
                dict(row, embedding=json.dumps(row["embedding"]))
                for row in sorted(self.tables["media_voice_samples"], key=lambda row: row["id"])
                if row["owner_id"] == owner_id and row["model_version"] == version
                and (asset_id is None or row["asset_id"] == asset_id)
                and row.get("speaker_id") is None and not row.get("ignored") and row.get("quality", 1) >= 0.5
                and any(self._available_voice(u, owner_id, row["asset_id"], row["diarization_label"])
                        and u["start_ms"] < row["end_ms"] and u["end_ms"] > row["start_ms"]
                        for u in self.tables["media_utterances"])
            ])

        if sql.startswith("UPDATE media_utterances SET speaker_id = %s, speaker_source = %s, speaker_confidence = %s") and "RETURNING id" in sql:
            speaker_id, source, confidence, operation_id, owner_id, asset_id, label, _ = args
            rows = []
            for row in self.tables["media_utterances"]:
                if not self._available_voice(row, owner_id, asset_id, label):
                    continue
                if operation_id is None and any(
                    decision["owner_id"] == owner_id and decision["asset_id"] == asset_id
                    and decision["action"] == "clear"
                    and 2 * max(0, min(decision["end_ms"], row["end_ms"]) - max(decision["start_ms"], row["start_ms"]))
                    >= min(decision["end_ms"] - decision["start_ms"], row["end_ms"] - row["start_ms"])
                    for decision in self.tables["media_speaker_decisions"]
                ):
                    continue
                row.update(speaker_id=speaker_id, speaker_source=source, speaker_confidence=confidence,
                           voice_operation_id=operation_id)
                rows.append({"id": row["id"]})
            return FakeCursor(rows)

        if sql.startswith("UPDATE media_voice_samples SET speaker_id = %s, is_confirmed = %s::uuid"):
            speaker_id, _, _, owner_id, asset_id, label = args
            for row in self.tables["media_voice_samples"]:
                if (row["owner_id"], row["asset_id"], row["diarization_label"]) == (owner_id, asset_id, label):
                    row.update(speaker_id=speaker_id, batch_operation_id=None,
                               is_confirmed=speaker_id is not None and row.get("quality", 1) >= 0.5)
                    if speaker_id is not None:
                        row["ignored"] = False
            return FakeCursor([])

        if sql.startswith("UPDATE media_voice_samples SET speaker_id = %s, is_confirmed = id = ANY"):
            speaker_id, previews, operation_id, owner_id, sample_ids = args
            for row in self.tables["media_voice_samples"]:
                if row["owner_id"] == owner_id and row["id"] in sample_ids:
                    row.update(speaker_id=speaker_id, is_confirmed=row["id"] in previews, batch_operation_id=operation_id)
            return FakeCursor([])

        if sql.startswith("WITH samples AS (SELECT unnest"):
            ids, owner_id = args
            rows = self.tables["media_voice_rejections"]
            for first, second in combinations(sorted(ids), 2):
                rejection = {"owner_id": owner_id, "sample_a": first, "sample_b": second}
                if rejection not in rows:
                    rows.append(rejection)
            return FakeCursor([])

        if sql.startswith("INSERT INTO "):
            return FakeCursor(self._insert(sql, args))

        if sql.startswith("UPDATE "):
            return FakeCursor(self._update(sql, args))

        if sql.startswith("DELETE FROM "):
            return FakeCursor(self._delete(sql, args))

        if sql.startswith("SELECT "):
            return FakeCursor(self._select(sql, args))

        raise NotImplementedError(f"Unsupported SQL in FakePostgres: {sql}")

    def _trip_asset(self, asset):
        key = next((
            row["storage_key"] for row in self.tables["media_derivatives"]
            if row["asset_id"] == asset["id"] and row["owner_id"] == asset["owner_id"]
            and row["kind"] == "thumbnail" and row["status"] == "ready"
        ), None)
        return {"id": asset["id"], "captured_at": asset.get("captured_at"),
                "metadata": asset.get("metadata"), "thumbnail_key": key}

    def _collections(self, sql, args):
        rows = self.tables["media_collections"]
        items = self.tables["media_collection_items"]
        if sql.startswith("UPDATE media_collections SET name"):
            name, description, owner, collection = args
            found = [row for row in rows if (row["owner_id"], row["id"]) == (owner, collection)]
            for row in found:
                if name is not None:
                    row["name"] = name
                if description is not None:
                    row["description"] = description
                row["updated_at"] = datetime.now(UTC)
            return found

        owner = args[0]
        owned = [row for row in rows if row["owner_id"] == owner]
        if sql.startswith("SELECT * FROM media_collections WHERE owner_id = %s AND id"):
            return [row for row in owned if row["id"] == args[1]]
        if sql.startswith("SELECT * FROM media_collections WHERE owner_id = %s AND suggestion_key"):
            return [row for row in owned if row["suggestion_key"] == args[1]]
        if sql.startswith("SELECT * FROM media_collections WHERE owner_id = %s AND (%s::text"):
            _, kind, _, limit, offset = args
            ordered = sorted(
                (row for row in owned if kind is None or row["kind"] == kind),
                key=lambda row: (str(row["updated_at"]), row["id"]), reverse=True,
            )
            return ordered[offset:offset + limit]
        if sql.startswith("SELECT id, suggestion_key FROM media_collections"):
            return [{"id": row["id"], "suggestion_key": row["suggestion_key"]}
                    for row in owned if row["kind"] == "trip"]
        if sql.startswith("INSERT INTO media_collections"):
            _, name, kind, description, suggestion_key = args
            if suggestion_key and any(row["suggestion_key"] == suggestion_key for row in owned):
                return []
            row = dict(id=str(uuid4()), owner_id=owner, name=name, kind=kind, description=description,
                       suggestion_key=suggestion_key, created_at=self.created, updated_at=datetime.now(UTC))
            rows.append(row)
            return [row]
        if sql.startswith("UPDATE media_collections SET updated_at"):
            for row in owned:
                if row["id"] == args[1]:
                    row["updated_at"] = datetime.now(UTC)
            return []
        if sql.startswith("DELETE FROM media_collections"):
            for row in owned:
                if row["id"] == args[1]:
                    rows.remove(row)
                    items[:] = [item for item in items if (item["owner_id"], item["collection_id"]) != tuple(args)]
                    return [{"id": row["id"]}]
            return []

        if sql.startswith(("SELECT i.collection_id, a.id", "SELECT a.* FROM media_collection_items")):
            summary = sql.startswith("SELECT i.collection_id")
            selected = args[1] if summary else [args[1]]
            assets = {row["id"]: row for row in self.tables["media_assets"] if row["owner_id"] == owner}
            ordered = sorted(
                (item for item in items if item["owner_id"] == owner and item["collection_id"] in selected),
                key=lambda item: (item["collection_id"], item["position"], item["asset_id"]),
            )
            if summary:
                return [dict(self._trip_asset(assets[item["asset_id"]]), collection_id=item["collection_id"])
                        for item in ordered]
            limit, offset = args[2:]
            return [assets[item["asset_id"]] for item in ordered[offset:offset + limit]]

        collection, asset = args[1:3]
        if sql.startswith("INSERT INTO media_collection_items") and "WITH ORDINALITY" in sql:
            items.extend(dict(owner_id=owner, collection_id=collection, asset_id=asset_id, position=position)
                         for position, asset_id in enumerate(asset))
            return []
        current = [item for item in items if (item["owner_id"], item["collection_id"]) == (owner, collection)]
        existing = next((item for item in current if item["asset_id"] == asset), None)
        if sql.startswith("INSERT INTO media_collection_items") and "max(position)" in sql:
            if existing:
                return []
            items.append(dict(owner_id=owner, collection_id=collection, asset_id=asset,
                              position=max((item["position"] for item in current), default=-1) + 1))
            return [{"asset_id": asset}]
        if sql.startswith("DELETE FROM media_collection_items"):
            if existing:
                items.remove(existing)
                return [{"asset_id": asset}]
            return []
        raise AssertionError(f"Unhandled collection SQL: {sql}")

    @staticmethod
    def _available_voice(row, owner_id, asset_id, label):
        return (
            row["owner_id"] == owner_id and row["asset_id"] == asset_id
            and (row.get("diarization_label") or "SPEAKER_00") == label
            and row.get("speaker_id") is None and row.get("speaker_source") != "manual"
            and not row.get("is_background")
        )

    def _visual_people(self, sql, args):
        rows = self.tables["media_visual_people"]
        owner_id = args[0]
        names = {row["id"]: row["name"] for row in self.tables["media_speakers"] if row["owner_id"] == owner_id}
        owned = [row for row in rows if row["owner_id"] == owner_id]
        if sql.startswith("SELECT vp.asset_id, vp.frame_ms"):
            _, limit, offset = args
            assets = {row["id"]: row for row in self.tables["media_assets"] if row["owner_id"] == owner_id}
            suggestions = []
            for row in owned:
                if row["state"] != "suggested":
                    continue
                asset = assets[row["asset_id"]]
                thumbnail = next((derivative["storage_key"] for derivative in self.tables["media_derivatives"]
                                  if derivative["owner_id"] == owner_id and derivative["asset_id"] == asset["id"]
                                  and derivative["kind"] == "thumbnail" and derivative["status"] == "ready"), None)
                frame = next((moment["metadata"]["frame_key"] for moment in self.tables["media_moments"]
                              if moment["owner_id"] == owner_id and moment["asset_id"] == asset["id"]
                              and moment["source_kind"] == "visual" and moment["start_ms"] == row["frame_ms"]
                              and moment.get("metadata", {}).get("frame_key")), None)
                suggestions.append({
                    **self._project(row, "asset_id, frame_ms, speaker_id, score"),
                    "name": names[row["speaker_id"]], "filename": asset["filename"], "media_type": asset["media_type"],
                    "frame_key": frame, "thumbnail_key": thumbnail,
                })
            suggestions.sort(key=lambda row: (
                row["score"] is None, -(row["score"] or 0), row["asset_id"], row["frame_ms"], row["speaker_id"],
            ))
            return suggestions[offset:offset + limit]
        if sql.startswith("SELECT vp.frame_ms"):
            return sorted([
                dict(self._project(row, "frame_ms, speaker_id, state, score"), name=names[row["speaker_id"]])
                for row in owned if row["asset_id"] == args[1] and row["state"] in {"confirmed", "suggested"}
            ], key=lambda row: (row["frame_ms"], row["name"], row["speaker_id"]))
        if sql.startswith("SELECT DISTINCT s.id AS speaker_id"):
            return self._presence(owner_id, args[1], "heard")
        if sql.startswith("DELETE FROM media_visual_people vp"):
            if not any(row["owner_id"] == owner_id and row["speaker_id"] == args[1] and row["status"] == "ready"
                       for row in self.tables["media_person_portraits"]):
                rows[:] = [row for row in rows if row["owner_id"] != owner_id or row["speaker_id"] != args[1]
                           or row["state"] != "suggested"]
            return []
        _, asset_id, frame_ms, speaker_id, state = args
        existing = next((row for row in owned if (row["asset_id"], row["frame_ms"], row["speaker_id"])
                         == (asset_id, frame_ms, speaker_id)), None)
        if existing is None:
            existing = dict(owner_id=owner_id, asset_id=asset_id, frame_ms=frame_ms, speaker_id=speaker_id,
                            score=None, model_version="sface_yunet_v1")
            rows.append(existing)
        existing.update(state=state, updated_at=self.created)
        return [self._project(existing, sql.split("RETURNING ")[1])]

    def _presence(self, owner_id, asset_id, kind, moment=None):
        def applies(row):
            if row["owner_id"] != owner_id or row["asset_id"] != asset_id:
                return False
            if kind == "visible":
                return row["state"] == "confirmed" and (
                    moment is None
                    or (moment["source_kind"] == "visual" and moment["start_ms"] == row["frame_ms"])
                    or (moment["source_kind"] != "visual"
                        and row["frame_ms"] < moment["end_ms"] and row["frame_ms"] + 5000 > moment["start_ms"])
                )
            return not row.get("is_background") and (moment is None or (
                row["start_ms"] < moment["end_ms"] and row["end_ms"] > moment["start_ms"]
            ))

        table = "media_visual_people" if kind == "visible" else "media_utterances"
        ids = {row.get("speaker_id") for row in self.tables[table] if applies(row)}
        return sorted(
            [{"speaker_id": row["id"], "name": row["name"]} for row in self.tables["media_speakers"]
             if row["owner_id"] == owner_id and row["id"] in ids],
            key=lambda row: (row["name"], row["speaker_id"]),
        )

    def _list_speakers(self, owner_id):
        counts = defaultdict(list)
        for utterance in self.tables["media_utterances"]:
            if utterance["owner_id"] == owner_id:
                counts[utterance.get("speaker_id")].append(utterance["asset_id"])
        rows = []
        for row in self.tables["media_speakers"]:
            if row["owner_id"] == owner_id:
                assets = counts[row["id"]]
                heard_assets = {
                    u["asset_id"] for u in self.tables["media_utterances"]
                    if u["owner_id"] == owner_id and u.get("speaker_id") == row["id"] and not u.get("is_background")
                }
                rows.append({
                    "aliases": [], "relationship": "", "notes": "", "preferred_languages": [],
                    "updated_at": row["created_at"],
                    **{key: value for key, value in row.items() if key not in {"voice_embedding", "owner_id"}},
                    "asset_count": len(heard_assets), "utterance_count": len(assets),
                    "visual_asset_count": len({
                        vp["asset_id"] for vp in self.tables["media_visual_people"]
                        if vp["owner_id"] == owner_id and vp["speaker_id"] == row["id"] and vp["state"] == "confirmed"
                    }),
                    "portrait_count": sum(p["owner_id"] == owner_id and p["speaker_id"] == row["id"]
                                          for p in self.tables["media_person_portraits"]),
                })
        return sorted(rows, key=lambda row: (row["name"], row["id"]))

    def _register_media_asset(self, args: list) -> dict:
        (
            owner_id,
            storage_key,
            sha256,
            filename,
            media_type,
            content_type,
            size_bytes,
            etag,
            status,
            captured_at,
            device_id,
        ) = args
        assets = self.tables["media_assets"]
        for asset in assets:
            if asset["owner_id"] == owner_id and asset["storage_key"] == storage_key:
                return asset
        asset = {
            "id": str(uuid4()),
            "created_at": self.created,
            "owner_id": owner_id,
            "storage_key": storage_key,
            "sha256": sha256,
            "filename": filename,
            "media_type": media_type,
            "content_type": content_type,
            "size_bytes": size_bytes,
            "etag": etag,
            "status": status,
            "captured_at": captured_at,
            "device_id": device_id,
        }
        assets.append(asset)
        self.tables["media_jobs"].extend(
            {
                "id": str(uuid4()),
                "owner_id": owner_id,
                "asset_id": asset["id"],
                "job_type": kind,
                "created_at": self.created,
            }
            for kind in ("extract_metadata", "generate_proxy")
        )
        return asset

    def _search_moments(self, params: dict) -> list[dict]:
        assets = {row["id"]: row for row in self.tables["media_assets"]}
        collection_asset_ids = None
        if collection_id := params.get("collection_id"):
            collection_asset_ids = {
                row["asset_id"]
                for row in self.tables["media_collection_items"]
                if row["owner_id"] == params["owner_id"]
                and row["collection_id"] == collection_id
            }
        rows = [
            row
            for row in self.tables["media_moments"]
            if row["owner_id"] == params["owner_id"]
            and (params["asset_id"] is None or row["asset_id"] == params["asset_id"])
            and (collection_asset_ids is None or row["asset_id"] in collection_asset_ids)
            and (params["source_kind"] is None or row["source_kind"] == params["source_kind"])
        ]
        people = {
            row["id"]: {
                kind: self._presence(row["owner_id"], row["asset_id"], kind, row)
                for kind in ("visible", "heard")
            }
            for row in rows
        }
        if person_id := params.get("person_id"):
            presence = params["presence"]
            kinds = ("visible", "heard") if presence == "either" else (presence,)
            rows = [
                row for row in rows
                if any(person["speaker_id"] == person_id for kind in kinds for person in people[row["id"]][kind])
            ]
        summaries = {
            (row["owner_id"], row["asset_id"]): row["auto_summary"] for row in self.tables["media_asset_notes"]
        }

        def searchable(row):
            document = row.get("search_document")
            return (row["description"] if document is None else document).lower()

        terms = re.findall(r"\w+", params["query"].lower())
        lexical = sorted(
            (row for row in rows if terms and set(terms) <= set(re.findall(r"\w+", searchable(row)))),
            key=lambda row: (row["start_ms"], row["id"]),
        )[: params["limit"]]
        lexical_rank = {row["id"]: rank for rank, row in enumerate(lexical, 1)}
        vector_rank = {}
        if params["embedding"]:
            vector = json.loads(params["embedding"])
            vector_hits = sorted(
                (
                    (
                        sum(a * b for a, b in zip(vector, row["embedding"], strict=True))
                        / (hypot(*vector) * hypot(*row["embedding"])),
                        row["id"],
                    )
                    for row in rows
                    if row.get("embedding")
                ),
                reverse=True,
            )[: params["limit"]]
            vector_rank = {hit_id: (rank, similarity) for rank, (similarity, hit_id) in enumerate(vector_hits, 1)}
        hits = []
        for row in rows:
            lex = lexical_rank.get(row["id"])
            vec, similarity = vector_rank.get(row["id"], (None, 0))
            if lex is None and similarity < 0.20:
                continue
            asset = assets[row["asset_id"]]
            hits.append(
                {
                    **{k: v for k, v in row.items() if k not in {"embedding", "search_document"}},
                    "filename": asset["filename"],
                    "captured_at": asset.get("captured_at"),
                    "location_label": (asset.get("metadata") or {}).get("location_label"),
                    "clip_summary": summaries.get((row["owner_id"], row["asset_id"])),
                    "visible_people": people[row["id"]]["visible"],
                    "heard_people": people[row["id"]]["heard"],
                    "exact_lexical": bool(lex and " ".join(terms) in searchable(row)),
                    "score": (1 / (60 + lex) if lex else 0) + (1 / (60 + vec) if vec else 0),
                }
            )
        return sorted(hits, key=lambda row: (-row["score"], row["start_ms"], row["id"]))[: params["limit"]]

    def _insert(self, sql: str, args: list) -> list[dict]:
        sql, _, conflict = sql.partition(" ON CONFLICT ")
        sql = sql.replace("clock_timestamp()", "CLOCK")
        match = re.match(
            r"INSERT INTO (\w+) \(([^)]+)\) VALUES \(([^)]+)\)(?: RETURNING (.+))?$",
            sql,
        )
        assert match, f"Cannot parse INSERT: {sql}"
        table_name, cols_raw, vals_raw, returning = match.groups()
        cols = [c.strip() for c in cols_raw.split(",")]
        val_tokens = [v.strip() for v in vals_raw.split(",")]
        row: dict = {"id": str(uuid4()), "created_at": self.created}
        arg_idx = 0
        for col, token in zip(cols, val_tokens, strict=True):
            if token in ("%s", "%s::vector"):
                row[col] = args[arg_idx]
                arg_idx += 1
            elif token.upper() == "NULL":
                row[col] = None
            elif token == "CLOCK":
                row[col] = next(self._clock)
            elif token.startswith("'") and token.endswith("'"):
                row[col] = token[1:-1]
            else:
                raise NotImplementedError(f"Unsupported value token: {token}")
        if table_name in {"media_asset_notes", "media_day_notes"}:
            _, _, returning = conflict.partition(" RETURNING ")
            date_or_asset = "day_date" if table_name == "media_day_notes" else "asset_id"
            for existing in self.tables[table_name]:
                if (existing["owner_id"], existing[date_or_asset]) == (row["owner_id"], row[date_or_asset]):
                    existing.update(user_note=row["user_note"], updated_at=self.created)
                    return [self._project(existing, returning)]
            defaults = {"locations": [], "people_ids": [], "visible_people_ids": []} if table_name == "media_day_notes" else {"title": ""}
            row.update(defaults, auto_summary="", updated_at=self.created)
            self.tables[table_name].append(row)
            return [self._project(row, returning)]
        if table_name == "media_voice_samples":
            _, _, returning = conflict.partition(" RETURNING ")
            row["embedding"] = json.loads(row["embedding"])
            keys = ("owner_id", "asset_id", "diarization_label", "start_ms", "end_ms", "model_version")
            for existing in self.tables[table_name]:
                if all(existing.get(key) == row.get(key) for key in keys):
                    if not existing.get("ignored") and not existing.get("batch_operation_id"):
                        confirmed = existing.get("is_confirmed") or row["is_confirmed"]
                        existing.update(embedding=row["embedding"], quality=row["quality"],
                                        speaker_id=row["speaker_id"] or existing.get("speaker_id"),
                                        is_confirmed=bool(confirmed) and row["quality"] >= 0.5)
                        return [self._project(existing, returning)] if returning else []
                    return []
        if conflict and table_name == "media_edits":
            if any(existing["id"] == row["id"] for existing in self.tables[table_name]):
                return []
            returning = "*"
            conflict = ""
        if conflict and table_name != "media_voice_samples":
            keys = (
                ("owner_id", "asset_id", "job_type")
                if table_name == "media_jobs"
                else ("owner_id", "asset_id", "edit_id", "language", "format", "include_background")
            )
            for existing in self.tables[table_name]:
                if all(existing.get(key) == row.get(key) for key in keys):
                    if table_name == "media_jobs" and existing.get("status") in ("succeeded", "failed"):
                        existing.update(
                            status="queued", attempts=0, error=None, claimed_at=None, worker_id=None, finished_at=None
                        )
                        if "payload = EXCLUDED.payload" in conflict:
                            existing["payload"] = row["payload"]
                    elif table_name == "media_caption_tracks" and "DO UPDATE SET content = EXCLUDED.content" in conflict:
                        existing["content"] = row["content"]
                    return []
        if table_name == "media_jobs":
            row.setdefault("status", "queued")
        elif table_name == "media_person_portraits":
            row.update(status="pending", model_version=None, error=None, updated_at=self.created)
        elif table_name == "media_speakers":
            row.setdefault("updated_at", self.created)
        self.tables[table_name].append(row)
        if not returning:
            return []
        return [self._project(row, returning)]

    def _update(self, sql: str, args: list) -> list[dict]:
        match = re.match(
            r"UPDATE (\w+) SET (.+?) WHERE (.+?)(?: RETURNING (.+))?$",
            sql,
        )
        assert match, f"Cannot parse UPDATE: {sql}"
        table_name, set_raw, where_raw, returning = match.groups()
        where_args = args[set_raw.count("%s") :]
        values = iter(args)
        changes = {}
        for assignment in set_raw.split(","):
            col, value = (part.strip() for part in assignment.split("=", 1))
            if value == "%s":
                changes[col] = next(values)
            elif value == "clock_timestamp()":
                changes[col] = self.created
            elif value == "NULL":
                changes[col] = None
            elif value in {"true", "false"}:
                changes[col] = value == "true"
            elif value.startswith("'") and value.endswith("'"):
                changes[col] = value[1:-1]
            else:
                raise NotImplementedError(f"Unsupported SET expression: {assignment}")
        matched = self._filter(self.tables[table_name], where_raw, where_args)
        for row in matched:
            row.update(changes)
        if not returning:
            return []
        return [self._project(row, returning) for row in matched]

    def _delete(self, sql: str, args: list) -> list[dict]:
        match = re.match(
            r"DELETE FROM (\w+) WHERE (.+?)(?: RETURNING (.+))?$",
            sql,
        )
        assert match, f"Cannot parse DELETE: {sql}"
        table_name, where_raw, returning = match.groups()
        matched = self._filter(self.tables[table_name], where_raw, args)
        for row in matched:
            self.tables[table_name].remove(row)
        if table_name == "media_speakers":
            deleted = {row["id"] for row in matched}
            for table in ("media_person_portraits", "media_visual_people"):
                self.tables[table][:] = [row for row in self.tables[table] if row["speaker_id"] not in deleted]
            for table in ("media_utterances", "media_speaker_decisions", "media_voice_samples"):
                for row in self.tables[table]:
                    if row.get("speaker_id") in deleted:
                        row["speaker_id"] = None
        if not returning:
            return []
        return [self._project(row, returning) for row in matched]

    def _select(self, sql: str, args: list) -> list[dict]:
        match = re.match(
            r"SELECT (.+?) FROM (\w+)"
            r"(?: WHERE (.+?))?"
            r"(?: ORDER BY (.+?))?"
            r"(?: LIMIT (%s|\d+))?"
            r"(?: OFFSET (%s|\d+))?$",
            sql,
        )
        assert match, f"Cannot parse SELECT: {sql}"
        cols_raw, table_name, where_raw, order_raw, limit_raw, offset_raw = match.groups()
        where_placeholders = where_raw.count("%s") if where_raw else 0
        where_args = args[:where_placeholders]
        tail_args = list(args[where_placeholders:])

        rows = (
            self._filter(self.tables[table_name], where_raw, where_args)
            if where_raw
            else list(self.tables[table_name])
        )
        if order_raw:
            for part in reversed([p.strip() for p in order_raw.split(",")]):
                tokens = part.split()
                field = tokens[0]
                desc = len(tokens) > 1 and tokens[1].upper() == "DESC"
                known = [r for r in rows if r.get(field) is not None]
                unknown = [r for r in rows if r.get(field) is None]
                rows = sorted(known, key=lambda r: r[field], reverse=desc) + unknown

        limit_val = None
        if limit_raw is not None:
            limit_val = tail_args.pop(0) if limit_raw == "%s" else int(limit_raw)
        offset_val = 0
        if offset_raw is not None:
            offset_val = tail_args.pop(0) if offset_raw == "%s" else int(offset_raw)

        if limit_val is not None:
            rows = rows[offset_val : offset_val + limit_val]
        elif offset_val:
            rows = rows[offset_val:]

        projected = [self._project(row, cols_raw) for row in rows]
        if cols_raw.startswith("DISTINCT "):
            return list({tuple(row.items()): row for row in projected}.values())
        return projected

    def _filter(self, rows: list[dict], where_raw: str, args: list) -> list[dict]:
        result = list(rows)
        arg_idx = 0
        collection_subquery = (
            "id IN (SELECT asset_id FROM media_collection_items WHERE owner_id = %s AND collection_id = %s)"
        )
        sentinel = "__COLLECTION_SUBQUERY__"
        normalized_where = where_raw.replace(collection_subquery, sentinel)
        for cond in [c.strip() for c in normalized_where.split(" AND ")]:
            if cond == sentinel:
                owner_id, collection_id = args[arg_idx], args[arg_idx + 1]
                arg_idx += 2
                expected = {
                    row["asset_id"]
                    for row in self.tables["media_collection_items"]
                    if row["owner_id"] == owner_id and row["collection_id"] == collection_id
                }
                result = [r for r in result if r.get("id") in expected]
            elif m := re.match(r"^(\w+)\s*=\s*ANY\(%s(?:::[\w\[\]]+)?\)$", cond):
                col = m.group(1)
                expected = set(args[arg_idx])
                arg_idx += 1
                result = [r for r in result if r.get(col) in expected]
            elif m := re.match(r"^(\w+)\s*=\s*%s$", cond):
                col = m.group(1)
                expected = args[arg_idx]
                arg_idx += 1
                result = [r for r in result if r.get(col) == expected]
            elif m := re.match(r"^(\w+)\s*=\s*'([^']*)'$", cond):
                col, expected = m.group(1), m.group(2)
                result = [r for r in result if r.get(col) == expected]
            elif m := re.fullmatch(r"(\w+) IN \((.+)\)", cond):
                col, values = m.groups()
                expected = set(re.findall(r"'([^']*)'", values))
                result = [r for r in result if r.get(col) in expected]
            elif m := re.fullmatch(r"(\w+) IS NULL", cond):
                result = [r for r in result if r.get(m[1]) is None]
            elif m := re.fullmatch(r"NOT (\w+)", cond):
                result = [r for r in result if not r.get(m[1])]
            elif cond == "quality >= 0.5":
                result = [r for r in result if r.get("quality", 1) >= 0.5]
            else:
                raise NotImplementedError(f"Unsupported WHERE condition: {cond}")
        return result

    @staticmethod
    def _project(row: dict, cols_raw: str) -> dict:
        cols_raw = cols_raw.strip().removeprefix("DISTINCT ")
        if cols_raw == "*":
            return dict(row)
        cols = [c.strip() for c in cols_raw.split(",")]
        return {
            alias or original: row.get(original, [] if original == "visible_people_ids" else None)
            for original, _, alias in (col.partition(" AS ") for col in cols)
        }
