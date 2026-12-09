import { Node, mergeAttributes } from "@tiptap/core";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";

export function localImagePath(src: string): string | null {
  if (/^(?:https?:)?\/\//i.test(src)) return null;
  return decodeURIComponent(src.split(/[?#]/, 1)[0]);
}

export function createRichImage(documentPath: () => string | undefined) {
  return Node.create({
    name: "image",
    inline: true,
    group: "inline",
    atom: true,
    draggable: true,
    addAttributes() {
      return { src: { default: "" }, alt: { default: "" }, title: { default: null } };
    },
    parseHTML() { return [{ tag: "img[src]" }]; },
    renderHTML({ HTMLAttributes }) { return ["img", mergeAttributes(HTMLAttributes)]; },
    parseMarkdown(token, helpers) {
      return helpers.createNode("image", { src: token.href ?? "", alt: token.text ?? "", title: token.title ?? null });
    },
    renderMarkdown(node) {
      const alt = String(node.attrs?.alt ?? "").replace(/[\\[\]]/g, "\\$&");
      const src = String(node.attrs?.src ?? "").replace(/\\/g, "\\\\").replace(/>/g, "\\>");
      const title = node.attrs?.title ? ` "${String(node.attrs.title).replace(/["\\]/g, "\\$&")}"` : "";
      return `![${alt}](<${src}>${title})`;
    },
    addNodeView() {
      return ({ node }) => {
        const dom = document.createElement("span");
        dom.className = "rich-image";
        dom.contentEditable = "false";
        const image = document.createElement("img");
        const status = document.createElement("span");
        status.className = "rich-image-error";
        dom.append(image, status);
        let version = 0;
        const load = (current: typeof node) => {
          const currentVersion = ++version;
          const src = String(current.attrs.src ?? "");
          image.alt = String(current.attrs.alt ?? "");
          image.title = String(current.attrs.title ?? "");
          image.hidden = true;
          status.textContent = `Loading image: ${image.alt || src}`;
          let relative: string | null;
          try { relative = localImagePath(src); }
          catch {
            status.textContent = `Image unavailable: invalid path ${src}`;
            return;
          }
          if (!relative) {
            status.textContent = `Image unavailable offline: ${src}`;
            return;
          }
          void invoke<string>("resolve_image", { relative, documentPath: documentPath() ?? null }).then((path) => {
            if (version !== currentVersion) return;
            image.onload = () => { if (version === currentVersion) { image.hidden = false; status.textContent = ""; } };
            image.onerror = () => { if (version === currentVersion) status.textContent = `Image unavailable: ${src}`; };
            image.src = convertFileSrc(path);
          }).catch((reason: unknown) => {
            if (version === currentVersion) status.textContent = `Image unavailable: ${String(reason)}`;
          });
        };
        load(node);
        return {
          dom,
          update(next) {
            if (next.type.name !== "image") return false;
            load(next);
            return true;
          },
          destroy() { version++; },
        };
      };
    },
  });
}
