// Removes the links a caller hides (channel-web: file downloads, which chat draws as chips from persisted attachments)
// from parsed markdown, keeping prose, other links and code that merely mentions one. Ported from channel-web's
// `remarkFileDownloads` (lib/remark-file-downloads.ts) with its file-download test replaced by the caller's predicate.
//
// It runs on the mdast, BEFORE the URL policy: safeUrl would blank an `ax://` href but leave its label on screen as a
// second, dead download control, and it would hand the predicate '' instead of the URL it has to judge.

// A local structural node, so the package needn't depend on @types/mdast.
interface MarkdownNode {
  type: string;
  url?: string;
  identifier?: string;
  value?: string;
  children?: MarkdownNode[];
}

// A paragraph left holding only this (whitespace, emoji, or emphasis of them) was a hidden link's decoration: "📎 [file](…)".
function isDecoration(node: MarkdownNode): boolean {
  if (node.type === 'text') {
    return (node.value ?? '').replace(/[\s\p{Extended_Pictographic}\uFE0F\u200D]/gu, '') === '';
  }
  return (node.type === 'emphasis' || node.type === 'strong') && (node.children ?? []).every(isDecoration);
}

/**
 * A unified plugin that drops every `link`, and every `linkReference` whose definition's URL, that `hide` accepts. The
 * definitions themselves render nothing; a reference to one is judged by its URL (the first definition of a label wins,
 * as in CommonMark). Paragraphs left holding only decoration go too.
 */
export function remarkHideLinks(hide: (url: string) => boolean) {
  return function hideLinks() {
    return (tree: MarkdownNode) => {
      const definitions = new Map<string, string>();
      function collect(node: MarkdownNode) {
        if (node.type === 'definition' && node.identifier !== undefined && node.url !== undefined && !definitions.has(node.identifier)) {
          definitions.set(node.identifier, node.url);
        }
        node.children?.forEach(collect);
      }
      collect(tree);

      function clean(node: MarkdownNode): boolean {
        if (node.children === undefined) return false;
        let removed = false;
        node.children = node.children.filter((child) => {
          const url =
            child.type === 'link' ? child.url : child.type === 'linkReference' ? definitions.get(child.identifier ?? '') : undefined;
          if (url !== undefined && hide(url)) {
            removed = true;
            return false;
          }
          const nestedRemoval = clean(child);
          removed ||= nestedRemoval;
          return !(nestedRemoval && child.type === 'paragraph' && (child.children ?? []).every(isDecoration));
        });
        return removed;
      }
      clean(tree);
    };
  };
}
