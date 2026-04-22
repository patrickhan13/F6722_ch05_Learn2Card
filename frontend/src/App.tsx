import { ChangeEvent, useCallback, useEffect, useMemo, useState } from "react";
import { Card, Deck, Topic } from "./types";
import "./App.css";

type TopicFilter = "all" | string;
type ViewMode = "sequence" | "pagination";
type BannerTone = "success" | "error" | "info";

interface BannerState {
  tone: BannerTone;
  message: string;
}

interface ProcessPayload {
  text: string;
  topic_threshold: number;
  max_topics: number;
  max_bullets: number;
  debug: boolean;
}

interface ProcessResponse {
  message?: string;
  detail?: string;
}

const BACKEND_ENDPOINT = "http://127.0.0.1:8000/api/process";
const REQUEST_TIMEOUT_MS = 30000;
const DEFAULT_TOPIC_THRESHOLD = 0.75;
const DEFAULT_MAX_TOPICS = 5;
const DEFAULT_MAX_BULLETS = 5;

const isObjectRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const getRecord = (value: unknown, message: string): Record<string, unknown> => {
  if (!isObjectRecord(value)) {
    throw new Error(message);
  }
  return value;
};

const getArray = (value: unknown, message: string): unknown[] => {
  if (!Array.isArray(value)) {
    throw new Error(message);
  }
  return value;
};

const getString = (value: unknown, message: string): string => {
  if (typeof value !== "string") {
    throw new Error(message);
  }
  return value;
};

const getNumber = (value: unknown, message: string): number => {
  if (typeof value !== "number" || Number.isNaN(value)) {
    throw new Error(message);
  }
  return value;
};

