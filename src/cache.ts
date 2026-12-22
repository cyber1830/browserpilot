import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Target } from "./browser.js";

export interface CachedAction {
  kind: "click" | "fill";
  target: Target;
  value?: string;   // template such as {{email}}, never the resolved value
  before: string;   // page fingerprint precondition
  after: string;    // page fingerprint postcondition
}

export class ActionCache {
  private data = new Map<string, CachedAction>();
  constructor(private file?: string) {}

  async load(): Promise<this> {
    if (!this.file) return this;
    try {
      this.data = new Map(Object.entries(JSON.parse(await readFile(this.file, "utf8"))));
    } catch (e: any) {
      if (e.code !== "ENOENT") console.warn(`Ignoring unreadable cache: ${e.message}`);
    }
    return this;
  }
  get(key: string) { return this.data.get(key); }
  set(key: string, a: CachedAction) { this.data.set(key, a); }
  delete(key: string) { this.data.delete(key); }
  async save() {
    if (!this.file) return;
    await mkdir(dirname(this.file), { recursive: true });
    await writeFile(this.file, JSON.stringify(Object.fromEntries(this.data), null, 2));
  }
}
