import { describe, it, expect, vi, beforeEach } from 'vitest';
import { LangfuseClient } from '../langfuse-client.js';
import type { ObservationV2Row } from '../langfuse-observations.js';

function makeClient(): LangfuseClient {
  return new LangfuseClient({
    host: 'http://127.0.0.1:3000',
    publicKey: 'pk-test',
    secretKey: 'sk-test',
  });
}

type GetSpy = { _get: (path: string) => Promise<Record<string, unknown>> };

/** Stubs `_get` and records every requested path. */
function stubPaths(
  client: LangfuseClient,
  handler: (path: string) => Record<string, unknown>,
): { calls: string[] } {
  const calls: string[] = [];
  vi.spyOn(client as unknown as GetSpy, '_get').mockImplementation(async (path: string) => {
    calls.push(path);
    return handler(path);
  });
  return { calls };
}

function queryOf(path: string): URLSearchParams {
  return new URLSearchParams(path.split('?')[1] ?? '');
}

function row(overrides: Partial<ObservationV2Row>): ObservationV2Row {
  return {
    id: 'obs-1',
    traceId: 'trace-1',
    startTime: '2026-01-01T00:00:00.000Z',
    endTime: '2026-01-01T00:00:02.000Z',
    type: 'SPAN',
    ...overrides,
  };
}

describe('LangfuseClient.fetchSessionTraces', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('reads observations v2 instead of the removed sessions endpoint', async () => {
    const client = makeClient();
    const { calls } = stubPaths(client, () => ({ data: [row({})], meta: {} }));
    await client.fetchSessionTraces('my-session-123');

    expect(calls[0].startsWith('/api/public/v2/observations?')).toBe(true);
    expect(queryOf(calls[0]).get('sessionId')).toBe('my-session-123');
    expect(queryOf(calls[0]).get('fields')).toContain('basic');
  });

  it('requests a lightweight field set without input/output in large pages', async () => {
    const client = makeClient();
    const { calls } = stubPaths(client, () => ({ data: [row({})], meta: {} }));
    await client.fetchSessionTraces('my-session-123');

    const query = queryOf(calls[0]);
    expect(query.get('fields')?.split(',')).not.toContain('io');
    expect(query.get('fields')?.split(',')).toContain('usage');
    expect(query.get('limit')).toBe('1000');
  });

  it('URL-encodes the session id', async () => {
    const client = makeClient();
    const { calls } = stubPaths(client, () => ({ data: [], meta: {} }));
    await client.fetchSessionTraces('session/with spaces&special=chars');
    expect(queryOf(calls[0]).get('sessionId')).toBe('session/with spaces&special=chars');
  });

  it('groups rows into one trace per traceId', async () => {
    const client = makeClient();
    stubPaths(client, () => ({
      data: [
        row({ id: 'a', traceId: 'trace-1', isRootObservation: true, traceName: 'chat' }),
        row({ id: 'b', traceId: 'trace-1', startTime: '2026-01-01T00:00:01.000Z' }),
        row({ id: 'c', traceId: 'trace-2', startTime: '2026-01-01T00:00:05.000Z' }),
      ],
      meta: {},
    }));

    const traces = await client.fetchSessionTraces('session-abc');
    expect(traces).toHaveLength(2);
    expect(traces.map(trace => trace.id).sort()).toEqual(['trace-1', 'trace-2']);
    expect(traces.find(trace => trace.id === 'trace-1')?.name).toBe('chat');
  });

  it('follows the cursor until it is absent', async () => {
    const client = makeClient();
    const { calls } = stubPaths(client, path => (
      queryOf(path).get('cursor') === 'c1'
        ? { data: [row({ id: 'b', traceId: 'trace-2' })], meta: {} }
        : { data: [row({ id: 'a' })], meta: { cursor: 'c1' } }
    ));

    const traces = await client.fetchSessionTraces('session-abc');
    expect(calls).toHaveLength(2);
    expect(traces).toHaveLength(2);
  });

  it('returns an empty list when the API has no rows', async () => {
    const client = makeClient();
    stubPaths(client, () => ({ data: [], meta: {} }));
    await expect(client.fetchSessionTraces('empty-session')).resolves.toEqual([]);
  });

  it('propagates errors thrown by the HTTP layer', async () => {
    const client = makeClient();
    vi.spyOn(client as unknown as GetSpy, '_get')
      .mockRejectedValue(new Error('Langfuse API error 401: Unauthorized'));
    await expect(client.fetchSessionTraces('any-session')).rejects.toThrow('401');
  });
});

