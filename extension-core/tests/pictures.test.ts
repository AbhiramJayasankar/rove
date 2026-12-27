import { describe, expect, it } from "vitest";
import { ModelEndpointError, isLocalEndpoint } from "../model";
import { LearnedPictureLimits, limitPictures, measurePictures, namedMost, PICTURE_BYTES, PICTURE_REMOVED } from "../pictures";

const shot = (id: number, size: number) => ({
  role: "user",
  content: [{ type: "text", text: `[Rove screenshot ${id}] Page` }, { type: "image_url", image_url: { url: "x".repeat(size) } }],
});
const MB = 1024 * 1024;
const refusal = (status: number, message: string, code?: string) => new ModelEndpointError(message, status, code);

describe("pictures in a chat", () => {
  it("all stay until they pass 25 MB, then the oldest go down to 15 MB at once", () => {
    const messages: any[] = [{ role: "system", content: "s" }];
    const cuts: number[] = [];
    for (let i = 1; i <= 60; i++) {
      messages.push(shot(i, MB));
      const before = [...messages];
      if (limitPictures(messages)) cuts.push(i);
      else expect(messages.every((message, at) => message === before[at])).toBe(true);
    }
    // Once in eleven pictures, not with each one.
    expect(cuts).toEqual([26, 37, 48, 59]);
    expect(measurePictures(messages).bytes).toBeLessThanOrEqual(PICTURE_BYTES.trigger);
    expect(messages[1].content).toEqual([{ type: "text", text: "[Rove screenshot 1] Page" }, { type: "text", text: PICTURE_REMOVED }]);
    expect(messages.at(-1).content[1].type).toBe("image_url");
  });
  it("the newest stays unless it is over the limit by itself", () => {
    const two = [shot(1, 1000), shot(2, 1000)];
    expect(limitPictures(two, { bytes: { trigger: 1999, target: 999 } })).toBe(1);
    expect(measurePictures(two).count).toBe(1);
    expect(limitPictures([shot(1, 1000)], { bytes: { trigger: 999, target: 499 } })).toBe(1);
    expect(limitPictures([shot(1, 1000)], { count: { trigger: 0, target: 0 } })).toBe(1);
  });
  it("never edits a message that a recorded request may hold", () => {
    const old = shot(1, 1000), messages = [old, shot(2, 1000)];
    limitPictures(messages, { count: { trigger: 1, target: 1 } });
    expect(old.content[1].type).toBe("image_url");
  });
});

describe("limits learned from a refusal", () => {
  it("knows which refusals are about pictures, bytes or tokens", () => {
    for (const message of ["Too many images in request. Max is 5.", "At most 3 images are allowed", "The number of images exceeds the limit of 10", "This request contains 12 images, exceeding the maximum"]) {
      const error = refusal(400, message);
      expect([message, error.tooManyPictures, error.tooBig, error.contextExceeded]).toEqual([message, true, false, false]);
    }
    for (const error of [refusal(413, "The request is larger than 4 MB.", "request_too_large"), refusal(413, "Request Entity Too Large"), refusal(400, "request body is too large"), refusal(413, "")])
      expect([error.message, error.tooManyPictures, error.tooBig, error.contextExceeded]).toEqual([error.message, false, true, false]);
    for (const error of [refusal(400, "x", "context_length_exceeded"), refusal(400, "request (70000 tokens) exceeds the available context size (69632 tokens), try increasing it"), refusal(413, "Exceeded this model context window limit"), refusal(400, "prompt is too long: 210000 tokens > 200000 maximum")])
      expect([error.message, error.tooManyPictures, error.tooBig, error.contextExceeded]).toEqual([error.message, false, false, true]);
    expect(refusal(500, "Too many images").tooManyPictures).toBe(false);
    expect(refusal(429, "Too many tokens per day").contextExceeded).toBe(false);
    expect(new ModelEndpointError("too long", 400, "exceed_context_size_error", { error: { n_ctx: 69632 } }).contextLimit).toBe(69632);
  });
  it("reads the number a service names and stays about a quarter below it, for every chat with that model", () => {
    expect(namedMost("Too many images. Max is 5.")).toBe(5);
    expect(namedMost("At most 3 images are allowed")).toBe(3);
    expect(namedMost("Too many images")).toBeUndefined();
    const learned = new LearnedPictureLimits();
    expect(learned.for("a", "m")).toEqual({});
    expect(learned.tooMany("a", "m", "At most 20 images are allowed", 21)).toBe(true);
    expect(learned.for("b", "m")).toEqual({ count: { trigger: 20, target: 15 } });
    expect(learned.for("a", "other")).toEqual({});
  });
  it("halves when no number is named, only for that chat, and gives up when nothing is left to take out", () => {
    const learned = new LearnedPictureLimits();
    expect(learned.tooMany("a", "m", "Too many images", 8)).toBe(true);
    expect(learned.for("a", "m").count).toEqual({ trigger: 4, target: 3 });
    expect(learned.for("b", "m")).toEqual({});
    expect(learned.tooMany("a", "m", "Too many images", 1)).toBe(false);
    expect(learned.tooMany("a", "m", "Too many images", 0)).toBe(false);
  });
  it("goes to half of a size that was refused", () => {
    const learned = new LearnedPictureLimits(), messages = Array.from({ length: 45 }, (_, i) => shot(i, 100_000));
    expect(learned.tooBig("a", "m", measurePictures(messages).bytes)).toBe(true);
    limitPictures(messages, learned.for("a", "m"));
    expect(measurePictures(messages).count).toBe(22);
    expect(learned.tooBig("a", "m", 0)).toBe(false);
  });
});

it("tells a model on this computer or network from a service", () => {
  for (const url of ["http://127.0.0.1:8080/v1", "http://localhost:1234/v1", "http://192.168.1.9:8080", "http://[::1]:8080/v1", "http://desk.local/v1", "http://100.80.1.2:8080/v1"]) expect([url, isLocalEndpoint(url)]).toEqual([url, true]);
  for (const url of ["https://openrouter.ai/api/v1", "https://api.10x.dev/v1", "https://100.200.1.2/v1", "https://localhost.example.com/v1", "nonsense"]) expect([url, isLocalEndpoint(url)]).toEqual([url, false]);
});
