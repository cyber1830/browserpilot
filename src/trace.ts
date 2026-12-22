import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface TraceEvent {
  at: string;
  type: "action" | "replay" | "model" | "assertion" | "error";
  instruction?: string;
  detail?: unknown;
}

/** Lightweight, machine-readable run trace for debugging and CI artifacts. */
export class RunTrace {
  readonly startedAt = new Date().toISOString();
  private events: TraceEvent[] = [];

  add(event: Omit<TraceEvent, "at">): void {
    this.events.push({ at: new Date().toISOString(), ...event });
  }

  snapshot() {
    return { startedAt: this.startedAt, finishedAt: new Date().toISOString(), events: this.events };
  }

  async save(file: string): Promise<void> {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(this.snapshot(), null, 2));
  }
}
