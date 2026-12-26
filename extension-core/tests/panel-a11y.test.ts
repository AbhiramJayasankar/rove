import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { nextIndex, radioTabIndex, runAnnouncement } from "../../src/a11y";

const source = (file: string) => readFileSync(new URL(`../../src/${file}`, import.meta.url), "utf8");

describe("keyboard movement in menus and radio groups", () => {
  const none = () => false;
  it("moves with the arrows and wraps at either end", () => {
    expect(nextIndex(3, none, 0, "ArrowDown")).toBe(1);
    expect(nextIndex(3, none, 2, "ArrowDown")).toBe(0);
    expect(nextIndex(3, none, 0, "ArrowUp")).toBe(2);
    expect(nextIndex(3, none, 1, "ArrowRight")).toBe(2);
    expect(nextIndex(3, none, 1, "ArrowLeft")).toBe(0);
  });
  it("starts from the first or last item when nothing has focus yet", () => {
    expect(nextIndex(3, none, -1, "ArrowDown")).toBe(0);
    expect(nextIndex(3, none, -1, "ArrowUp")).toBe(2);
  });
  it("goes to the first and last enabled items with Home and End", () => {
    const disabled = (index: number) => index === 0 || index === 3;
    expect(nextIndex(4, disabled, 2, "Home")).toBe(1);
    expect(nextIndex(4, disabled, 1, "End")).toBe(2);
  });
  it("skips disabled items, and stays put when no other item can take focus", () => {
    expect(nextIndex(3, (index) => index === 1, 0, "ArrowDown")).toBe(2);
    expect(nextIndex(2, (index) => index === 1, 0, "ArrowDown")).toBe(0);
    expect(nextIndex(2, () => true, 0, "ArrowDown")).toBeNull();
  });
  it("ignores every other key", () => {
    expect(nextIndex(3, none, 0, "Enter")).toBeNull();
    expect(nextIndex(3, none, 0, "Tab")).toBeNull();
    expect(nextIndex(3, none, 0, "a")).toBeNull();
  });
  it("makes a radio group a single Tab stop", () => {
    expect([false, true, false].map((checked, index) => radioTabIndex(checked, index, true))).toEqual([-1, 0, -1]);
    expect([false, false].map((checked, index) => radioTabIndex(checked, index, false))).toEqual([0, -1]);
  });
});

describe("what a screen reader hears about a task", () => {
  const run = (status: string, extra: object = {}) => ({ runId: "a", status, ...extra });
  it("says nothing when the panel opens or another chat is chosen", () => {
    expect(runAnnouncement({}, run("completed"))).toBe("");
    expect(runAnnouncement(run("running"), { runId: "b", status: "completed" })).toBe("");
    expect(runAnnouncement(run("running"), {})).toBe("");
  });
  it("says when Rove starts, finishes, fails or stops", () => {
    expect(runAnnouncement(run("completed"), run("running"))).toBe("Rove is working on it.");
    expect(runAnnouncement(run("running"), run("completed"))).toBe("Rove finished the task.");
    expect(runAnnouncement(run("running"), run("failed"))).toBe("The task did not finish.");
    expect(runAnnouncement(run("running"), run("stopped"))).toBe("The task stopped.");
  });
  it("says when Rove waits for an approval or an answer, once for each", () => {
    const asks = run("awaiting_approval", { pause: "approval", pauseId: 7 });
    expect(runAnnouncement(run("running"), asks)).toBe("Rove is waiting for your approval.");
    expect(runAnnouncement(asks, asks)).toBe("");
    expect(runAnnouncement(run("running"), run("awaiting_approval", { pause: "question", pauseId: 9 }))).toBe("Rove asked you a question.");
    // Going on after the answer is not news: the person just gave it.
    expect(runAnnouncement(asks, run("running"))).toBe("");
  });
  it("says nothing while the status stays the same", () => {
    expect(runAnnouncement(run("running"), run("running"))).toBe("");
  });
});

describe("live regions in the side panel", () => {
  it("does not read the whole chat out as it streams", () => {
    // The chat's scroll box held aria-live, so every streamed word, tool step and trace line was read out.
    expect(source("Workbench.tsx")).not.toMatch(/activity-scroll[\s\S]{0,400}aria-live/);
  });
  it("keeps one polite live region on the page from the start", () => {
    expect(source("App.tsx")).toMatch(/<Announcer\s*\/>/);
  });
});
