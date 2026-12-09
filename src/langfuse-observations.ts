import type {
  LangfuseObservation,
  LangfuseScore,
  LangfuseSession,
  LangfuseTrace,
} from './langfuse-client.js';

/**
 * Observations API v2 replaced the v1 `traces`, `observations` and `sessions`
 * read endpoints, which Langfuse Cloud removed on 2026-11-16 (they now answer
 * HTTP 410). Trace objects are therefore rebuilt client-side by grouping v2
 * observation rows on `traceId`.
 *
 * @see https://langfuse.com/faq/all/deprecated-api-migration
 */

/** Field groups required to rebuild trace + observation views. */
export const OBSERVATION_FIELD_GROUPS =
  'core,basic,time,io,metadata,model,usage,prompt,metrics,trace_context';

/**
 * Field groups for listing sessions and session traces. Omits the heavy
 * `io`, `metadata`, `model` and `prompt` groups: lists only need identity,
 * timing, usage/cost aggregates and trace-level attributes.
 */
export const OBSERVATION_LIST_FIELD_GROUPS = 'core,basic,time,usage,metrics,trace_context';

/** Row shape of `GET /api/public/v2/observations` for the field groups above. */
export interface ObservationV2Row {
  id: string;
  traceId?: string | null;
  startTime?: string;
  endTime?: string | null;
  projectId?: string;
  parentObservationId?: string | null;
  type?: string;
  isRootObservation?: boolean | null;
  name?: string | null;
  level?: string | null;
  statusMessage?: string | null;
  version?: string | null;
  environment?: string | null;
  userId?: string | null;
  sessionId?: string | null;
  completionStartTime?: string | null;
  input?: unknown;
  output?: unknown;
  metadata?: Record<string, unknown> | null;
  model?: string | null;
  modelParameters?: Record<string, unknown> | null;
  usageDetails?: Record<string, number> | null;
  costDetails?: Record<string, number> | null;
  totalCost?: number | null;
  promptId?: string | null;
  promptName?: string | null;
  promptVersion?: number | null;
  latency?: number | null;
  timeToFirstToken?: number | null;
  tags?: string[] | null;
  release?: string | null;
  traceName?: string | null;
}

