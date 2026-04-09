import { EventEmitter } from 'node:events';

export interface LogEntry {
  timestamp: number;
  line: string;
  stream: 'stdout' | 'stderr';
}

class RunLogStream {
  private entries: LogEntry[] = [];
  private emitter = new EventEmitter();
  private finished = false;

  append(line: string, stream: 'stdout' | 'stderr' = 'stdout') {
    if (this.finished) return;
    const entry: LogEntry = { timestamp: Date.now(), line, stream };
    this.entries.push(entry);
    this.emitter.emit('line', entry);
  }

  finish() {
    this.finished = true;
    this.emitter.emit('finish');
  }

  getLines(): LogEntry[] {
    return [...this.entries];
  }

  isFinished(): boolean {
    return this.finished;
  }

  onLine(cb: (entry: LogEntry) => void): () => void {
    this.emitter.on('line', cb);
    return () => this.emitter.off('line', cb);
  }

  onFinish(cb: () => void): () => void {
    this.emitter.on('finish', cb);
    return () => this.emitter.off('finish', cb);
  }
}

// Global registry of active run log streams, keyed by run ID.
// Entries are cleaned up 60s after the run finishes.
const streams = new Map<string, RunLogStream>();

export function getOrCreateStream(runId: string): RunLogStream {
  let s = streams.get(runId);
  if (!s) {
    s = new RunLogStream();
    streams.set(runId, s);
  }
  return s;
}

export function getStream(runId: string): RunLogStream | undefined {
  return streams.get(runId);
}

export function finishStream(runId: string): void {
  const s = streams.get(runId);
  if (s) {
    s.finish();
    // Clean up after 60s
    setTimeout(() => streams.delete(runId), 60_000);
  }
}
