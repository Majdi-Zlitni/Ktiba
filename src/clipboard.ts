export function transferFiles(transfer: DataTransfer): { files: File[]; valid: boolean; hasFiles: boolean } {
  const files = Array.from(transfer.files);
  const items = Array.from(transfer.items ?? []).filter((item) => item.kind === "file");
  if (!items.length) return { files, valid: true, hasFiles: files.length > 0 };
  const itemFiles = items.map((item) => item.getAsFile());
  const fromItems = itemFiles.filter((file): file is File => file !== null);
  if (fromItems.length !== items.length) return { files: [], valid: false, hasFiles: true };
  if (files.length && (files.length !== fromItems.length || files.some((file, index) => {
    const other = fromItems[index];
    return file.name !== other.name || file.size !== other.size || file.type !== other.type
      || file.lastModified !== other.lastModified;
  }))) return { files: [], valid: false, hasFiles: true };
  return { files: files.length ? files : fromItems, valid: true, hasFiles: true };
}

export function imageTransferHasOtherContent(transfer: DataTransfer) {
  const html = transfer.getData("text/html");
  const plain = transfer.getData("text/plain").trim();
  const uriList = transfer.getData("text/uri-list").trim();
  const markdown = transfer.getData("text/markdown").trim();
  const extraText = Array.from(transfer.types ?? []).some((type) =>
    type.startsWith("text/") && !["text/plain", "text/html", "text/uri-list", "text/markdown"].includes(type)
    && Boolean(transfer.getData(type).trim()));
  const template = document.createElement("template");
  template.innerHTML = html;
  const elements = Array.from(template.content.querySelectorAll("*"));
  const images = elements.filter((element) => element.tagName === "IMG");
  if (markdown || extraText || template.content.textContent?.trim() || images.length > 1
    || elements.some((element) => !["IMG", "A", "P", "DIV", "SPAN"].includes(element.tagName))) return true;
  const src = images[0]?.getAttribute("src") ?? "";
  const links = elements.filter((element) => element.tagName === "A");
  if (links.some((link) => link.getAttribute("href") !== src)) return true;
  if (!plain && !uriList) return false;
  if (images.length !== 1 || !/^https?:\/\//i.test(src)) return true;
  return Boolean((plain && plain !== src) || (uriList && uriList !== src));
}

export function unsupportedTransferContent(transfer: DataTransfer | null) {
  if (!transfer) return false;
  if (transferFiles(transfer).hasFiles) return true;
  const html = transfer.getData("text/html");
  if (!html) return false;
  const template = document.createElement("template");
  template.innerHTML = html;
  return Boolean(template.content.querySelector("img, picture, video, audio, iframe, object, embed, canvas, svg, math, input, textarea, select"));
}

export function unsupportedClipboardContent(event: ClipboardEvent) {
  return unsupportedTransferContent(event.clipboardData);
}
