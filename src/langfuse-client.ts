import * as https from 'https';
import * as http from 'http';
import {
  isMissingEndpointError,
  isRetryableLangfuseNetworkError,
  langfuseHostCandidates,
  normalizeLangfuseHost,
} from './langfuse-hosts.js';
import {
  OBSERVATION_FIELD_GROUPS,
  OBSERVATION_LIST_FIELD_GROUPS,
  ObservationV2Row,
  rowsToSessions,
  rowsToTrace,
  rowsToTraces,
  toScore,
} from './langfuse-observations.js';

export interface LangfuseConfig {
  host: string;
  publicKey: string;
  secretKey: string;
}

export interface LangfuseTrace {
  id: string;
  name?: string;
  timestamp?: string;
  sessionId?: string;
  userId?: string;
  release?: string;
  version?: string;
  environment?: string;
  input?: unknown;
  output?: unknown;
  /**
   * Langfuse stores metadata as a JSON-encoded string when set via the Python
   * OTel SDK. The REST API may return either a raw string or a parsed object
   * depending on the Langfuse version.
   */
  metadata?: string | Record<string, unknown>;
  tags?: string[];
  latency?: number;
  totalCost?: number;
  htmlPath?: string;
  public?: boolean;
  usage?: {
    input?: number;
    output?: number;
    total?: number;
  };
  scores?: LangfuseScore[];
  observations?: LangfuseObservation[];
}

export interface LangfuseSession {
  id: string;
  createdAt: string;
  projectId?: string;
  environment?: string;
  traces?: LangfuseTrace[];
}

export interface LangfuseScore {
  id: string;
  name: string;
  traceId?: string;
  observationId?: string | null;
  value?: number | null;
  stringValue?: string | null;
  dataType?: string;
  comment?: string | null;
  source?: string;
  timestamp?: string;
}

export interface LangfuseObservation {
  id: string;
  traceId: string;
  parentObservationId?: string;
  name?: string;
  type?: string;
  startTime?: string;
  endTime?: string;
  completionStartTime?: string;
  timeToFirstToken?: number;
  input?: unknown;
  output?: unknown;
  metadata?: Record<string, unknown>;
  level?: string;
  statusMessage?: string;
  version?: string;
  environment?: string;
  model?: string;
  modelParameters?: Record<string, unknown>;
  promptId?: string;
  promptName?: string;
  promptVersion?: number;
  usage?: {
    input?: number;
    output?: number;
    total?: number;
    unit?: string;
  };
  usageDetails?: Record<string, number>;
  calculatedInputCost?: number;
  calculatedOutputCost?: number;
  calculatedTotalCost?: number;
  /** Prefer over deprecated calculatedTotalCost when present. */
  totalCost?: number;
  /** Per-metric USD costs; `total` key is the aggregated cost when present. */
  costDetails?: Record<string, number>;
  latency?: number;
}

const DEFAULT_HOST = 'http://127.0.0.1:3000';
const DEFAULT_PUBLIC_KEY = 'pk-lf-local-dev';
const DEFAULT_SECRET_KEY = 'sk-lf-local-dev';
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const TRACE_LIST_LOOKBACK_DAYS = 30;
const OBSERVATION_FULL_PAGE_SIZE = 100;
const OBSERVATION_LIST_PAGE_SIZE = 1000;
const FULL_TRACE_MAX_PAGES = 50;
const SESSION_MAX_PAGES = 10;
const RECENT_SESSIONS_MAX_PAGES = 10;

type ApiGeneration = 'modern' | 'legacy';

/** Returns default Langfuse configuration for local development. */
export function defaultLangfuseConfig(): LangfuseConfig {
  return {
    host: DEFAULT_HOST,
    publicKey: DEFAULT_PUBLIC_KEY,
    secretKey: DEFAULT_SECRET_KEY,
  };
}

/** Builds a fully populated Langfuse config from any partial source, trimming and falling back to defaults. */
export function buildLangfuseConfig(source: {
  host?: string | null;
  publicKey?: string | null;
  secretKey?: string | null;
}): LangfuseConfig {
  const defaults = defaultLangfuseConfig();
  return {
    host: source.host?.trim() || defaults.host,
    publicKey: source.publicKey?.trim() || defaults.publicKey,
    secretKey: source.secretKey?.trim() || defaults.secretKey,
  };
}

/** Lightweight Langfuse REST client that avoids adding the full SDK as a dependency. */
export class LangfuseClient {
  private readonly _hosts: string[];
  private readonly _authHeader: string;
  private _activeHostIndex = 0;
  private _apiGeneration: ApiGeneration | undefined;

  constructor(config: LangfuseConfig) {
    this._hosts = langfuseHostCandidates(config.host);
    const credentials = Buffer.from(`${config.publicKey}:${config.secretKey}`).toString('base64');
    this._authHeader = `Basic ${credentials}`;
  }

  /** Returns the host that last served a successful request. */
  get activeHost(): string {
    return this._hosts[this._activeHostIndex] ?? normalizeLangfuseHost(this._hosts[0] ?? DEFAULT_HOST);
  }

