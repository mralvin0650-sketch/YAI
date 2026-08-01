const BASE_URL = "https://platform.liner.com/api/v1/tools/search";

export class LinerError extends Error {
  constructor(message, { status = 500, code = "LINER_ERROR", retryAfter = null } = {}) {
    super(message);
    this.name = "LinerError";
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function normalizeResult(result = {}) {
  return {
    title: result.title || "제목 없음",
    url: result.url || "",
    hostname: result.hostname || "",
    faviconUrl: result.favicon_url || result.faviconUrl || "",
    description: result.description || "",
    date: result.date || "",
    citationCount: result.citation_count ?? result.citationCount ?? null,
    authors: Array.isArray(result.authors) ? result.authors : [],
    journal: result.journal || "",
  };
}

export class LinerClient {
  constructor({ apiKey = process.env.LINER_API_KEY, fetchImpl = globalThis.fetch, maxRetries = 0 } = {}) {
    this.apiKey = apiKey;
    this.fetch = fetchImpl;
    this.maxRetries = maxRetries;
  }

  get configured() {
    return Boolean(this.apiKey);
  }

  async search(mode, query, options = {}) {
    if (!this.configured) {
      throw new LinerError("LINER_API_KEY가 설정되지 않았습니다.", {
        status: 503,
        code: "MISSING_LINER_KEY",
      });
    }
    if (!['web', 'scholar'].includes(mode)) {
      throw new LinerError(`지원하지 않는 검색 모드: ${mode}`, {
        status: 400,
        code: "INVALID_MODE",
      });
    }

    const body = {
      query,
      lang: options.lang || (mode === 'web' ? 'ko' : 'en'),
      max_results: Math.min(20, Math.max(1, options.maxResults || 6)),
    };
    if (mode === 'web') {
      body.country_code = options.countryCode || 'kr';
      if (options.dateRange) body.date_range = options.dateRange;
    }

    const timeoutMs = Math.min(20_000, Math.max(250, Number(options.timeoutMs) || 12_000));
    const maxRetries = Math.min(2, Math.max(0, Number.isFinite(Number(options.maxRetries)) ? Number(options.maxRetries) : this.maxRetries));
    let attempt = 0;
    while (attempt <= maxRetries) {
      let response;
      try {
        response = await this.fetch(`${BASE_URL}/${mode}`, {
          method: 'POST',
          headers: {
            'x-api-key': this.apiKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        if (attempt < maxRetries) {
          await wait(450 * 2 ** attempt);
          attempt += 1;
          continue;
        }
        const timedOut = error?.name === 'AbortError' || error?.name === 'TimeoutError';
        throw new LinerError(`LINER 연결 실패: ${error.message}`, {
          status: timedOut ? 504 : 502,
          code: timedOut ? 'LINER_TIMEOUT' : 'NETWORK_ERROR',
        });
      }

      const payload = await response.json().catch(() => ({}));
      if (response.ok) {
        return {
          requestId: payload.request_id || payload.requestId || '',
          totalCount: payload.total_count ?? payload.totalCount ?? payload.results?.length ?? 0,
          results: (payload.results || []).map(normalizeResult),
        };
      }

      const retryable = [429, 500, 502].includes(response.status);
      if (retryable && attempt < maxRetries) {
        const retryAfter = Number(response.headers.get('retry-after'));
        await wait(Number.isFinite(retryAfter) ? retryAfter * 1_000 : 450 * 2 ** attempt);
        attempt += 1;
        continue;
      }

      throw new LinerError(
        payload.message || payload.error?.message || `LINER API 오류 (${response.status})`,
        {
          status: response.status,
          code: payload.code || payload.error?.code || "LINER_API_ERROR",
          retryAfter: response.headers.get('retry-after'),
        },
      );
    }
  }
}