describe('LangfuseClient.fetchFullTrace', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('filters observations v2 by traceId', async () => {
    const client = makeClient();
    const { calls } = stubPaths(client, path => (
      path.startsWith('/api/public/v3/scores') ? { data: [], meta: {} } : { data: [row({})], meta: {} }
    ));
    await client.fetchFullTrace('trace-abc-123');
    expect(calls[0].startsWith('/api/public/v2/observations?')).toBe(true);
    expect(queryOf(calls[0]).get('traceId')).toBe('trace-abc-123');
    expect(queryOf(calls[0]).get('fields')?.split(',')).toContain('io');
    expect(queryOf(calls[0]).get('limit')).toBe('100');
  });

  it('throws when the trace has no observations instead of faking an empty trace', async () => {
    const client = makeClient();
    stubPaths(client, () => ({ data: [], meta: {} }));
    await expect(client.fetchFullTrace('missing-trace')).rejects.toThrow(/has no observations/);
  });

  it('keeps a Langfuse web path so session links keep working', async () => {
    const client = makeClient();
    stubPaths(client, path => (
      path.startsWith('/api/public/v3/scores')
        ? { data: [], meta: {} }
        : { data: [row({ projectId: 'proj-1' })], meta: {} }
    ));
    const trace = await client.fetchFullTrace('trace-1');
    expect(trace.htmlPath).toBe('/project/proj-1/traces/trace-1');
  });

  it('maps rows to observations with parsed input, usage and cost', async () => {
    const client = makeClient();
    stubPaths(client, path => (
      path.startsWith('/api/public/v3/scores')
        ? { data: [], meta: {} }
        : {
          data: [
            row({ id: 'root', isRootObservation: true, input: '{"q":1}', output: 'done' }),
            row({
              id: 'gen',
              parentObservationId: 'root',
              type: 'GENERATION',
              model: 'gpt-4o',
              usageDetails: { input: 10, output: 5 },
              costDetails: { total: 0.25 },
            }),
          ],
          meta: {},
        }
    ));

    const trace = await client.fetchFullTrace('trace-1');
    expect(trace.id).toBe('trace-1');
    expect(trace.observations).toHaveLength(2);
    expect(trace.observations[0].input).toEqual({ q: 1 });
    expect(trace.observations[1].usage).toEqual({ input: 10, output: 5, total: 15 });
    expect(trace.usage).toEqual({ input: 10, output: 5, total: 15 });
    expect(trace.totalCost).toBe(0.25);
    // null/absent numerics stay undefined instead of becoming 0
    expect(trace.observations[0].latency).toBeUndefined();
  });

  it('attaches numeric scores from the v3 scores endpoint with subject fields requested', async () => {
    const client = makeClient();
    const { calls } = stubPaths(client, path => (
      path.startsWith('/api/public/v3/scores')
        ? {
          data: [{
            id: 'score-1',
            name: 'accuracy',
            dataType: 'NUMERIC',
            value: 0.912,
            timestamp: '2026-01-01T00:00:00.000Z',
            comment: 'looks good',
            subject: { kind: 'trace', id: 'trace-1' },
          }],
          meta: {},
        }
        : { data: [row({})], meta: {} }
    ));

    const trace = await client.fetchFullTrace('trace-1');
    expect(trace.scores).toHaveLength(1);
    expect(trace.scores?.[0].value).toBe(0.912);
    expect(trace.scores?.[0].traceId).toBe('trace-1');
    expect(trace.scores?.[0].comment).toBe('looks good');
    const scoreCall = calls.find(path => path.startsWith('/api/public/v3/scores')) ?? '';
    expect(queryOf(scoreCall).get('fields')).toBe('subject,details');
  });

  it('keeps categorical score values out of the numeric field', async () => {
    const client = makeClient();
    stubPaths(client, path => (
      path.startsWith('/api/public/v3/scores')
        ? {
          data: [{
            id: 'score-2',
            name: 'verdict',
            dataType: 'CATEGORICAL',
            value: 'good',
            subject: { kind: 'observation', id: 'obs-1', traceId: 'trace-1' },
          }],
          meta: {},
        }
        : { data: [row({})], meta: {} }
    ));

    const trace = await client.fetchFullTrace('trace-1');
    expect(trace.scores?.[0].value).toBeNull();
    expect(trace.scores?.[0].stringValue).toBe('good');
    expect(trace.scores?.[0].observationId).toBe('obs-1');
    expect(trace.scores?.[0].traceId).toBe('trace-1');
  });

  it('still returns the trace when scores fail to load', async () => {
    const client = makeClient();
    vi.spyOn(client as unknown as GetSpy, '_get').mockImplementation(async (path: string) => {
      if (path.startsWith('/api/public/v3/scores')) {
        throw new Error('Langfuse API error 500: boom');
      }
      return { data: [row({})], meta: {} };
    });

    const trace = await client.fetchFullTrace('trace-1');
    expect(trace.id).toBe('trace-1');
    expect(trace.scores).toBeUndefined();
  });

  it('propagates observation errors thrown by the HTTP layer', async () => {
    const client = makeClient();
    vi.spyOn(client as unknown as GetSpy, '_get')
      .mockRejectedValue(new Error('Langfuse API error 500: boom'));
    await expect(client.fetchFullTrace('some-trace')).rejects.toThrow('500');
  });
});

