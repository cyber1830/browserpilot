import { createHash } from "node:crypto";
import { chromium, type Browser, type Page, type Locator } from "playwright";
import { assertPublicHttpUrl } from "./public-url.js";

export interface Target { role: "button" | "link" | "textbox" | "checkbox" | "combobox"; name: string }

/** Common contract for future web, Android and iOS execution engines. */
export interface ExecutionEngine {
  goto(url: string): Promise<void>;
  elements(): Promise<Target[]>;
  fingerprint(): Promise<string>;
  text(): Promise<string>;
  close(): Promise<void>;
}

const ROLES: Target["role"][] = ["button", "link", "textbox", "checkbox", "combobox"];

export class BrowserSession implements ExecutionEngine {
  private constructor(private browser: Browser, readonly page: Page) {}

  static async launch(headless = true, publicNetworkOnly = false): Promise<BrowserSession> {
    const browser = await chromium.launch({ headless });
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    if (publicNetworkOnly) {
      await page.route("**/*", async (route) => {
        try {
          await assertPublicHttpUrl(route.request().url());
          await route.continue();
        } catch {
          await route.abort("blockedbyclient");
        }
      });
    }
    return new BrowserSession(browser, page);
  }

  async goto(url: string): Promise<void> {
    await this.page.goto(url);
  }

  locate(t: Target): Locator {
    return this.page.getByRole(t.role, { name: t.name, exact: true });
  }

  /** Visible interactive elements. Input values are never read. */
  async elements(): Promise<Target[]> {
    const found: Target[] = [];
    for (const role of ROLES) {
      for (const el of await this.page.getByRole(role).all()) {
        const snap = await el.ariaSnapshot();
        const name = snap.match(/^- \w+ "((?:[^"\\]|\\.)*)"/)?.[1];
        if (name) found.push({ role, name: JSON.parse(`"${name}"`) });
      }
    }
    return found;
  }

  /** Path plus the set of interactive elements. Ignores body text and values. */
  async fingerprint(): Promise<string> {
    await this.page.waitForLoadState("domcontentloaded");
    const path = new URL(this.page.url()).pathname;
    const els = (await this.elements()).map((e) => `${e.role}:${e.name}`).sort();
    const textboxes = await Promise.all((await this.page.getByRole("textbox").all()).map(async (el) => {
      const snap = await el.ariaSnapshot();
      const name = snap.match(/^- \w+ "((?:[^"\\]|\\.)*)"/)?.[1] ?? "";
      const filled = await el.evaluate((node) =>
        (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) &&
        node.value.length > 0,
      );
      return [name, filled] as const;
    }));
    return createHash("sha256").update(JSON.stringify([path, els, textboxes])).digest("hex");
  }

  text(): Promise<string> { return this.page.locator("body").innerText(); }
  screenshot(path: string, fullPage = true): Promise<Buffer> {
    return this.page.screenshot({ path, fullPage });
  }
  close(): Promise<void> { return this.browser.close(); }
}
