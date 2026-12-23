import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ReactNode } from "react";

type Translate = (text: string, vars?: Record<string, string | number>) => string;

/** A model's Markdown as page elements. Kept with its parser in a file of its own, so that both load
 *  only when there is Markdown to show (see markdown.tsx). */
export function renderMarkdown(content: string, t: Translate): ReactNode {
  return Markdown({
    remarkPlugins: [remarkGfm],
    components: {
      a: (props) => (
        <a {...props} target="_blank" rel="noreferrer noopener" />
      ),
      // Rove's pages never load remote images (a model could be steered into leaking data
      // through an image URL), so show those as links rather than broken pictures.
      img: ({ src, alt }) =>
        typeof src === "string" && /^data:image\//.test(src) ? (
          <img src={src} alt={alt || ""} />
        ) : (
          <a href={typeof src === "string" ? src : undefined} target="_blank" rel="noreferrer noopener">
            {t("Image: {name}", { name: alt || (typeof src === "string" ? src : "") })}
          </a>
        ),
    },
    children: content,
  });
}

/** Rove's own release notes, as they are. */
export function renderNotes(content: string): ReactNode {
  return Markdown({ remarkPlugins: [remarkGfm], children: content });
}
