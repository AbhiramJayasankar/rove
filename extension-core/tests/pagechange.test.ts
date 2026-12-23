import { beforeAll, describe, expect, it, vi } from "vitest";

// browser.js registers Chrome listeners when it loads; any API shape will do for a pure function.
const anything: any = new Proxy(function () {}, { get: (_target, key) => (key === "then" ? undefined : anything), apply: () => anything });
let describePageChange: (before: any, after: any) => any;
beforeAll(async () => {
  vi.stubGlobal("chrome", anything);
  ({ describePageChange } = await import("../../extension-src/browser.js"));
});

const page = (lines: string[], extra: Record<string, unknown> = {}) => ({ url: "https://shop.test/", title: "Shop", lines, dialog: null, ...extra });

describe("page change after an action", () => {
  it("reports text that appeared and went away, a new title and a navigation", () => {
    const change = describePageChange(page(["Cart (0)", "Add to cart"]), page(["Cart (1)", "Add to cart", "Added!"], { url: "https://shop.test/cart", title: "Your cart" }));
    expect(change).toEqual({ navigatedTo: "https://shop.test/cart", title: "Your cart", addedText: ["Cart (1)", "Added!"], removedText: ["Cart (0)"] });
  });
  it("tells a jump within the page from an app that shows another page behind the #", () => {
    expect(describePageChange(page(["A"]), page(["A"], { url: "https://shop.test/#faq" }))).toEqual({ scrolledTo: "https://shop.test/#faq" });
    expect(describePageChange(page(["A"]), page(["Inbox"], { url: "https://shop.test/#inbox" })).navigatedTo).toBe("https://shop.test/#inbox");
    expect(describePageChange(page(["A"]), page(["A"], { url: "https://shop.test/two" })).navigatedTo).toBe("https://shop.test/two");
  });
  it("names a dialog that opened", () => {
    expect(describePageChange(page(["A"]), page(["A"], { dialog: "Confirm delete" })).dialog).toBe("Confirm delete");
  });
  it("says plainly when nothing it can see changed", () => {
    expect(describePageChange(page(["A"]), page(["A"])).note).toMatch(/No change to the page's URL, title or text/);
  });
  it("caps long changes and counts the rest", () => {
    const after = page(Array.from({ length: 40 }, (_, i) => `New line ${i}`));
    const change = describePageChange(page([]), after);
    expect(change.addedText).toHaveLength(16);
    expect(change.addedText.at(-1)).toBe("…and 25 more lines");
  });
  it("copes with a page it could not read", () => {
    expect(describePageChange(null, null).note).toMatch(/could not be read/);
    expect(describePageChange(null, page([])).note).toMatch(/could not compare/);
  });
});
