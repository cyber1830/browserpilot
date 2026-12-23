import { writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { TestRunRecord } from "./database.js";

const esc = (value: unknown) => String(value ?? "").replace(/[&<>\"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

export async function writeHtmlReport(runs: TestRunRecord[], file = ".browserpilot/reports/index.html") {
  const rows = runs.map((run) => `<tr><td>${esc(run.goal)}</td><td class="${run.status}">${esc(run.status)}</td><td>${run.modelCalls}</td><td>${run.cacheHits}</td><td>${run.totalTokens}</td><td>${run.durationMs} ms</td><td>${esc(run.completedAt)}</td></tr>`).join("\n");
  const html = `<!doctype html><meta charset="utf-8"><title>BrowserPilot Test Report</title><style>body{font:14px system-ui;margin:32px;background:#0b1020;color:#e5e7eb}h1{color:#a78bfa}table{border-collapse:collapse;width:100%;background:#111827}th,td{padding:12px;border-bottom:1px solid #293244;text-align:left}th{color:#93c5fd}.passed{color:#34d399}.failed{color:#fb7185}</style><h1>BrowserPilot Test Report</h1><p>${runs.length} recent runs</p><table><thead><tr><th>Goal</th><th>Status</th><th>Model calls</th><th>Cache hits</th><th>Tokens</th><th>Duration</th><th>Completed</th></tr></thead><tbody>${rows}</tbody></table>`;
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, html, "utf8");
  return file;
}
