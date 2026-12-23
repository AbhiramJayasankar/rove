import { memo, useMemo, type ReactNode } from "react";
import { useLanguage, useT } from "./i18n";
import { lazy, useLazy } from "./lazy";

/** The Markdown parser is a quarter of Rove's script and is of no use in an empty chat: it is read
 *  with the first chat that is opened, or when the page has been idle for a moment. */
export const markdown = lazy(() => import("./MarkdownView"));

/** Finished answers that were shown lately, so going back to a chat does not parse them again. */
const KEEP = 80, KEEP_CHARS = 400_000;
const rendered = new Map<string, ReactNode>();
let keptChars = 0;
function remember(key: string, node: ReactNode) {
  rendered.set(key, node);
  keptChars += key.length;
  for (const old of rendered.keys()) {
    if (rendered.size <= KEEP && keptChars <= KEEP_CHARS) break;
    rendered.delete(old);
    keptChars -= old.length;
  }
}
function recall(key: string): ReactNode | undefined {
  const node = rendered.get(key);
  if (node === undefined) return undefined;
  // Newest last: the one shown longest ago goes first.
  rendered.delete(key);
  rendered.set(key, node);
  return node;
}

/** Text a model wrote. `growing` marks text that is still being written, whose versions are not kept. */
const Markdown = memo(function Markdown({ content, growing }: { content: string; growing?: boolean }) {
  const view = useLazy(markdown);
  const { language } = useLanguage();
  const t = useT();
  const node = useMemo(() => {
    if (!view) return null;
    const key = `${language}\n${content}`;
    const known = recall(key);
    if (known !== undefined) return known;
    const fresh = view.renderMarkdown(content, t);
    if (!growing) remember(key, fresh);
    return fresh;
  }, [view, content, growing, language, t]);
  return <div className="markdown">{node}</div>;
});
export default Markdown;
