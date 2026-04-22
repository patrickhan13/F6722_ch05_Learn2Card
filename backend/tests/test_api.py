import json
import importlib.util
import sys
from pathlib import Path

from fastapi.testclient import TestClient

API_PATH = Path(__file__).resolve().parents[1] / "api.py"
spec = importlib.util.spec_from_file_location("api", API_PATH)
if spec is None or spec.loader is None:
    raise RuntimeError("無法載入 backend/api.py")
api = importlib.util.module_from_spec(spec)
sys.modules["api"] = api
spec.loader.exec_module(api)


SAMPLE_TEXT = """
# 專案目標
專案希望把長文切成可快速吸收的知識卡片。

## 後端流程
- 先切段
- 再做摘要與關鍵詞
- 最後分群並產生卡片

結論是輸出 deck.json 提供前端顯示。
"""


def test_process_endpoint_success_writes_fixed_json(monkeypatch, tmp_path):
    output_path = tmp_path / "frontend" / "public" / "deck.json"
    monkeypatch.setattr(api, "OUTPUT_DECK_PATH", output_path)

    client = TestClient(api.app)
    response = client.post(
        "/api/process",
        json={
            "text": SAMPLE_TEXT,
            "topic_threshold": 0.6,
            "max_topics": 4,
            "max_bullets": 4,
        },
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["success"] is True
    assert payload["debug"] is None
    assert output_path.exists()

    deck = payload["deck"]
    assert set(deck.keys()) == {"paragraphs", "topics", "cards", "stats"}
    assert deck["stats"]["paragraphCount"] == len(deck["paragraphs"])
    assert deck["stats"]["topicCount"] == len(deck["topics"])
    assert deck["stats"]["cardCount"] == len(deck["cards"])

    written = json.loads(output_path.read_text(encoding="utf-8"))
    assert written == deck


def test_process_endpoint_debug_returns_intermediate_data(monkeypatch, tmp_path):
    output_path = tmp_path / "frontend" / "public" / "deck.json"
    monkeypatch.setattr(api, "OUTPUT_DECK_PATH", output_path)
    client = TestClient(api.app)

    response = client.post(
        "/api/process",
        json={"text": SAMPLE_TEXT, "debug": True},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["debug"] is not None
    assert "clusterAssignments" in payload["debug"]
    assert payload["debug"]["topicThreshold"] == 0.75


def test_process_endpoint_empty_text_returns_400():
    client = TestClient(api.app)
    response = client.post("/api/process", json={"text": "   "})

    assert response.status_code == 400
    assert "輸入為空" in response.json()["detail"]


def test_process_endpoint_missing_text_returns_400():
    client = TestClient(api.app)
    response = client.post("/api/process", json={"max_topics": 2})

    assert response.status_code == 400
    assert "輸入為空" in response.json()["detail"]


def test_process_endpoint_too_long_returns_400():
    client = TestClient(api.app)
    too_long_text = "a" * (api.MAX_INPUT_CHARS + 1)
    response = client.post("/api/process", json={"text": too_long_text})

    assert response.status_code == 400
    assert "輸入過長" in response.json()["detail"]


def test_process_text_is_deterministic():
    deck_one, _ = api.process_text(SAMPLE_TEXT)
    deck_two, _ = api.process_text(SAMPLE_TEXT)

    assert deck_one == deck_two