/** v2 returns input/output as JSON strings; the v1 trace endpoints parsed them. */
export function parseIo(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value ?? undefined;
  }
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function num(value: unknown): number | undefined {
  // Number(null) and Number('') are 0, which would fake real zero values.
  if (value === null || value === undefined || value === '') {
    return undefined;
  }
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Converts a v2 row into the observation shape the panel renders. */
export function toObservation(row: ObservationV2Row): LangfuseObservation {
  const usageDetails: Record<string, number> = {};
  for (const [key, value] of Object.entries(row.usageDetails ?? {})) {
    const parsed = num(value);
    if (parsed !== undefined) {
      usageDetails[key] = parsed;
    }
  }
  const costDetails: Record<string, number> = {};
  for (const [key, value] of Object.entries(row.costDetails ?? {})) {
    const parsed = num(value);
    if (parsed !== undefined) {
      costDetails[key] = parsed;
    }
  }
  const totalCost = num(row.totalCost);
  if (totalCost !== undefined && costDetails.total === undefined) {
    costDetails.total = totalCost;
  }

  const observation: LangfuseObservation = {
    id: row.id,
    traceId: row.traceId ?? '',
    startTime: row.startTime,
    endTime: row.endTime ?? undefined,
    completionStartTime: row.completionStartTime ?? undefined,
    input: parseIo(row.input),
    output: parseIo(row.output),
    metadata: row.metadata ?? undefined,
    level: row.level ?? undefined,
    statusMessage: row.statusMessage ?? undefined,
    version: row.version ?? undefined,
    environment: row.environment ?? undefined,
    model: row.model ?? undefined,
    modelParameters: row.modelParameters ?? undefined,
    promptId: row.promptId ?? undefined,
    promptName: row.promptName ?? undefined,
    promptVersion: row.promptVersion ?? undefined,
    latency: num(row.latency),
    timeToFirstToken: num(row.timeToFirstToken),
  };
  if (row.parentObservationId) {
    observation.parentObservationId = row.parentObservationId;
  }
  if (row.name) {
    observation.name = row.name;
  }
  if (row.type) {
    observation.type = row.type;
  }

  const input = num(usageDetails.input);
  const output = num(usageDetails.output);
  const total = num(usageDetails.total) ?? (input !== undefined || output !== undefined
    ? (input ?? 0) + (output ?? 0)
    : undefined);
  if (input !== undefined || output !== undefined || total !== undefined) {
    observation.usage = { input, output, total };
  }
  if (Object.keys(usageDetails).length > 0) {
    observation.usageDetails = usageDetails;
  }
  if (Object.keys(costDetails).length > 0) {
    observation.costDetails = costDetails;
  }
  if (totalCost !== undefined) {
    observation.totalCost = totalCost;
    observation.calculatedTotalCost = totalCost;
  }
  return observation;
}

/**
 * Picks the observation standing in for the trace itself: the SDK-marked root
 * first, then a row without a resolvable parent, then the earliest row.
 */
function pickRoot(rows: ObservationV2Row[]): ObservationV2Row | undefined {
  const ids = new Set(rows.map((row) => row.id));
  return (
    rows.find((row) => row.isRootObservation === true)
    ?? rows.find((row) => !row.parentObservationId || !ids.has(row.parentObservationId))
    ?? [...rows].sort((a, b) => Date.parse(a.startTime ?? '') - Date.parse(b.startTime ?? ''))[0]
  );
}

function timeRange(rows: ObservationV2Row[]): { start?: number; end?: number } {
  let start: number | undefined;
  let end: number | undefined;
  for (const row of rows) {
    const rowStart = row.startTime ? Date.parse(row.startTime) : NaN;
    const rowEnd = row.endTime ? Date.parse(row.endTime) : NaN;
    if (Number.isFinite(rowStart) && (start === undefined || rowStart < start)) {
      start = rowStart;
    }
    if (Number.isFinite(rowEnd) && (end === undefined || rowEnd > end)) {
      end = rowEnd;
    }
  }
  return { start, end };
}

/** Builds one trace from the rows that share its traceId (aggregates included). */
function buildTrace(traceId: string, rows: ObservationV2Row[]): LangfuseTrace {
  const root = pickRoot(rows);
  const first = rows[0];
  const { start, end } = timeRange(rows);

  let costSum = 0;
  let costFound = false;
  const usage = { input: 0, output: 0, total: 0 };
  let usageFound = false;
  for (const row of rows) {
    // totalCost is the summary field; costDetails.total is the same number when present.
    const rowCost = num(row.totalCost) ?? num(row.costDetails?.total);
    if (rowCost !== undefined) {
      costSum += rowCost;
      costFound = true;
    }
    const input = num(row.usageDetails?.input);
    const output = num(row.usageDetails?.output);
    if (input !== undefined || output !== undefined) {
      usageFound = true;
      usage.input += input ?? 0;
      usage.output += output ?? 0;
      usage.total += (input ?? 0) + (output ?? 0);
    }
  }

  const trace: LangfuseTrace = {
    id: traceId,
    // buildSessionUrl derives the project id from htmlPath.
    htmlPath: first?.projectId ? `/project/${first.projectId}/traces/${traceId}` : undefined,
    name: root?.traceName ?? first?.traceName ?? root?.name ?? undefined,
    timestamp: start !== undefined ? new Date(start).toISOString() : undefined,
    sessionId: first?.sessionId ?? undefined,
    userId: first?.userId ?? undefined,
    release: first?.release ?? undefined,
    version: root?.version ?? undefined,
    environment: first?.environment ?? undefined,
    input: parseIo(root?.input),
    output: parseIo(root?.output),
    metadata: root?.metadata ?? undefined,
    tags: first?.tags ?? undefined,
    public: false,
  };
  if (start !== undefined && end !== undefined && end >= start) {
    trace.latency = (end - start) / 1000;
  }
  if (costFound) {
    trace.totalCost = costSum;
  }
  if (usageFound) {
    trace.usage = usage;
  }
  return trace;
}

/** Groups rows by traceId and returns traces ordered newest-first. */
export function rowsToTraces(rows: ObservationV2Row[]): LangfuseTrace[] {
  const groups = new Map<string, ObservationV2Row[]>();
  for (const row of rows) {
    if (!row.traceId) {
      continue;
    }
    const group = groups.get(row.traceId);
    if (group) {
      group.push(row);
    } else {
      groups.set(row.traceId, [row]);
    }
  }

  const traces: LangfuseTrace[] = [];
  for (const [traceId, group] of groups) {
    traces.push(buildTrace(traceId, group));
  }
  return traces.sort((a, b) => (Date.parse(b.timestamp ?? '') || 0) - (Date.parse(a.timestamp ?? '') || 0));
}

/** Builds a single trace with every observation attached. */
export function rowsToTrace(
  traceId: string,
  rows: ObservationV2Row[],
): LangfuseTrace & { observations: LangfuseObservation[] } {
  const trace = buildTrace(traceId, rows);
  return { ...trace, observations: rows.map(toObservation) };
}

/** Groups rows by sessionId and returns sessions ordered newest-first. */
export function rowsToSessions(rows: ObservationV2Row[]): LangfuseSession[] {
  const groups = new Map<string, ObservationV2Row[]>();
  for (const row of rows) {
    if (!row.sessionId) {
      continue;
    }
    const group = groups.get(row.sessionId);
    if (group) {
      group.push(row);
    } else {
      groups.set(row.sessionId, [row]);
    }
  }

  const sessions: LangfuseSession[] = [];
  for (const [sessionId, group] of groups) {
    const { start } = timeRange(group);
    const session: LangfuseSession = {
      id: sessionId,
      createdAt: start !== undefined
        ? new Date(start).toISOString()
        : (group[0]?.startTime ?? new Date().toISOString()),
      environment: group[0]?.environment ?? undefined,
    };
    if (group[0]?.projectId) {
      session.projectId = group[0].projectId;
    }
    sessions.push(session);
  }
  return sessions.sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
}

/**
 * Maps a v3 scores row onto the score shape the panel renders.
 *
 * v3 carries `value` polymorphically (number | boolean | string) and nests the
 * target in `subject`, so the numeric and string halves are split here: the
 * renderer calls `.toFixed()` on `value` for numeric scores only.
 */
export function toScore(row: Record<string, unknown>): LangfuseScore {
  const subject = (row.subject ?? undefined) as
    | { kind?: string; id?: string; traceId?: string | null }
    | undefined;
  const value = row.value;
  const numericValue = typeof value === 'number' && Number.isFinite(value) ? value : null;
  const stringValue = typeof value === 'string'
    ? value
    : typeof value === 'boolean'
      ? String(value)
      : null;

  return {
    id: typeof row.id === 'string' ? row.id : '',
    name: typeof row.name === 'string' ? row.name : '',
    // Trace-scoped scores hang the trace id on subject.id; observation-scoped
    // ones carry it on subject.traceId.
    traceId: subject?.traceId ?? (subject?.kind === 'trace' ? subject.id : undefined),
    observationId: subject?.kind === 'observation' ? (subject.id ?? null) : null,
    value: numericValue ?? (typeof value === 'boolean' ? (value ? 1 : 0) : null),
    stringValue,
    dataType: typeof row.dataType === 'string' ? row.dataType : undefined,
    comment: typeof row.comment === 'string' ? row.comment : null,
    source: typeof row.source === 'string' ? row.source : undefined,
    timestamp: typeof row.timestamp === 'string'
      ? row.timestamp
      : (typeof row.createdAt === 'string' ? row.createdAt : undefined),
  };
}
