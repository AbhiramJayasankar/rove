// The local server behind the benchmark: every task's site, under two origins, and the oracle's model endpoint.
import http from "node:http";
import type { BenchTask, Recorded, Reply, Step } from "./kit";
import { Oracle, UsageEstimate } from "./oracle";

const THANKS = "<!doctype html><title>Done</title><h1>Thank you, that went through.</h1>";

async function read(request: http.IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}
/** A form's fields. One sent several times (a multiple select) is a list. */
function fields(raw: string, type = ""): Record<string, any> {
  if (type.includes("json")) {
    try {
      const value = JSON.parse(raw);
      return value && typeof value === "object" && !Array.isArray(value) ? value : { value };
    } catch {
      return { raw };
    }
  }
  const params = new URLSearchParams(raw);
  return Object.fromEntries([...new Set(params.keys())].map((key) => [key, params.getAll(key).length > 1 ? params.getAll(key) : params.get(key)]));
}

export async function startSite(tasks: BenchTask[]) {
  let origin = "", cross = "";
  const recorded = new Map<string, Recorded>();
  const record = (id: string) => {
    if (!recorded.has(id)) recorded.set(id, { hits: [], posts: [], state: {} });
    return recorded.get(id)!;
  };
  const oracle = new Oracle(tasks, () => origin, () => cross), usage = new UsageEstimate();
  // Characters the requests to the oracle held, per task: the same steps, so builds compare exactly.
  const sentChars = new Map<string, number>();

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://x");
    const match = url.pathname.match(/^\/t\/([^/]+)\/?(.*)$/);
    if (match) {
      const [, id, path] = match;
      const task = tasks.find((item) => item.id === id);
      if (!task) return response.writeHead(404).end();
      const seen = record(id);
      const posting = request.method === "POST";
      const body = posting ? fields(await read(request), request.headers["content-type"]) : {};
      if (posting && path === "submit") seen.posts.push(body);
      else seen.hits.push(path);
      let reply: Reply | undefined = task.serve?.({ path, method: request.method ?? "GET", query: url.searchParams, body, origin, cross }, seen);
      reply ??= posting && path === "submit" ? THANKS : task.pages?.(origin, cross)[path];
      if (reply === undefined) return response.writeHead(404).end();
      if (typeof reply === "string") reply = { body: reply };
      if (reply.hang) return;
      if (reply.delay) await new Promise((resolve) => setTimeout(resolve, (reply as { delay: number }).delay));
      response.writeHead(reply.status ?? 200, { "content-type": reply.type ?? "text/html; charset=utf-8", "cache-control": "no-store", ...reply.headers });
      return response.end(reply.body ?? "");
    }
    response.setHeader("content-type", "application/json");
    if (url.pathname.endsWith("/models"))
      return response.end(JSON.stringify({ data: [{ id: "oracle", context_length: 131072, supported_parameters: ["tools"] }] }));
    if (url.pathname.endsWith("/chat/completions")) {
      const raw = await read(request);
      const id = /\/t\/([\w-]+)\//.exec(raw)?.[1] ?? "";
      sentChars.set(id, (sentChars.get(id) ?? 0) + raw.length);
      const body = JSON.parse(raw);
      const message = oracle.reply(body);
      return response.end(JSON.stringify({ choices: [{ message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }], usage: usage.of(id, body, message) }));
    }
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  origin = `http://127.0.0.1:${port}`;
  cross = `http://localhost:${port}`;
  return {
    origin,
    record,
    sentChars: (id: string) => sentChars.get(id),
    /** Forget everything about a task before it is run (again). */
    reset(id: string) {
      recorded.delete(id);
      sentChars.delete(id);
      oracle.reset(id);
      usage.reset(id);
    },
    /** Send the oracle along another route of a task. */
    follow: (id: string, route: Step[]) => void oracle.instead.set(id, route),
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
