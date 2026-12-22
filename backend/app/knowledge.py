"""Organization-scoped multilingual FAISS retrieval with exact term reranking."""
from collections import Counter
from dataclasses import dataclass
from functools import lru_cache
from heapq import nlargest
import json
import math
from threading import RLock

import faiss
import numpy as np
from sqlalchemy.orm import Session

from .config import EMBEDDING_MODEL
from .evidence import identifiers, terms
from .models import KnowledgeChunk, Source


@lru_cache(maxsize=1)
def get_embedder():
    from sentence_transformers import SentenceTransformer
    return SentenceTransformer(EMBEDDING_MODEL)


@dataclass(frozen=True)
class Entry:
    chunk_id: int
    source_id: int
    kind: str
    tokens: set
    codes: set


class KnowledgeIndex:
    def __init__(self):
        self.snapshots = {}
        self._lock = RLock()

    def rebuild(self, db: Session):
        with self._lock:
            self._build(db)

    def _build(self, db):
        entries, groups = [], {}
        rows = (db.query(KnowledgeChunk, Source.source_type)
                .join(Source, Source.id == KnowledgeChunk.source_id)
                .order_by(KnowledgeChunk.id))
        for chunk, kind in rows:
            if not chunk.text.strip() or (chunk.source_ref or '').lower().startswith("visual frame ·"):
                continue
            pos = len(entries)
            entries.append(Entry(chunk.id, chunk.source_id, kind, terms(chunk.text), identifiers(chunk.text)))
            try:
                vector = np.asarray(json.loads(chunk.embedding_json), dtype="float32")
                if vector.ndim == 1 and vector.size and np.isfinite(vector).all() and np.linalg.norm(vector):
                    groups.setdefault(vector.size, []).append((pos, vector))
            except (TypeError, ValueError, OverflowError):
                continue  # Legacy or damaged embeddings remain available to exact text search.
        indexes = {}
        for size, group in groups.items():
            matrix = np.stack([v for _, v in group])
            faiss.normalize_L2(matrix)
            index = faiss.IndexFlatIP(size)
            index.add(matrix)
            indexes[size] = (index, [p for p, _ in group])
        self.snapshots[db.info.get("org_id")] = entries, indexes

    def add_chunks(self, db: Session, rows: list[KnowledgeChunk]):
        if not rows:
            return
        vectors = get_embedder().encode([row.text for row in rows], convert_to_numpy=True, normalize_embeddings=True)
        for row, vector in zip(rows, vectors, strict=True):
            row.embedding_json = json.dumps(vector.astype(float).tolist())
        db.commit()
        with self._lock:
            self.snapshots.pop(db.info.get("org_id"), None)

    def search(self, db: Session, query: str, top_k: int = 5, source_type: str | None = None,
               source_id: int | None = None):
        org = db.info.get("org_id")
        with self._lock:
            if org not in self.snapshots:
                self._build(db)
            entries, indexes = self.snapshots[org]
        pool = {i: row for i, row in enumerate(entries)
                if (source_id is None or row.source_id == source_id)
                and (not source_type or row.kind == source_type)}
        if not pool or not query.strip() or top_k < 1:
            return []
        scores = {}
        if indexes:
            vector = get_embedder().encode([query], convert_to_numpy=True, normalize_embeddings=True).astype("float32")
            if vector.shape[1] in indexes:
                index, positions = indexes[vector.shape[1]]
                values, matches = index.search(vector, index.ntotal)
                scores = {positions[p]: float(score) for p, score in zip(matches[0], values[0])
                          if p >= 0 and positions[p] in pool}
        words, codes = terms(query), identifiers(query)
        freq = Counter(word for row in pool.values() for word in words & row.tokens)
        weights = {word: math.log1p(len(pool) / count) for word, count in freq.items()}
        total = sum(weights.values()) or 1

        def rank(i):
            row = pool[i]
            overlap = sum(weights[w] for w in words & row.tokens) / total
            # An exact equipment code outranks a semantically similar but different model.
            exact = len(words) >= 2 and words.issubset(row.tokens)
            return len(codes & row.codes), exact, scores.get(i, 0) + 0.25 * overlap, -row.chunk_id

        candidates = (i for i in pool if i in scores or words & pool[i].tokens)
        ids = [pool[i].chunk_id for i in nlargest(top_k, candidates, key=rank)]
        if not ids:
            return []
        rows = db.query(KnowledgeChunk).filter(KnowledgeChunk.id.in_(ids)).all()
        by_id = {row.id: row for row in rows}
        return [by_id[i] for i in ids if i in by_id]


knowledge_index = KnowledgeIndex()
