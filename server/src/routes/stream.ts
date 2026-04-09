import { Hono } from 'hono';
import { getStream } from '../lib/log-stream.js';
import { db } from '../db.js';
import type { RunRecord } from '../types.js';

export const streamRouter = new Hono();

// GET /api/stream/:appId/runs/:runId/stream
streamRouter.get('/:appId/runs/:runId/stream', (c) => {
  const { runId } = c.req.param();

  // Check run exists
  const run = db.prepare('SELECT id, status FROM runs WHERE id = ?').get(runId) as
    | Pick<RunRecord, 'id' | 'status'>
    | undefined;
  if (!run) return c.json({ error: 'Run not found' }, 404);

  // If already finished, return the final logs as a batch (not SSE)
  if (run.status === 'success' || run.status === 'error' || run.status === 'timeout') {
    const logStream = getStream(runId);
    const lines = logStream ? logStream.getLines() : [];
    return c.json({ finished: true, lines });
  }

  // Stream SSE
  const stream = getStream(runId);
  if (!stream) {
    // No stream yet (run is pending but container hasn't started)
    // Return an SSE connection that waits; caller can retry or we send empty
    return c.json({ finished: false, lines: [] });
  }

  return new Response(
    new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        const send = (event: string, data: string) => {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${data}\n\n`));
        };

        // Replay existing lines
        for (const entry of stream.getLines()) {
          send('log', JSON.stringify(entry));
        }

        // Send new lines as they arrive
        const unsub = stream.onLine((entry) => {
          try {
            send('log', JSON.stringify(entry));
          } catch {
            // controller may be closed
            unsub();
          }
        });

        // When run finishes, send done event and close
        const unsubFinish = stream.onFinish(() => {
          try {
            send('done', JSON.stringify({ finished: true }));
            controller.close();
          } catch {
            // already closed
          }
          unsub();
          unsubFinish();
        });

        // If stream already finished by now (race condition)
        if (stream.isFinished()) {
          try {
            send('done', JSON.stringify({ finished: true }));
            controller.close();
          } catch {
            // already closed
          }
          unsub();
          unsubFinish();
        }
      },
    }),
    {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      },
    },
  );
});