const validateDeckSchema = (rawDeck: unknown): Deck => {
  const deckRecord = getRecord(rawDeck, "deck.json 格式錯誤：根層必須是 JSON 物件。");
  const paragraphs = getArray(deckRecord.paragraphs, "deck.json 格式錯誤：paragraphs 必須為陣列。");
  const topics = getArray(deckRecord.topics, "deck.json 格式錯誤：topics 必須為陣列。");
  const cards = getArray(deckRecord.cards, "deck.json 格式錯誤：cards 必須為陣列。");
  const statsRecord = getRecord(deckRecord.stats, "deck.json 格式錯誤：stats 必須為物件。");

  paragraphs.forEach((paragraphValue, index) => {
    const paragraph = getRecord(
      paragraphValue,
      `deck.json 格式錯誤：paragraphs[${index}] 必須為物件。`,
    );
    getString(paragraph.id, `deck.json 格式錯誤：paragraphs[${index}].id 必須為字串。`);
    getString(paragraph.text, `deck.json 格式錯誤：paragraphs[${index}].text 必須為字串。`);
    getString(
      paragraph.summary,
      `deck.json 格式錯誤：paragraphs[${index}].summary 必須為字串。`,
    );

    const keywords = getArray(
      paragraph.keywords,
      `deck.json 格式錯誤：paragraphs[${index}].keywords 必須為字串陣列。`,
    );
    keywords.forEach((keywordValue, keywordIndex) => {
      getString(
        keywordValue,
        `deck.json 格式錯誤：paragraphs[${index}].keywords[${keywordIndex}] 必須為字串。`,
      );
    });

    getNumber(
      paragraph.sourceIndex,
      `deck.json 格式錯誤：paragraphs[${index}].sourceIndex 必須為數字。`,
    );
  });

  const paragraphIds = new Set(
    paragraphs.map((paragraphValue, index) => {
      const paragraph = getRecord(
        paragraphValue,
        `deck.json 格式錯誤：paragraphs[${index}] 必須為物件。`,
      );
      return getString(
        paragraph.id,
        `deck.json 格式錯誤：paragraphs[${index}].id 必須為字串。`,
      );
    }),
  );

  topics.forEach((topicValue, index) => {
    const topic = getRecord(
      topicValue,
      `deck.json 格式錯誤：topics[${index}] 必須為物件。`,
    );
    getString(topic.id, `deck.json 格式錯誤：topics[${index}].id 必須為字串。`);
    getString(topic.title, `deck.json 格式錯誤：topics[${index}].title 必須為字串。`);

    const memberIds = getArray(
      topic.memberIds,
      `deck.json 格式錯誤：topics[${index}].memberIds 必須為字串陣列。`,
    );

    memberIds.forEach((memberIdValue, memberIndex) => {
      const memberId = getString(
        memberIdValue,
        `deck.json 格式錯誤：topics[${index}].memberIds[${memberIndex}] 必須為字串。`,
      );
      if (!paragraphIds.has(memberId)) {
        throw new Error(
          `deck.json 格式錯誤：topics[${index}].memberIds 含不存在的段落 id：${memberId}。`,
        );
      }
    });
  });

  const topicIds = new Set(
    topics.map((topicValue, index) => {
      const topic = getRecord(
        topicValue,
        `deck.json 格式錯誤：topics[${index}] 必須為物件。`,
      );
      return getString(topic.id, `deck.json 格式錯誤：topics[${index}].id 必須為字串。`);
    }),
  );

  cards.forEach((cardValue, index) => {
    const card = getRecord(
      cardValue,
      `deck.json 格式錯誤：cards[${index}] 必須為物件。`,
    );
    getString(card.id, `deck.json 格式錯誤：cards[${index}].id 必須為字串。`);
    const cardTopicId = getString(
      card.topicId,
      `deck.json 格式錯誤：cards[${index}].topicId 必須為字串。`,
    );
    getString(card.title, `deck.json 格式錯誤：cards[${index}].title 必須為字串。`);

    const bullets = getArray(
      card.bullets,
      `deck.json 格式錯誤：cards[${index}].bullets 必須為 1 到 5 筆字串。`,
    );
    if (bullets.length < 1 || bullets.length > 5) {
      throw new Error(`deck.json 格式錯誤：cards[${index}].bullets 必須為 1 到 5 筆字串。`);
    }
    bullets.forEach((bulletValue, bulletIndex) => {
      getString(
        bulletValue,
        `deck.json 格式錯誤：cards[${index}].bullets[${bulletIndex}] 必須為字串。`,
      );
    });

    if (!topicIds.has(cardTopicId)) {
      throw new Error(
        `deck.json 格式錯誤：cards[${index}].topicId 找不到對應主題。`,
      );
    }
  });

  const paragraphCount = getNumber(
    statsRecord.paragraphCount,
    "deck.json 格式錯誤：stats.paragraphCount 必須為數字。",
  );
  const topicCount = getNumber(
    statsRecord.topicCount,
    "deck.json 格式錯誤：stats.topicCount 必須為數字。",
  );
  const cardCount = getNumber(
    statsRecord.cardCount,
    "deck.json 格式錯誤：stats.cardCount 必須為數字。",
  );

  if (paragraphCount !== paragraphs.length) {
    throw new Error("deck.json 格式錯誤：stats.paragraphCount 與 paragraphs 數量不一致。");
  }
  if (topicCount !== topics.length) {
    throw new Error("deck.json 格式錯誤：stats.topicCount 與 topics 數量不一致。");
  }
  if (cardCount !== cards.length) {
    throw new Error("deck.json 格式錯誤：stats.cardCount 與 cards 數量不一致。");
  }

  return rawDeck as Deck;
};

const clampThreshold = (value: number): number => {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    return DEFAULT_TOPIC_THRESHOLD;
  }
  return Number(value.toFixed(2));
};

const normalizeIntParam = (
  rawValue: string,
  min: number,
  max: number,
  fallback: number,
  label: string,
  warnings: string[],
): number => {
  const parsedValue = Number(rawValue);
  if (!Number.isInteger(parsedValue) || parsedValue < min || parsedValue > max) {
    warnings.push(`${label} 超出範圍，已改用預設值 ${fallback}。`);
    return fallback;
  }
  return parsedValue;
};

