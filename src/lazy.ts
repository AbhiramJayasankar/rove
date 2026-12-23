import { useEffect, useSyncExternalStore } from "react";

/** A part of the page in a file of its own, read when it is first needed (or a little before). */
export type Lazy<T> = {
  /** The part, once it is here. */
  get(): T | undefined;
  /** Reads it if that has not happened yet. A read that failed is tried again on the next call. */
  load(): Promise<T>;
  subscribe(listener: () => void): () => void;
};
export function lazy<T>(read: () => Promise<T>): Lazy<T> {
  let value: T | undefined;
  let reading: Promise<T> | undefined;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    load: () =>
      (reading ??= read().then(
        (part) => {
          value = part;
          for (const listener of listeners) listener();
          return part;
        },
        (error) => {
          reading = undefined;
          throw error;
        },
      )),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
/** The part, or undefined for the moment it takes to read it. */
export function useLazy<T>(part: Lazy<T>): T | undefined {
  const value = useSyncExternalStore(part.subscribe, part.get);
  useEffect(() => {
    if (!value) void part.load().catch(() => {});
  }, [part, value]);
  return value;
}

/** Runs a job when the page has nothing better to do, a while from now at the latest. */
export function whenIdle(job: () => void, timeout = 2000): () => void {
  if (typeof requestIdleCallback !== "function") {
    const timer = setTimeout(job, 200);
    return () => clearTimeout(timer);
  }
  const handle = requestIdleCallback(() => job(), { timeout });
  return () => cancelIdleCallback(handle);
}