  /**
   * Fetches the traces of one session.
   *
   * Uses the Observations API v2 with a lightweight field set (no input/output),
   * since callers only need trace ids, aggregates and timestamps; the payload of
   * each trace is loaded by `fetchFullTrace`. Falls back to the v1 sessions and
   * traces endpoints on servers that do not expose v2.
   */
  async fetchSessionTraces(sessionId: string): Promise<LangfuseTrace[]> {
    return this._withLegacyFallback(
      async () => {
        const rows = await this._fetchObservationRows({
          sessionId,
          fields: OBSERVATION_LIST_FIELD_GROUPS,
          pageSize: OBSERVATION_LIST_PAGE_SIZE,
          maxPages: SESSION_MAX_PAGES,
        });
        return rowsToTraces(rows);
      },
      () => this._fetchSessionTracesLegacy(sessionId),
    );
  }

  /**
   * Fetches the most recent sessions for the configured project, newest-first.
   *
   * Sessions are derived from observations in a bounded time window. The v2
   * endpoint always sorts by `startTime` descending, so the first pages hold the
   * most recent activity. Falls back to the v1 sessions endpoint on servers that
   * do not expose v2.
   */
  async fetchRecentSessions(limit = 10): Promise<LangfuseSession[]> {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    return this._withLegacyFallback(
      async () => {
        const toStartTime = new Date().toISOString();
        const fromStartTime = new Date(
          Date.now() - TRACE_LIST_LOOKBACK_DAYS * 24 * 60 * 60 * 1000,
        ).toISOString();
        const rows = await this._fetchObservationRows({
          fromStartTime,
          toStartTime,
          fields: OBSERVATION_LIST_FIELD_GROUPS,
          pageSize: OBSERVATION_LIST_PAGE_SIZE,
          maxPages: RECENT_SESSIONS_MAX_PAGES,
          stopWhen: (collected) => rowsToSessions(collected).length >= safeLimit,
        });
        return rowsToSessions(rows).slice(0, safeLimit);
      },
      () => this._fetchRecentSessionsLegacy(safeLimit),
    );
  }

  /**
   * Fetches a single trace by ID with all of its observations and scores.
   *
   * Observations come from v2 filtered on traceId, which returns every
   * observation recorded against that trace. Scores live on a separate
   * endpoint now; failing to load them must not hide the trace itself. Falls
   * back to `GET /api/public/traces/{traceId}` on servers that do not expose v2.
   */
  async fetchFullTrace(traceId: string): Promise<LangfuseTrace & { observations: LangfuseObservation[] }> {
    return this._withLegacyFallback(
      async () => {
        const rows = await this._fetchObservationRows({
          traceId,
          fields: OBSERVATION_FIELD_GROUPS,
          pageSize: OBSERVATION_FULL_PAGE_SIZE,
          maxPages: FULL_TRACE_MAX_PAGES,
        });
        if (rows.length === 0) {
          throw new Error(`Langfuse trace ${traceId} has no observations`);
        }
        const trace = rowsToTrace(traceId, rows);
        try {
          trace.scores = await this._fetchScores(traceId);
        } catch {
          trace.scores = undefined;
        }
        return trace;
      },
      () => this._fetchFullTraceLegacy(traceId),
    );
  }

  /**
   * Runs the Observations API v2 strategy and, when the server does not expose
   * that endpoint (404 on self-hosted deployments older than Langfuse v4),
   * switches this client to the v1 strategy for the rest of its lifetime.
   */
  private async _withLegacyFallback<T>(modern: () => Promise<T>, legacy: () => Promise<T>): Promise<T> {
    if (this._apiGeneration === 'legacy') {
      return legacy();
    }
    try {
      const result = await modern();
      this._apiGeneration = 'modern';
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (this._apiGeneration === 'modern' || !isMissingEndpointError(message)) {
        throw err;
      }
      this._apiGeneration = 'legacy';
      return legacy();
    }
  }

  /** v1: traces of a session via the sessions endpoint, then the traces list. */
  private async _fetchSessionTracesLegacy(sessionId: string): Promise<LangfuseTrace[]> {
    const session = await this._getWithFallback(
      `/api/public/sessions/${encodeURIComponent(sessionId)}`,
    ).then(
      (data) => data as unknown as LangfuseSession,
      () => undefined,
    );
    if (session && Array.isArray(session.traces) && session.traces.length > 0) {
      return session.traces;
    }
    return this._fetchSessionTracesListLegacy(sessionId);
  }

  /** v1: traces list endpoint with a bounded date range. */
  private async _fetchSessionTracesListLegacy(sessionId: string): Promise<LangfuseTrace[]> {
    const fromTimestamp = new Date(
      Date.now() - TRACE_LIST_LOOKBACK_DAYS * 24 * 60 * 60 * 1000,
    ).toISOString();
    const data = await this._getWithFallback(
      `/api/public/traces?sessionId=${encodeURIComponent(sessionId)}`
      + `&limit=50&fromTimestamp=${encodeURIComponent(fromTimestamp)}`,
    );
    return (data?.data ?? []) as LangfuseTrace[];
  }

