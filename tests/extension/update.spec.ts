import { test, expect, chromium } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// A new version in the folder Rove was loaded from: the panel offers it, and one press runs it.
test("a newer version in Rove's folder is offered and loaded, and the chats are still there", async () => {
  if (process.env.AUTO) test.setTimeout(240_000);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "rove-update-"));
  fs.cpSync(path.resolve("extension"), folder, { recursive: true });
  const context = await chromium.launchPersistentContext("", { channel: "chromium", headless: true, viewport: { width: 420, height: 760 }, args: [`--disable-extensions-except=${folder}`, `--load-extension=${folder}`] });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    const url = `chrome-extension://${new URL(worker.url()).host}/index.html`;
    const page = await context.newPage();
    // As in any Chrome that Rove was loaded into from a folder. Without developer mode Chrome turns such extensions off.
    await page.goto("chrome://extensions");
    await page.evaluate(() => (chrome as any).developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
    await page.goto(url);
    await page.getByRole("button", { name: "Agree and continue" }).click();
    await expect(page.getByRole("textbox", { name: "Task prompt" })).toBeVisible();
    await expect(page.getByText(/is ready\./)).toHaveCount(0);
    const manifest = JSON.parse(fs.readFileSync(path.join(folder, "manifest.json"), "utf8"));
    fs.writeFileSync(path.join(folder, "manifest.json"), JSON.stringify({ ...manifest, version: "99.1.0" }));
    await page.reload();
    await expect(page.getByText("Rove 99.1.0 is ready.")).toBeVisible();
    if (process.env.AUTO) { // By hand: nothing of Rove is open, and it restarts by itself within three minutes.
      await page.goto("about:blank");
      await page.waitForTimeout(170_000);
      await page.goto(url);
      expect(await page.evaluate(() => chrome.runtime.getManifest().version)).toBe("99.1.0");
      return;
    }
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/update.png` });
    await page.evaluate(() => chrome.storage.local.set({ kept: "yes" }));
    await page.getByRole("button", { name: "Restart Rove" }).click();
    await expect.poll(() => page.isClosed()).toBe(true); // Chrome closes the old version's pages.
    const next = await context.newPage();
    await expect(async () => {
      await next.goto(url);
      expect(await next.evaluate(() => chrome.runtime.getManifest().version)).toBe("99.1.0");
    }).toPass({ timeout: 15_000 });
    expect(await next.evaluate(() => chrome.storage.local.get("kept"))).toEqual({ kept: "yes" });
    await expect(next.getByRole("textbox", { name: "Task prompt" })).toBeVisible();
    await expect(next.getByText(/is ready\./)).toHaveCount(0);
  } finally {
    await context.close();
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
