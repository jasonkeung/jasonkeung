import math
import os
from functools import lru_cache
from pathlib import Path
from threading import Lock
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from PIL import Image

FACE_MODEL_VERSION = "sface_yunet_v1"
FACE_EMBEDDING_DIM = 128
MIN_MATCH_SCORE = 0.42
MIN_RUNNER_UP_MARGIN = 0.06
DETECTOR_SIZE = 640
DETECTION_THRESHOLD = 0.6
NMS_THRESHOLD = 0.3
REFERENCE_LANDMARKS = (
    (38.2946, 51.6963), (73.5318, 51.5014), (56.0252, 71.7366),
    (41.5493, 92.3655), (70.7299, 92.2041),
)


def normalize_embedding(vec) -> list[float]:
    values = list(map(float, vec))
    norm = math.hypot(*values)
    if not norm or not math.isfinite(norm):
        raise ValueError("Expected a finite nonzero face embedding")
    return [value / norm for value in values]


def _dot(a, b):
    return max(-1.0, min(1.0, math.fsum(x * y for x, y in zip(a, b, strict=True))))


def cosine_similarity(a, b) -> float:
    return _dot(normalize_embedding(a), normalize_embedding(b))


def match_face_to_people(
    face_embedding, profiles_by_speaker, *, min_score=MIN_MATCH_SCORE, min_margin=MIN_RUNNER_UP_MARGIN,
) -> dict | None:
    face = normalize_embedding(face_embedding)
    scores = [
        (speaker_id, max(_dot(face, normalize_embedding(portrait)) for portrait in portraits))
        for speaker_id, portraits in profiles_by_speaker.items() if portraits
    ]
    scores.sort(key=lambda result: result[1], reverse=True)
    if not scores:
        return None
    speaker_id, score = scores[0]
    if score < min_score or (len(scores) > 1 and score - scores[1][1] < min_margin):
        return None
    return {"speaker_id": speaker_id, "score": score}


def _detections(np, outputs):
    boxes, landmarks, scores = [], [], []
    for stride in (8, 16, 32):
        classification = outputs[f"cls_{stride}"][0, :, 0].clip(0, 1)
        objectness = outputs[f"obj_{stride}"][0, :, 0].clip(0, 1)
        confidence = np.sqrt(classification * objectness)
        indexes = np.flatnonzero(confidence >= DETECTION_THRESHOLD)
        rows, columns = np.divmod(indexes, DETECTOR_SIZE // stride)
        grid = np.column_stack((columns, rows))
        offsets = outputs[f"bbox_{stride}"][0, indexes]
        centers = (grid + offsets[:, :2]) * stride
        half_sizes = np.exp(offsets[:, 2:]) * (stride / 2)
        boxes.extend(np.column_stack((centers - half_sizes, centers + half_sizes)))
        points = outputs[f"kps_{stride}"][0, indexes].reshape(-1, 5, 2)
        landmarks.extend((points + grid[:, None, :]) * stride)
        scores.extend(confidence[indexes])
    if not scores:
        return
    boxes = np.asarray(boxes)
    areas = np.prod(boxes[:, 2:] - boxes[:, :2], axis=1)
    remaining = np.argsort(-np.asarray(scores), kind="stable")
    while remaining.size:
        best, others = remaining[0], remaining[1:]
        yield landmarks[best]
        if not others.size:
            break
        overlap = np.minimum(boxes[best, 2:], boxes[others, 2:]) - np.maximum(boxes[best, :2], boxes[others, :2])
        intersection = np.prod(overlap.clip(0), axis=1)
        iou = intersection / (areas[best] + areas[others] - intersection)
        remaining = others[iou <= NMS_THRESHOLD]


def _align(np, image, points):
    from PIL import Image

    # PIL samples the source with the inverse similarity transform.
    source = np.asarray(REFERENCE_LANDMARKS)
    source_mean, target_mean = source.mean(axis=0), points.mean(axis=0)
    centered = source - source_mean
    u, singular, vt = np.linalg.svd((points - target_mean).T @ centered)
    sign = np.array([1, np.linalg.det(u @ vt)])
    rotation = (u * sign) @ vt
    linear = rotation * ((singular @ sign) / np.sum(centered**2))
    translation = target_mean - linear @ source_mean
    affine = np.column_stack((linear, translation)).flatten()
    return image.transform((112, 112), Image.Transform.AFFINE, affine, Image.Resampling.BILINEAR)


def _tensor(np, image, *, bgr):
    pixels = np.asarray(image, dtype=np.float32)
    if bgr:
        pixels = pixels[:, :, ::-1]
    return np.ascontiguousarray(pixels.transpose(2, 0, 1)[None])


class OnnxFaceRecognizer:
    def __init__(self, detector_path, recognizer_path):
        self._paths = (detector_path, recognizer_path)
        self._sessions = None
        self._lock = Lock()

    def _load(self):
        import onnxruntime

        options = onnxruntime.SessionOptions()
        options.intra_op_num_threads = 2
        options.log_severity_level = 3
        return tuple(
            onnxruntime.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])
            for path in self._paths
        )

    def detect_and_embed(self, image: "Image.Image") -> list[list[float]]:
        import numpy as np
        from PIL import Image

        rgb = image.convert("RGB")
        scaled = rgb.copy()
        scaled.thumbnail((DETECTOR_SIZE, DETECTOR_SIZE), Image.Resampling.LANCZOS)
        canvas = Image.new("RGB", (DETECTOR_SIZE, DETECTOR_SIZE))
        canvas.paste(scaled)
        scale = np.array((rgb.width / scaled.width, rgb.height / scaled.height))
        with self._lock:
            if self._sessions is None:
                self._sessions = self._load()
            detector, recognizer = self._sessions
            names = [output.name for output in detector.get_outputs()]
            tensors = detector.run(names, {"input": _tensor(np, canvas, bgr=True)})
            faces = []
            for points in _detections(np, dict(zip(names, tensors, strict=True))):
                aligned = _align(np, rgb, points * scale)
                vector, = recognizer.run(["fc1"], {"data": _tensor(np, aligned, bgr=False)})
                faces.append(normalize_embedding(vector[0]))
            return faces


@lru_cache(maxsize=1)
def _configured_recognizer(detector, recognizer):
    return OnnxFaceRecognizer(detector, recognizer)


def configured_face_recognizer() -> OnnxFaceRecognizer | None:
    detector = os.getenv("MEDIA_FACE_DETECTOR_MODEL_PATH")
    recognizer = os.getenv("MEDIA_FACE_RECOGNIZER_MODEL_PATH")
    if detector and recognizer and Path(detector).is_file() and Path(recognizer).is_file():
        return _configured_recognizer(detector, recognizer)
    return None
