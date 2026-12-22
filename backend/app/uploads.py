"""Bounded file handling for authenticated source ingestion."""
from pathlib import Path
import json
import math
import subprocess
import uuid

from fastapi import HTTPException
from pypdf import PdfReader

from .config import UPLOAD_DIR

MEDIA = {
    ".mp4": "mov", ".m4v": "mov", ".mov": "mov", ".m4a": "mov",
    ".mkv": "matroska", ".webm": "matroska", ".wav": "wav", ".mp3": "mp3",
}


def inspect_media(path):
    # Restrict input demuxers to standalone media. Reject playlists and
    # external streams before exposing the file to Whisper or frame workers.
    try:
        result = subprocess.run([
            "ffprobe", "-v", "error", "-protocol_whitelist", "file",
            "-format_whitelist", "mov,matroska,wav,mp3",
            "-show_entries", "format=format_name,duration:stream=codec_type,width,height",
            "-of", "json", str(path),
        ], capture_output=True, timeout=30, check=True)
        data = json.loads(result.stdout)
        fmt = data["format"]
        streams = data.get("streams", [])
        if MEDIA[path.suffix] not in fmt["format_name"].split(",") or not any(
                s["codec_type"] in {"audio", "video"} for s in streams):
            raise ValueError
        seconds = float(fmt.get("duration", 0))
        if not math.isfinite(seconds) or seconds <= 0:
            raise ValueError
        if seconds > 4 * 3600 or any(s.get("width", 0) * s.get("height", 0) > 33554432 for s in streams):
            raise HTTPException(413, "Media must be at most four hours and 32 megapixels per frame.")
        return any(s["codec_type"] == "audio" for s in streams)
    except (subprocess.SubprocessError, ValueError, KeyError, TypeError) as exc:
        raise HTTPException(400, "Invalid media or the format does not match its extension.") from exc


def pdf_entries(path, filename, splitter):
    entries = []
    try:
        with path.open("rb") as stream:
            if b"%PDF-" not in stream.read(1024):
                raise ValueError
            stream.seek(0)
            reader = PdfReader(stream)
            if reader.is_encrypted:
                raise HTTPException(400, "Upload an unencrypted PDF.")
            if len(reader.pages) > 1500:
                raise HTTPException(413, "Split PDFs larger than 1,500 pages before uploading.")
            for number, page in enumerate(reader.pages, 1):
                text = " ".join((page.extract_text() or "").split())
                for chunk in splitter.split_text(text):
                    entries.append({"text": chunk, "source_ref": f"{filename} · page {number}"})
                    if len(entries) > 5000:
                        raise HTTPException(413, "Split this document into smaller files before indexing.")
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(400, "Could not read the PDF. Check the file and try again.") from exc
    if not entries:
        raise HTTPException(400, "No extractable text found. Upload a text-readable PDF.")
    return entries


def receive(file, splitter=None):
    name = Path((file.filename or "").replace("\\", "/")).name
    suffix = Path(name).suffix.lower()
    document = splitter is not None
    if not name.isprintable() or len(name) > 255 or suffix not in ({".pdf"} if document else MEDIA):
        raise HTTPException(400, "Unsupported file type or invalid filename.")
    path = UPLOAD_DIR / (uuid.uuid4().hex + suffix)
    limit = 30 if document else 200
    try:
        with path.open("xb") as output:
            while block := file.file.read(1024 * 1024):
                if output.tell() + len(block) > limit * 1024 * 1024:
                    raise HTTPException(413, f"Upload limit is {limit} MB.")
                output.write(block)
        if document:
            return name, path, pdf_entries(path, name, splitter)
        return name, path, inspect_media(path)
    except Exception:
        path.unlink(missing_ok=True)
        raise