describe('LangfuseClient.fetchRecentSessions', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('requests a bounded observation window and derives sessions from it', async () => {
    const client = makeClient();
    const { calls } = stubPaths(client, () => ({
      data: [
        row({ id: 'a', sessionId: 'session-1', startTime: '2026-01-01T00:00:00.000Z' }),
        row({ id: 'b', sessionId: 'session-2', startTime: '2026-01-02T00:00:00.000Z' }),
      ],
      meta: {},
    }));

    const sessions = await client.fetchRecentSessions(10);
    const query = queryOf(calls[0]);
    expect(calls[0].startsWith('/api/public/v2/observations?')).toBe(true);
    expect(query.get('fromStartTime')).toBeTruthy();
    expect(query.get('toStartTime')).toBeTruthy();
    expect(sessions.map(session => session.id)).toEqual(['session-2', 'session-1']);
  });

  it('clamps the limit between 1 and 100', async () => {
    const client = makeClient();
    const { calls } = stubPaths(client, () => ({
      data: [row({ sessionId: 'session-1' })],
      meta: {},
    }));
    const sessions = await client.fetchRecentSessions(500);
    expect(sessions.length).toBeLessThanOrEqual(100);
    expect(queryOf(calls[0]).get('limit')).toBe('1000');
  });

  it('sets session createdAt from the earliest observation', async () => {
    const client = makeClient();
    stubPaths(client, () => ({
      data: [
        row({ id: 'a', sessionId: 'session-1', startTime: '2026-01-02T00:00:00.000Z' }),
        row({ id: 'b', sessionId: 'session-1', startTime: '2026-01-01T00:00:00.000Z' }),
      ],
      meta: {},
    }));

    const [session] = await client.fetchRecentSessions(5);
    expect(session.createdAt).toBe('2026-01-01T00:00:00.000Z');
  });
});

