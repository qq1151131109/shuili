"""Local single-image recognition demo. No external AI API is used."""
import base64
from io import BytesIO
import math
from pathlib import Path
from threading import Lock

import numpy as np
from PIL import Image, ImageOps, UnidentifiedImageError
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from recognizer import analyze, annotate

ROOT = Path(__file__).resolve().parent
MAX_BYTES = 20 * 1024 * 1024
MAX_PIXELS = 30_000_000
SAMPLES = {"camera": "摄像头图1.jpg", "pillars": "非摄像头图1.jpg"}
LOCK = Lock()
app = FastAPI(title="水尺全自动识别 Demo")
app.mount("/static", StaticFiles(directory=ROOT / "static"), name="static")


def evaluate_threshold(result, threshold):
    if result.get("status") != "estimated" or result.get("level_m") is None:
        return "unknown"
    return "exceeded" if result["level_m"] > threshold else "below"


def recognize_bytes(data, threshold):
    if not math.isfinite(threshold) or not 0 <= threshold <= 100:
        raise HTTPException(422, "阈值必须是 0～100 之间的有限数值")
    if len(data) > MAX_BYTES:
        raise HTTPException(413, "图片不能超过 20 MB")
    try:
        with Image.open(BytesIO(data)) as image:
            if image.width * image.height > MAX_PIXELS:
                raise HTTPException(413, "图片不能超过 3000 万像素")
            rgb = np.array(ImageOps.exif_transpose(image).convert("RGB"))
        with LOCK:
            result = analyze(rgb)
            marked = annotate(rgb, result)
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError) as exc:
        raise HTTPException(422, "无法解码图片，请上传有效的 JPG、PNG 或 WebP 图片") from exc
    buffer = BytesIO()
    Image.fromarray(marked).save(buffer, format="JPEG", quality=90)
    result["annotated_image"] = "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode()
    result["threshold_m"] = threshold
    result["threshold_state"] = evaluate_threshold(result, threshold)
    return result


@app.get("/")
def home():
    return FileResponse(ROOT / "static" / "index.html")


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.get("/samples/{sample_id}")
def sample_image(sample_id: str):
    if sample_id not in SAMPLES:
        raise HTTPException(404, "样图不存在")
    return FileResponse(ROOT / SAMPLES[sample_id])


@app.post("/api/analyze-sample/{sample_id}")
def analyze_sample(sample_id: str, threshold: float = Form(0.5)):
    if sample_id not in SAMPLES:
        raise HTTPException(404, "样图不存在")
    return recognize_bytes((ROOT / SAMPLES[sample_id]).read_bytes(), threshold)


@app.post("/api/analyze")
def analyze_upload(file: UploadFile = File(...), threshold: float = Form(0.5)):
    try:
        data = file.file.read(MAX_BYTES + 1)
    finally:
        file.file.close()
    return recognize_bytes(data, threshold)
