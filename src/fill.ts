import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/** The part of a long list that is not on the page yet. The items on screen come first, in the same
 *  frame as the rest of the page; the others follow a few at a time while the page stays responsive,
 *  until the list is whole. Nothing is taken off again, so scrolling, find-in-page, copying and
 *  screen readers work on all of it.
 *
 *  Returns how many items are still missing from the end. */
export function useFill(count: number, first: number, whole = false): number {
  const [missing, setMissing] = useState(() => (whole ? 0 : Math.max(0, count - first)));
  const size = useRef(Math.max(1, Math.ceil(first / 2)));
  const began = useRef(0);
  useEffect(() => {
    if (!missing) return;
    // A slice should take about a frame, whatever the items and the computer are like.
    if (began.current) {
      const took = performance.now() - began.current;
      if (took > 24) size.current = Math.max(1, Math.floor(size.current / 2));
      else if (took < 10) size.current *= 2;
    }
    const timer = setTimeout(() => {
      began.current = performance.now();
      setMissing((left) => Math.max(0, left - size.current));
    }, 1);
    return () => clearTimeout(timer);
  }, [missing]);
  return whole ? 0 : Math.min(missing, count);
}

/** A function that stays the same from one render to the next and always runs the newest version, so
 *  passing it down does not make a memoized child render again. For event handlers only. */
export function useStable<A extends unknown[], R>(handler: (...args: A) => R): (...args: A) => R {
  const newest = useRef(handler);
  useLayoutEffect(() => {
    newest.current = handler;
  });
  return useCallback((...args: A) => newest.current(...args), []);
}
