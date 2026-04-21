from __future__ import annotations

import hashlib
import json
import math
import re
from collections import Counter
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

MAX_INPUT_CHARS = 30_000
EMBEDDING_DIMENSION = 128
DEFAULT_TOPIC_THRESHOLD = 0.75
DEFAULT_MAX_TOPICS = 5
DEFAULT_MAX_BULLETS = 5

ROOT_DIR = Path(__file__).resolve().parent.parent
OUTPUT_DECK_PATH = ROOT_DIR / "frontend" / "public" / "deck.json"

STOPWORDS = {
    "and",
    "are",
    "for",
    "from",
    "the",
    "this",
    "that",
    "with",
    "you",
    "your",
    "have",
    "has",
    "在",
    "是",
    "與",
    "及",
    "或",
    "和",
    "並",
    "將",
    "可",
    "把",
    "由",
    "對",
    "於",
}


class ProcessRequest(BaseModel):
    text: str = Field(..., description="輸入純文字內容")
    topic_threshold: float = Field(
        DEFAULT_TOPIC_THRESHOLD,
        ge=0.0,
        le=1.0,
        description="語意分群閾值",
    )
    max_topics: int = Field(DEFAULT_MAX_TOPICS, ge=1, description="最大主題數")
    max_bullets: int = Field(DEFAULT_MAX_BULLETS, ge=1, le=5, description="每卡 bullet 上限")
    debug: bool = Field(False, description="是否輸出除錯資料")

    @field_validator("text")
    @classmethod
    def validate_text(cls, value: str) -> str:
        if not isinstance(value, str):
            raise ValueError("輸入格式錯誤：text 必須是字串。")
        if not value.strip():
            raise ValueError("輸入為空：請提供非空的純文字字串。")
        if len(value) > MAX_INPUT_CHARS:
            raise ValueError(
                f"輸入過長：目前上限為 {MAX_INPUT_CHARS} 字元，實際為 {len(value)}。"
            )
        return value


class ParagraphModel(BaseModel):
    id: str
    text: str
    summary: str
    keywords: list[str]
    sourceIndex: int


class TopicModel(BaseModel):
    id: str
    title: str
    memberIds: list[str]


class CardModel(BaseModel):
    id: str
    topicId: str
    title: str
    bullets: list[str]


class StatsModel(BaseModel):
    paragraphCount: int
    topicCount: int
    cardCount: int


class DeckModel(BaseModel):
    paragraphs: list[ParagraphModel]
    topics: list[TopicModel]
    cards: list[CardModel]
    stats: StatsModel


class ProcessResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    success: bool
    message: str
    stats: StatsModel
    deck: DeckModel
    debug: dict[str, Any] | None = None


def split_paragraphs(text: str) -> list[dict[str, Any]]:
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    paragraphs: list[str] = []
    buffer: list[str] = []

    def flush_buffer() -> None:
        if not buffer:
            return
        joined = " ".join(part.strip() for part in buffer if part.strip()).strip()
        if joined:
            paragraphs.append(joined)
        buffer.clear()

    for raw_line in lines:
        line = raw_line.strip()
        if not line:
            flush_buffer()
            continue

        if re.match(r"^#{1,6}\s+", line):
            flush_buffer()
            heading = re.sub(r"^#{1,6}\s+", "", line).strip()
            if heading:
                paragraphs.append(heading)
            continue

        if re.match(r"^[-*+]\s+", line) or re.match(r"^\d+[.)]\s+", line):
            flush_buffer()
            item = re.sub(r"^([-*+]|\d+[.)])\s+", "", line).strip()
            if item:
                paragraphs.append(item)
            continue

        buffer.append(line)

    flush_buffer()

    if not paragraphs:
        raise ValueError("無法切分出任何段落：請確認輸入文字內容。")

    return [
        {
            "id": f"p{idx + 1}",
            "text": paragraph,
            "sourceIndex": idx,
        }
        for idx, paragraph in enumerate(paragraphs)
    ]


