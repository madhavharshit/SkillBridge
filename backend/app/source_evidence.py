"""Load a complete, bounded manual or an explicit inclusive page range."""
import re
from .models import KnowledgeChunk


def load_source_excerpts(db, source_id: int, first_page=None, last_page=None, max_chars=16000) -> list[dict]:
    rows = (db.query(KnowledgeChunk.text, KnowledgeChunk.source_ref, KnowledgeChunk.start_seconds)
            .filter(KnowledgeChunk.source_id == source_id)
            .order_by(KnowledgeChunk.id).yield_per(100))
    result = []
    size = 0
    for text, ref, start in rows:
        if not text.strip() or ref.lower().startswith("visual frame ·"):
            continue
        if first_page is not None:
            match = re.search(r" · page (\d+)$", ref)
            if not match or not first_page <= int(match[1]) <= last_page:
                continue
        size += len(text) + len(ref) + 20
        if size > max_chars:
            raise ValueError("The selected text exceeds the local draft limit. Select a smaller PDF page range covering one task.")
        result.append({
            "text": text, "evidence_type": "source_supported", "source_ref": ref,
            "timestamp": f"{start // 60:02d}:{start % 60:02d}" if start is not None else None,
            "source_id": source_id,
        })
    return result
