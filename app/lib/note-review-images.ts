import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkRehype from "remark-rehype";
import { bodyWithoutFrontMatter } from "./frontmatterBody";
import { frontMatter } from "./frontmatter";
import { reviewImageId } from "./image-review";
import type { Root, RootContent } from "hast";

type ReviewImage = { start: number; end: number; label: string };
const markdown = unified().use(remarkParse).use(remarkGfm).use(remarkRehype);

/** Match the rendered Markdown, including reference images, and ignore code and front matter. */
export function noteReviewImages(content: string): Map<string, ReviewImage> {
  const source = bodyWithoutFrontMatter(content, frontMatter(content));
  const tree = markdown.runSync(markdown.parse(source));
  const images = new Map<string, ReviewImage>();
  function visit(node: Root | RootContent) {
    if (node.type === "element" && node.tagName === "img") {
      const { src, alt } = node.properties;
      const id = typeof src === "string" ? reviewImageId(src) : null;
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (id && start !== undefined && end !== undefined && !images.has(id)) {
        const label = typeof alt === "string" ? alt.trim().slice(0, 160) : "";
        images.set(id, { start, end, label: label || "Image" });
      }
    }
    if ("children" in node) node.children.forEach(visit);
  }
  visit(tree);
  return images;
}