def normalize_whitespace(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def summarize_text(text: str, max_length: int = 60) -> str:
    normalized = normalize_whitespace(text)
    sentence_candidates = [
        candidate.strip()
        for candidate in re.split(r"[。！？!?；;]", normalized)
        if candidate.strip()
    ]
    summary = sentence_candidates[0] if sentence_candidates else normalized
    if len(summary) <= max_length:
        return summary
    return f"{summary[: max_length - 3]}..."


def tokenize(text: str) -> list[str]:
    candidates = re.findall(r"[\u4e00-\u9fff]{2,}|[A-Za-z][A-Za-z0-9_-]{2,}", text.lower())
    return [token for token in candidates if token not in STOPWORDS]


def extract_keywords(text: str, max_keywords: int = 5) -> list[str]:
    tokens = tokenize(text)
    if not tokens:
        compact = normalize_whitespace(text)
        fallback = compact[: min(len(compact), 8)] or "重點"
        return [fallback]

    first_seen: dict[str, int] = {}
    for idx, token in enumerate(tokens):
        first_seen.setdefault(token, idx)

    token_counts = Counter(tokens)
    ranked_tokens = sorted(
        token_counts.items(),
        key=lambda item: (-item[1], first_seen[item[0]], item[0]),
    )
    keywords = [token for token, _ in ranked_tokens[:max_keywords]]
    return keywords or ["重點"]


def hash_vector(text: str, dimension: int = EMBEDDING_DIMENSION) -> list[float]:
    vector = [0.0] * dimension
    tokens = tokenize(text)
    if not tokens:
        tokens = [normalize_whitespace(text)[:16] or "empty"]

    for token in tokens:
        digest = hashlib.sha1(token.encode("utf-8")).hexdigest()
        bucket = int(digest[:8], 16) % dimension
        sign = 1.0 if int(digest[8:10], 16) % 2 == 0 else -1.0
        vector[bucket] += sign

    norm = math.sqrt(sum(value * value for value in vector))
    if norm == 0:
        return vector
    return [value / norm for value in vector]


def cosine_similarity(vector_a: list[float], vector_b: list[float]) -> float:
    if not vector_a or not vector_b:
        return 0.0
    return sum(a * b for a, b in zip(vector_a, vector_b))


def mean_vector(vectors: list[list[float]]) -> list[float]:
    if not vectors:
        return []
    dimension = len(vectors[0])
    merged = [0.0] * dimension
    for vector in vectors:
        for index, value in enumerate(vector):
            merged[index] += value
    count = float(len(vectors))
    return [value / count for value in merged]


def build_topic_title(paragraphs: list[dict[str, Any]]) -> str:
    keyword_counter: Counter[str] = Counter()
    for paragraph in paragraphs:
        keyword_counter.update(paragraph["keywords"])
    if keyword_counter:
        title, _ = sorted(keyword_counter.items(), key=lambda item: (-item[1], item[0]))[0]
        return title[:30]
    return summarize_text(paragraphs[0]["summary"], max_length=30)


def cluster_paragraphs(
    paragraphs: list[dict[str, Any]],
    topic_threshold: float,
    max_topics: int,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    if not paragraphs:
        return [], {"assignments": [], "similarities": []}

    clusters: list[dict[str, Any]] = []
    similarities: list[dict[str, Any]] = []

    for paragraph in paragraphs:
        vector = hash_vector(f'{paragraph["summary"]} {" ".join(paragraph["keywords"])}')
        paragraph["embedding"] = vector

        if not clusters:
            clusters.append({"members": [paragraph], "centroid": vector[:]})
            similarities.append(
                {"paragraphId": paragraph["id"], "clusterIndex": 0, "score": 1.0}
            )
            continue

        best_cluster_index = 0
        best_similarity = -1.0
        for cluster_index, cluster in enumerate(clusters):
            score = cosine_similarity(vector, cluster["centroid"])
            if score > best_similarity:
                best_similarity = score
                best_cluster_index = cluster_index

        if best_similarity >= topic_threshold:
            target_cluster = clusters[best_cluster_index]
            target_cluster["members"].append(paragraph)
            target_cluster["centroid"] = mean_vector(
                [member["embedding"] for member in target_cluster["members"]]
            )
            similarities.append(
                {
                    "paragraphId": paragraph["id"],
                    "clusterIndex": best_cluster_index,
                    "score": round(best_similarity, 4),
                }
            )
            continue

        if len(clusters) < max_topics:
            clusters.append({"members": [paragraph], "centroid": vector[:]})
            similarities.append(
                {
                    "paragraphId": paragraph["id"],
                    "clusterIndex": len(clusters) - 1,
                    "score": round(best_similarity, 4),
                }
            )
            continue

        fallback_cluster = clusters[best_cluster_index]
        fallback_cluster["members"].append(paragraph)
        fallback_cluster["centroid"] = mean_vector(
            [member["embedding"] for member in fallback_cluster["members"]]
        )
        similarities.append(
            {
                "paragraphId": paragraph["id"],
                "clusterIndex": best_cluster_index,
                "score": round(best_similarity, 4),
            }
        )

    sorted_clusters = sorted(
        clusters,
        key=lambda cluster: min(member["sourceIndex"] for member in cluster["members"]),
    )

    topics: list[dict[str, Any]] = []
    for index, cluster in enumerate(sorted_clusters, start=1):
        ordered_members = sorted(cluster["members"], key=lambda member: member["sourceIndex"])
        topics.append(
            {
                "id": f"t{index}",
                "title": build_topic_title(ordered_members),
                "memberIds": [member["id"] for member in ordered_members],
                "members": ordered_members,
            }
        )

    return topics, {"assignments": similarities}


def build_bullets(paragraphs: list[dict[str, Any]], max_bullets: int) -> list[str]:
    unique_bullets: list[str] = []
    seen = set()

    for paragraph in paragraphs:
        summary = paragraph["summary"]
        if summary not in seen:
            unique_bullets.append(summary)
            seen.add(summary)
        if len(unique_bullets) >= max_bullets:
            break

    if len(unique_bullets) < min(3, max_bullets):
        keyword_pool: list[str] = []
        for paragraph in paragraphs:
            for keyword in paragraph["keywords"]:
                if keyword not in keyword_pool:
                    keyword_pool.append(keyword)
        if keyword_pool:
            keyword_bullet = f"關鍵詞：{', '.join(keyword_pool[:5])}"
            if keyword_bullet not in seen and len(unique_bullets) < max_bullets:
                unique_bullets.append(keyword_bullet)

    if not unique_bullets:
        unique_bullets.append(paragraphs[0]["summary"])

    return unique_bullets[:max_bullets]


def build_cards(topics: list[dict[str, Any]], max_bullets: int) -> list[dict[str, Any]]:
    cards: list[dict[str, Any]] = []
    card_index = 1

    for topic in topics:
        members = topic["members"]
        chunks: list[tuple[str, list[dict[str, Any]]]] = [(topic["title"], members)]
        if len(members) > 8:
            split_index = math.ceil(len(members) / 2)
            chunks = [
                (f'{topic["title"]}（上）', members[:split_index]),
                (f'{topic["title"]}（下）', members[split_index:]),
            ]

        for card_title, chunk_members in chunks:
            cards.append(
                {
                    "id": f"c{card_index}",
                    "topicId": topic["id"],
                    "title": card_title,
                    "bullets": build_bullets(chunk_members, max_bullets=max_bullets),
                }
            )
            card_index += 1

    return cards


def write_deck_json(deck: dict[str, Any], output_path: Path | None = None) -> None:
    target_path = output_path or OUTPUT_DECK_PATH
    target_path.parent.mkdir(parents=True, exist_ok=True)
    with target_path.open("w", encoding="utf-8", newline="\n") as output_file:
        json.dump(deck, output_file, ensure_ascii=False, indent=2, sort_keys=True)
        output_file.write("\n")


def process_text(
    text: str,
    topic_threshold: float = DEFAULT_TOPIC_THRESHOLD,
    max_topics: int = DEFAULT_MAX_TOPICS,
    max_bullets: int = DEFAULT_MAX_BULLETS,
) -> tuple[dict[str, Any], dict[str, Any]]:
    paragraphs = split_paragraphs(text)
    for paragraph in paragraphs:
        paragraph["summary"] = summarize_text(paragraph["text"])
        paragraph["keywords"] = extract_keywords(paragraph["text"])

    topics, cluster_debug = cluster_paragraphs(
        paragraphs=paragraphs,
        topic_threshold=topic_threshold,
        max_topics=max_topics,
    )

    cards = build_cards(topics=topics, max_bullets=max_bullets)

    deck = {
        "paragraphs": [
            {
                "id": paragraph["id"],
                "text": paragraph["text"],
                "summary": paragraph["summary"],
                "keywords": paragraph["keywords"],
                "sourceIndex": paragraph["sourceIndex"],
            }
            for paragraph in paragraphs
        ],
        "topics": [
            {
                "id": topic["id"],
                "title": topic["title"],
                "memberIds": topic["memberIds"],
            }
            for topic in topics
        ],
        "cards": cards,
    }

    deck["stats"] = {
        "paragraphCount": len(deck["paragraphs"]),
        "topicCount": len(deck["topics"]),
        "cardCount": len(deck["cards"]),
    }

    debug_data = {
        "topicThreshold": topic_threshold,
        "maxTopics": max_topics,
        "maxBullets": max_bullets,
        "clusterAssignments": cluster_debug["assignments"],
    }
    return deck, debug_data


app = FastAPI(title="Agent A Backend API", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(
    _: Request,
    error: RequestValidationError,
) -> JSONResponse:
    details = error.errors()
    if details:
        first_error = details[0]
        error_type = first_error.get("type", "")
        error_loc = first_error.get("loc", ())
        if "missing" in error_type and "text" in error_loc:
            message = "輸入為空：請提供非空的純文字字串。"
        else:
            message = first_error.get("msg", "請檢查請求參數。").replace(
                "Value error, ", ""
            )
    else:
        message = "請檢查請求參數。"
    return JSONResponse(status_code=400, content={"detail": message})


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/api/process", response_model=ProcessResponse)
def process_endpoint(payload: ProcessRequest) -> ProcessResponse:
    try:
        deck, debug_data = process_text(
            text=payload.text,
            topic_threshold=payload.topic_threshold,
            max_topics=payload.max_topics,
            max_bullets=payload.max_bullets,
        )
        write_deck_json(deck)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except Exception as error:  # pragma: no cover - 防止未預期錯誤破壞 API 合約
        raise HTTPException(
            status_code=500,
            detail=f"處理失敗：{error}",
        ) from error

    return ProcessResponse(
        success=True,
        message=f"處理完成，已輸出至 {OUTPUT_DECK_PATH}",
        stats=StatsModel(**deck["stats"]),
        deck=DeckModel(**deck),
        debug=debug_data if payload.debug else None,
    )
