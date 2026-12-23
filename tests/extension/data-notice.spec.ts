import { test, expect, chromium } from "@playwright/test";
import path from "node:path";

// The Chrome Web Store asks for this: what is sent is said inside Rove, and agreed to, before anything can be.
test("a new user is told what Rove sends and agrees before a model can be connected", async () => {
  const extension = path.resolve("extension");
  const context = await chromium.launchPersistentContext("", { channel: "chromium", headless: true, viewport: { width: 400, height: 760 }, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    const ui = await context.newPage();
    await ui.goto(`chrome-extension://${new URL(worker.url()).host}/index.html`);
    const agree = ui.getByRole("button", { name: "Agree and continue" });
    await expect(ui.getByRole("heading", { name: "What Rove sends" })).toBeVisible();
    await expect(ui.getByRole("link", { name: "Read the privacy policy" })).toHaveAttribute("href", /PRIVACY\.md$/);
    for (const name of ["Settings", "New task", "Connect a model"]) await expect(ui.getByRole("button", { name, exact: true })).toHaveCount(0);
    await ui.reload(); // Looking away is not agreeing.
    await agree.click();
    await expect(ui.getByRole("button", { name: "Connect a model" })).toBeVisible();
    await ui.reload();
    await expect(ui.getByRole("button", { name: "Connect a model" })).toBeVisible();
    await expect(agree).toHaveCount(0);
  } finally { await context.close(); }
});