  /** v1: recent sessions list. */
  private async _fetchRecentSessionsLegacy(limit: number): Promise<LangfuseSession[]> {
    const data = await this._getWithFallback(`/api/public/sessions?limit=${limit}&page=1`);
    return (data?.data ?? []) as LangfuseSession[];
  }

  /** v1: single trace endpoint, which embeds observations and scores. */
  private async _fetchFullTraceLegacy(
    traceId: string,
  ): Promise<LangfuseTrace & { observations: LangfuseObservation[] }> {
    const data = await this._getWithFallback(`/api/public/traces/${encodeURIComponent(traceId)}`);
    return data as unknown as LangfuseTrace & { observations: LangfuseObservation[] };
  }

  /**
   * Loads the scores attached to a trace (best effort, feature is additive).
   *
   * `fields=subject,details` is required: without it v3 returns no subject, so
   * scores cannot be matched to a trace or observation, and no comment.
   */
  private async _fetchScores(traceId: string): Promise<LangfuseScore[]> {
    const scores: LangfuseScore[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;

    for (let page = 0; page < 5; page++) {
      const params = new URLSearchParams({ traceId, limit: '100', fields: 'subject,details' });
      if (cursor) { params.set('cursor', cursor); }
      const data = await this._getWithFallback(`/api/public/v3/scores?${params.toString()}`);
      for (const row of (data?.data ?? []) as Array<Record<string, unknown>>) {
        scores.push(toScore(row));
      }

      const nextCursor = (data?.meta as { cursor?: string | null } | undefined)?.cursor ?? undefined;
      if (!nextCursor || seenCursors.has(nextCursor)) {
        break;
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }

    return scores;
  }

  /**
   * Drains `GET /api/public/v2/observations` for one query.
   *
   * Pages continue while `meta.cursor` is set: a page may be empty or short and
   * still have more rows behind it. A repeated cursor or maxPages ends the loop.
   */
  private async _fetchObservationRows(query: {
    traceId?: string;
    sessionId?: string;
    fromStartTime?: string;
    toStartTime?: string;
    fields: string;
    pageSize: number;
    maxPages: number;
    stopWhen?: (rows: ObservationV2Row[]) => boolean;
  }): Promise<ObservationV2Row[]> {
    const rows: ObservationV2Row[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;

    for (let page = 0; page < query.maxPages; page++) {
      const params = new URLSearchParams();
      params.set('fields', query.fields);
      params.set('limit', String(query.pageSize));
      if (query.fromStartTime) { params.set('fromStartTime', query.fromStartTime); }
      if (query.toStartTime) { params.set('toStartTime', query.toStartTime); }
      if (query.traceId) { params.set('traceId', query.traceId); }
      if (query.sessionId) { params.set('sessionId', query.sessionId); }
      if (cursor) { params.set('cursor', cursor); }

      const data = await this._getWithFallback(`/api/public/v2/observations?${params.toString()}`);
      rows.push(...((data?.data ?? []) as ObservationV2Row[]));

      const nextCursor = (data?.meta as { cursor?: string | null } | undefined)?.cursor ?? undefined;
      if (!nextCursor || seenCursors.has(nextCursor)) {
        break;
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
      if (query.stopWhen?.(rows)) {
        break;
      }
    }

    return rows;
  }

  private async _getWithFallback(path: string): Promise<Record<string, unknown>> {
    let lastError: Error | undefined;

    for (let hostIndex = 0; hostIndex < this._hosts.length; hostIndex++) {
      this._activeHostIndex = hostIndex;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          return await this._get(path);
        } catch (err) {
          const error = err instanceof Error ? err : new Error(String(err));
          lastError = error;
          const retryable = isRetryableLangfuseNetworkError(error.message);
          if (!retryable || attempt === 1) {
            break;
          }
        }
      }
    }

    throw lastError ?? new Error('Langfuse request failed');
  }

  private _get(path: string): Promise<Record<string, unknown>> {
    const host = this._hosts[this._activeHostIndex];
    return new Promise((resolve, reject) => {
      const url = `${host}${path}`;
      const parsed = new URL(url);
      const isHttps = parsed.protocol === 'https:';
      const options: http.RequestOptions = {
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: 'GET',
        headers: {
          'Authorization': this._authHeader,
          'Accept': 'application/json',
          'Content-Type': 'application/json',
        },
      };

      const transport = isHttps ? https : http;
      const req = transport.request(options, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode && res.statusCode >= 400) {
            reject(new Error(`Langfuse API error ${res.statusCode}: ${body.slice(0, 300)}`));
            return;
          }
          try {
            resolve(JSON.parse(body) as Record<string, unknown>);
          } catch {
            reject(new Error(`Failed to parse Langfuse response: ${body.slice(0, 200)}`));
          }
        });
      });

      req.on('error', (err: Error) => reject(new Error(`Langfuse request failed: ${err.message}`)));
      req.setTimeout(DEFAULT_REQUEST_TIMEOUT_MS, () => {
        req.destroy();
        reject(new Error(`Langfuse request timed out after ${DEFAULT_REQUEST_TIMEOUT_MS / 1000}s`));
      });
      req.end();
    });
  }
}