describe('LangfuseClient legacy fallback for servers without Observations API v2', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  const missingV2 = 'Langfuse API error 404: Not Found';

  it('falls back to the v1 trace endpoint for fetchFullTrace', async () => {
    const client = makeClient();
    const { calls } = stubPaths(client, (path) => {
      if (path.startsWith('/api/public/v2/')) {
        throw new Error(missingV2);
      }
      return { id: 'trace-1', observations: [{ id: 'obs-1' }] };
    });

    const trace = await client.fetchFullTrace('trace-1');
    expect(trace.observations).toHaveLength(1);
    expect(calls[calls.length - 1]).toBe('/api/public/traces/trace-1');
  });

  it('falls back to the v1 sessions endpoint for fetchRecentSessions', async () => {
    const client = makeClient();
    const { calls } = stubPaths(client, (path) => {
      if (path.startsWith('/api/public/v2/')) {
        throw new Error(missingV2);
      }
      return { data: [{ id: 'session-1', createdAt: '2026-01-01T00:00:00.000Z' }] };
    });

    const sessions = await client.fetchRecentSessions(5);
    expect(sessions.map(session => session.id)).toEqual(['session-1']);
    expect(calls[calls.length - 1]).toBe('/api/public/sessions?limit=5&page=1');
  });

  it('falls back to v1 sessions, then the v1 traces list, for fetchSessionTraces', async () => {
    const client = makeClient();
    const { calls } = stubPaths(client, (path) => {
      if (path.startsWith('/api/public/v2/')) {
        throw new Error(missingV2);
      }
      if (path.startsWith('/api/public/sessions/')) {
        return { id: 'session-1', traces: [] };
      }
      return { data: [{ id: 'trace-1' }] };
    });

    const traces = await client.fetchSessionTraces('session-1');
    expect(traces.map(trace => trace.id)).toEqual(['trace-1']);
    expect(calls.some(path => path.startsWith('/api/public/traces?sessionId=session-1'))).toBe(true);
  });

  it('stops probing v2 after the first 404 on the same client', async () => {
    const client = makeClient();
    const { calls } = stubPaths(client, (path) => {
      if (path.startsWith('/api/public/v2/')) {
        throw new Error(missingV2);
      }
      return { data: [] };
    });

    await client.fetchRecentSessions(5);
    await client.fetchRecentSessions(5);
    expect(calls.filter(path => path.startsWith('/api/public/v2/'))).toHaveLength(1);
  });

  it('does not fall back on non-404 errors such as the Cloud 410', async () => {
    const client = makeClient();
    const { calls } = stubPaths(client, () => {
      throw new Error('Langfuse API error 410: removed');
    });

    await expect(client.fetchRecentSessions(5)).rejects.toThrow('410');
    expect(calls.every(path => path.startsWith('/api/public/v2/'))).toBe(true);
  });

  it('does not fall back once v2 has already worked on the client', async () => {
    const client = makeClient();
    let v2Calls = 0;
    const { calls } = stubPaths(client, (path) => {
      if (path.startsWith('/api/public/v2/')) {
        v2Calls += 1;
        if (v2Calls > 1) {
          throw new Error(missingV2);
        }
        return { data: [row({ sessionId: 'session-1' })], meta: {} };
      }
      return { data: [] };
    });

    await client.fetchRecentSessions(5);
    await expect(client.fetchRecentSessions(5)).rejects.toThrow('404');
    expect(calls.some(path => path.startsWith('/api/public/sessions'))).toBe(false);
  });
});

describe('LangfuseClient constructor', () => {
  it('strips a trailing slash from the host', () => {
    const client = new LangfuseClient({
      host: 'http://127.0.0.1:3000/',
      publicKey: 'pk',
      secretKey: 'sk',
    });
    const { calls } = stubPaths(client, () => ({ data: [], meta: {} }));
    client.fetchSessionTraces('s').catch(() => {});
    expect(calls[0]).not.toMatch(/\/\//);
  });
});