const isTxtOrMdFile = (fileName: string): boolean => /\.(txt|md)$/i.test(fileName);

const App = () => {
  const [deck, setDeck] = useState<Deck | null>(null);
  const [deckError, setDeckError] = useState<string | null>(null);
  const [isDeckLoading, setIsDeckLoading] = useState(true);
  const [isDeckReloading, setIsDeckReloading] = useState(false);
  const [currentTopicId, setCurrentTopicId] = useState<TopicFilter>("all");
  const [currentCardIndex, setCurrentCardIndex] = useState(0);
  const [viewMode, setViewMode] = useState<ViewMode>("sequence");

  const [inputText, setInputText] = useState("");
  const [selectedFileName, setSelectedFileName] = useState("");
  const [topicThreshold, setTopicThreshold] = useState(DEFAULT_TOPIC_THRESHOLD);
  const [maxTopicsInput, setMaxTopicsInput] = useState(String(DEFAULT_MAX_TOPICS));
  const [maxBulletsInput, setMaxBulletsInput] = useState(String(DEFAULT_MAX_BULLETS));
  const [debugEnabled, setDebugEnabled] = useState(false);

  const [banner, setBanner] = useState<BannerState | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [allowRetry, setAllowRetry] = useState(false);

  const loadDeck = useCallback(
    async (mode: "initial" | "reload" = "reload"): Promise<Deck> => {
      if (mode === "initial") {
        setIsDeckLoading(true);
      } else {
        setIsDeckReloading(true);
      }

      try {
        const response = await fetch("/deck.json", { cache: "no-store" });
        if (!response.ok) {
          throw new Error(
            "無法載入 deck.json，請確認 frontend/public/deck.json 是否存在。",
          );
        }

        let jsonData: unknown;
        try {
          jsonData = await response.json();
        } catch (_error) {
          throw new Error("deck.json 解析失敗，請確認檔案內容為合法 JSON。");
        }

        const validatedDeck = validateDeckSchema(jsonData);
        setDeck(validatedDeck);
        setDeckError(null);
        setCurrentTopicId((prevTopicId) => {
          if (
            prevTopicId !== "all" &&
            !validatedDeck.topics.some((topic) => topic.id === prevTopicId)
          ) {
            return "all";
          }
          return prevTopicId;
        });

        return validatedDeck;
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : "載入卡片資料失敗，請稍後再試。";
        setDeckError(message);
        throw error;
      } finally {
        if (mode === "initial") {
          setIsDeckLoading(false);
        } else {
          setIsDeckReloading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    void loadDeck("initial");
  }, [loadDeck]);

  const visibleCards = useMemo(() => {
    if (!deck) {
      return [];
    }
    if (currentTopicId === "all") {
      return deck.cards;
    }
    return deck.cards.filter((card: Card) => card.topicId === currentTopicId);
  }, [currentTopicId, deck]);

  useEffect(() => {
    setCurrentCardIndex((prevIndex) => {
      if (visibleCards.length === 0) {
        return 0;
      }
      return Math.min(prevIndex, visibleCards.length - 1);
    });
  }, [visibleCards.length]);

  const totalCards = visibleCards.length;
  const currentCard = visibleCards[currentCardIndex];

  const resolveTopicTitle = () => {
    if (!deck) {
      return "全部主題";
    }
    if (currentTopicId === "all" && !currentCard) {
      return "全部主題";
    }
    const topicId =
      currentTopicId === "all" ? currentCard?.topicId : currentTopicId;
    const topic = deck.topics.find((item: Topic) => item.id === topicId);
    return topic?.title || "未命名主題";
  };

  const handleTopicChange = (topicId: TopicFilter) => {
    setCurrentTopicId(topicId);
    setCurrentCardIndex(0);
  };

  const handlePrev = () => {
    setCurrentCardIndex((prev) => Math.max(prev - 1, 0));
  };

  const handleNext = () => {
    setCurrentCardIndex((prev) => Math.min(prev + 1, totalCards - 1));
  };

  const disablePrev = totalCards === 0 || currentCardIndex === 0;
  const disableNext = totalCards === 0 || currentCardIndex >= totalCards - 1;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
        return;
      }

      const target = event.target as HTMLElement | null;
      if (
        target &&
        ["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(target.tagName)
      ) {
        return;
      }

      if (event.key === "ArrowLeft" && !disablePrev) {
        event.preventDefault();
        handlePrev();
      }

      if (event.key === "ArrowRight" && !disableNext) {
        event.preventDefault();
        handleNext();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [disableNext, disablePrev, totalCards]);

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }

    if (!isTxtOrMdFile(file.name)) {
      setBanner({
        tone: "error",
        message: "檔案格式錯誤：僅接受 .txt 或 .md 檔案。",
      });
      event.target.value = "";
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const loadedText =
        typeof reader.result === "string" ? reader.result : "";
      setInputText(loadedText);
      setSelectedFileName(file.name);
      setBanner({
        tone: "info",
        message: `已讀取檔案：${file.name}，可直接點擊「生成卡片」。`,
      });
    };
    reader.onerror = () => {
      setBanner({
        tone: "error",
        message: "檔案讀取失敗，請確認檔案編碼為 UTF-8。",
      });
    };
    reader.readAsText(file, "utf-8");
  };

  const extractBackendErrorMessage = async (response: Response) => {
    try {
      const parsedBody = (await response.json()) as ProcessResponse | { detail?: string };
      if (typeof parsedBody.detail === "string" && parsedBody.detail.trim()) {
        return parsedBody.detail;
      }
      if (
        "message" in parsedBody &&
        typeof parsedBody.message === "string" &&
        parsedBody.message.trim()
      ) {
        return parsedBody.message;
      }
    } catch (_error) {
      // 保留 fallback 邏輯
    }

    return `HTTP ${response.status} ${response.statusText}`;
  };

  const submitProcessRequest = async () => {
    const textContent = inputText.trim();
    if (!textContent) {
      setBanner({
        tone: "error",
        message: "請先輸入文字或上傳檔案內容，才能生成卡片。",
      });
      return;
    }

    const warnings: string[] = [];
    const payload: ProcessPayload = {
      text: textContent,
      topic_threshold: clampThreshold(topicThreshold),
      max_topics: normalizeIntParam(
        maxTopicsInput,
        1,
        10,
        DEFAULT_MAX_TOPICS,
        "最大主題數",
        warnings,
      ),
      max_bullets: normalizeIntParam(
        maxBulletsInput,
        1,
        5,
        DEFAULT_MAX_BULLETS,
        "每卡摘要數",
        warnings,
      ),
      debug: debugEnabled,
    };

    setIsSubmitting(true);
    setAllowRetry(false);
    setBanner({
      tone: "info",
      message: "處理中，正在等待 Backend 回應...",
    });

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => {
      controller.abort();
    }, REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(BACKEND_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!response.ok) {
        const backendMessage = await extractBackendErrorMessage(response);
        if (response.status === 400) {
          throw new Error(`請求參數錯誤：${backendMessage}`);
        }
        if (response.status >= 500) {
          throw new Error(`Backend 處理失敗：${backendMessage}`);
        }
        throw new Error(backendMessage);
      }

      let processResponse: ProcessResponse | null = null;
      try {
        processResponse = (await response.json()) as ProcessResponse;
      } catch (_error) {
        processResponse = null;
      }

      const updatedDeck = await loadDeck();
      const warningText =
        warnings.length > 0
          ? `${warnings.join(" ")} `
          : "";
      const backendText =
        processResponse?.message && processResponse.message.trim()
          ? ` ${processResponse.message}`
          : "";

      setBanner({
        tone: "success",
        message: `${warningText}已成功產生 ${updatedDeck.stats.cardCount} 張卡片。${backendText}`,
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        setAllowRetry(true);
        setBanner({
          tone: "error",
          message: "請求逾時：Backend 處理時間過久，請稍後重試。",
        });
        return;
      }

      if (error instanceof TypeError) {
        setBanner({
          tone: "error",
          message:
            "無法連接到 Backend，請確認 Backend 服務已啟動（http://127.0.0.1:8000）。",
        });
        return;
      }

      setBanner({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "網路連線失敗，請檢查網路狀態後再試。",
      });
    } finally {
      window.clearTimeout(timeoutId);
      setIsSubmitting(false);
    }
  };

  const handleReloadCards = async () => {
    try {
      await loadDeck();
      setBanner({
        tone: "success",
        message: "已重新載入 deck.json 卡片資料。",
      });
    } catch (_error) {
      setBanner({
        tone: "error",
        message:
          "重新載入失敗，請確認 deck.json 格式正確且 Backend 有成功輸出資料。",
      });
    }
  };

  return (
    <div className="app">
      <div className="app-shell">
        <header className="app-header">
            <div className="app-title">文件歸納切卡機 · Demo UI Shell</div>
            <div className="app-subtitle">資料來源：frontend/public/deck.json</div>
        </header>

        <div className="main-layout">
          <aside className="sidebar">
            <section className="panel">
              <div className="panel-title">文字輸入</div>
              <label className="field-label" htmlFor="source-file">
                上傳 .txt / .md 檔案
              </label>
              <input
                id="source-file"
                type="file"
                accept=".txt,.md"
                onChange={handleFileChange}
                className="file-input"
              />
              {selectedFileName ? (
                <div className="hint-text">目前檔案：{selectedFileName}</div>
              ) : (
                <div className="hint-text">尚未選擇檔案，可直接貼上文字。</div>
              )}

              <label className="field-label" htmlFor="source-text">
                或直接貼上純文字
              </label>
              <textarea
                id="source-text"
                className="text-input"
                rows={8}
                value={inputText}
                onChange={(event) => setInputText(event.target.value)}
                placeholder="請輸入要分析的純文字內容..."
              />
            </section>

            <section className="panel">
              <div className="panel-title">處理參數</div>
              <label className="field-label" htmlFor="threshold-range">
                分群閾值（topic_threshold）：{topicThreshold.toFixed(2)}
              </label>
              <input
                id="threshold-range"
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={topicThreshold}
                onChange={(event) => setTopicThreshold(Number(event.target.value))}
              />
              <div className="hint-text">數值越高，分群通常越細。</div>

              <div className="input-row">
                <div className="input-group">
                  <label className="field-label" htmlFor="max-topics">
                    最大主題數（max_topics）
                  </label>
                  <input
                    id="max-topics"
                    type="number"
                    min={1}
                    max={10}
                    value={maxTopicsInput}
                    onChange={(event) => setMaxTopicsInput(event.target.value)}
                  />
                </div>
                <div className="input-group">
                  <label className="field-label" htmlFor="max-bullets">
                    每卡摘要數（max_bullets）
                  </label>
                  <input
                    id="max-bullets"
                    type="number"
                    min={1}
                    max={5}
                    value={maxBulletsInput}
                    onChange={(event) => setMaxBulletsInput(event.target.value)}
                  />
                </div>
              </div>

              <label className="checkbox-field" htmlFor="debug-enabled">
                <input
                  id="debug-enabled"
                  type="checkbox"
                  checked={debugEnabled}
                  onChange={(event) => setDebugEnabled(event.target.checked)}
                />
                <span>啟用除錯模式（debug）</span>
              </label>
            </section>

            <section className="panel panel-static">
              <div className="panel-title">統計資訊</div>
              <div className="stats-grid">
                <div className="stat-item">
                  <div className="stat-label">段落數</div>
                  <div className="stat-value">
                    {deck?.stats.paragraphCount ?? 0}
                  </div>
                </div>
                <div className="stat-item">
                  <div className="stat-label">主題數</div>
                  <div className="stat-value">{deck?.stats.topicCount ?? 0}</div>
                </div>
                <div className="stat-item">
                  <div className="stat-label">卡片數</div>
                  <div className="stat-value">{deck?.stats.cardCount ?? 0}</div>
                </div>
              </div>
            </section>

            <section className="panel">
              <div className="panel-title">主題列表</div>
              <div className="topics-list">
                <button
                  className={`topic-button ${
                    currentTopicId === "all" ? "active" : ""
                  }`}
                  onClick={() => handleTopicChange("all")}
                >
                  全部主題
                </button>
                {(deck?.topics ?? []).map((topic: Topic) => (
                  <button
                    key={topic.id}
                    className={`topic-button ${
                      currentTopicId === topic.id ? "active" : ""
                    }`}
                    onClick={() => handleTopicChange(topic.id)}
                  >
                    {topic.title || "未命名主題"}
                  </button>
                ))}
              </div>
            </section>
          </aside>

          <main className="main-panel">
            <div className="action-bar">
              <button
                className="nav-button"
                onClick={submitProcessRequest}
                disabled={isSubmitting || isDeckReloading}
              >
                {isSubmitting ? "生成中..." : "生成卡片"}
              </button>
              <button
                className="secondary-button"
                onClick={handleReloadCards}
                disabled={isSubmitting || isDeckReloading}
              >
                {isDeckReloading ? "重新載入中..." : "重新載入卡片"}
              </button>
              <label className="mode-label" htmlFor="view-mode">
                瀏覽模式
              </label>
              <select
                id="view-mode"
                value={viewMode}
                onChange={(event) => setViewMode(event.target.value as ViewMode)}
                className="mode-select"
              >
                <option value="sequence">序列翻卡</option>
                <option value="pagination">分頁瀏覽</option>
              </select>
              {allowRetry ? (
                <button
                  className="secondary-button"
                  onClick={submitProcessRequest}
                  disabled={isSubmitting || isDeckReloading}
                >
                  重試生成
                </button>
              ) : null}
            </div>

            {banner ? (
              <div className={`message-banner ${banner.tone}`}>{banner.message}</div>
            ) : null}

            {deckError ? <div className="message-banner error">{deckError}</div> : null}

            {isDeckLoading && !deck ? (
              <div className="empty-state">載入 deck.json 中...</div>
            ) : totalCards === 0 ? (
              <div className="empty-state">
                目前沒有卡片可顯示（可能是資料尚未產生）。
              </div>
            ) : (
              <div className="card-viewer">
              <div className="card-meta">
                <div className="card-topic">
                  <span className="card-topic-text">{resolveTopicTitle()}</span>
                  <span className="card-counter">
                    第 {currentCardIndex + 1} 張 / 共 {totalCards} 張
                  </span>
                </div>
              </div>

                <div className="card">
                  <h2 className="card-title">
                    {currentCard?.title || "未命名卡片"}
                  </h2>
                  {currentCard?.bullets?.length ? (
                    <ul className="card-bullets">
                      {currentCard.bullets.map((bullet: string, idx: number) => (
                        <li key={idx}>{bullet}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="card-empty">（此卡片目前沒有內容）</p>
                  )}
                </div>

                <div className="controls">
                  <button
                    className="nav-button"
                    onClick={handlePrev}
                    disabled={disablePrev}
                  >
                    ← 上一張
                  </button>
                  <button
                    className="nav-button"
                    onClick={handleNext}
                    disabled={disableNext}
                  >
                    下一張 →
                  </button>
                </div>

                {viewMode === "pagination" ? (
                  <div className="pagination">
                    {visibleCards.map((card, index) => (
                      <button
                        key={card.id}
                        className={`page-button ${
                          index === currentCardIndex ? "active" : ""
                        }`}
                        onClick={() => setCurrentCardIndex(index)}
                      >
                        {index + 1}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            )}
          </main>
        </div>
      </div>
    </div>
  );
};

export default App;


