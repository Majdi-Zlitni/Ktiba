import { describe, expect, it } from "vitest";
import exactLesson from "./fixtures/ai103-lesson-exact.md?raw";
import contributing from "../CONTRIBUTING.md?raw";
import readme from "../README.md?raw";
import { localImagesInMarkdown, normalizeRichSource, parseLosslessMarkdown, parseRichSource } from "./rich";

describe("rich Markdown conversion", () => {
  it.each([
    ["CONTRIBUTING.md", contributing],
    ["README.md", readme],
  ])("accepts the current %s in LF and CRLF without mistaking code for HTML", (_name, text) => {
    const lf = text.replace(/\r\n/g, "\n");
    for (const source of [lf, lf.replace(/\n/g, "\r\n")]) {
      expect(parseRichSource(source)).toMatchObject({ document: { type: "doc" } });
    }
  });

  it.each(["LF", "CRLF"])("preserves the exact AI-103 lesson with %s line endings", (ending) => {
    expect(exactLesson).toContain("\r\n");
    const source = ending === "LF" ? exactLesson.replace(/\r\n/g, "\n") : exactLesson;
    expect(parseRichSource(source)).toMatchObject({
      lineEnding: ending === "LF" ? "\n" : "\r\n",
      suffix: ending === "LF" ? "\n" : "\r\n",
      preserved: expect.any(Object),
    });
  });

  it("accepts supported source only when serialization is byte-for-byte identical", () => {
    expect(parseLosslessMarkdown("# Heading\n\n**bold**")).toMatchObject({ type: "doc" });
    expect(parseLosslessMarkdown("# Heading\n")).toMatchObject({ type: "doc" });
    expect(parseLosslessMarkdown("# Heading\r\n")).toMatchObject({ type: "doc" });
    expect(parseLosslessMarkdown("# Heading\r\n\r\n")).toMatchObject({ type: "doc" });
  });

  it("rejects embedded HTML and unsupported syntax without changing source", () => {
    expect(() => parseLosslessMarkdown("<img src=\"https://example.com/image.png\">")).toThrow("embedded HTML");
    expect(() => parseLosslessMarkdown("text <span>HTML</span>")).toThrow("embedded HTML");
    expect(() => normalizeRichSource("text <!-- hidden -->")).toThrow("embedded HTML");
  });

  it.each(["\n", "\r\n"])("preserves GFM table source with %j line endings", (newline) => {
    const source = ["Before", "", "| a | b |", "| --- | --- |", "| c | d |", "", "After"].join(newline);
    expect(parseRichSource(source)).toMatchObject({ preserved: expect.any(Object), lineEnding: newline });
  });

  it("accepts supported details toggles without allowing other HTML", () => {
    const source = "<details>\n<summary>More</summary>\n\nExtra text\n\n</details>";
    expect(parseRichSource(source).document).toMatchObject({
      content: [{ type: "toggle", content: [{ type: "toggleSummary" }, { type: "paragraph" }] }],
    });
    expect(() => parseRichSource("<details>\n<summary>More</summary>\n\n<script>x</script>\n\n</details>")).toThrow("embedded HTML");
    expect(parseRichSource("<details>\n<summary>More</summary>\n\n![x](image.png)\n\n</details>").document)
      .toMatchObject({ content: [{ type: "toggle" }] });
    expect(parseRichSource(`Before\n${source}`).document).toMatchObject({
      content: [{ type: "paragraph" }, { type: "toggle" }],
    });
  });

  it("supports a task list when the exact source survives conversion", () => {
    expect(parseLosslessMarkdown("- [ ] Task")).toMatchObject({ type: "doc" });
  });

  it("supports a fenced JavaScript block without changing its source", () => {
    expect(parseLosslessMarkdown("```javascript\nconst answer = 42;\n```")).toMatchObject({ type: "doc" });
  });

  it("allows HTML-like text inside code without allowing embedded HTML", () => {
    expect(parseLosslessMarkdown("Try `print('<div>')`.\n\n```html\n<div>example</div>\n```"))
      .toMatchObject({ type: "doc" });
    expect(parseLosslessMarkdown("Try `<details>` / `<summary>` in a paragraph."))
      .toMatchObject({ type: "doc" });
    expect(() => parseLosslessMarkdown("Try <details>HTML</details> in a paragraph."))
      .toThrow("embedded HTML");
  });

  it.each(["\n", "\r\n"])("accepts a technical lesson with raw URLs and %j line endings", (newline) => {
    const source = [
      "# HTTP and Python", "",
      "A practical lesson on requests and responses.", "",
      "1. Send a request",
      "2. Read the response", "",
      "- Open https://example.com/api?name=python.",
      "- Run `requests.get(url)` and inspect `HTTP 200`.", "",
      "Header\tValue",
      "Accept\tapplication/json", "",
    ].join(newline);
    const parsed = parseRichSource(source);
    expect(parsed.document.type).toBe("doc");
    expect(parsed.lineEnding).toBe(newline);
    expect(parsed.suffix).toBe(newline);
  });

  it("accepts the native reproduction lesson without normalization", () => {
    const source = [
      "# HTTP and Python lesson", "",
      "This lesson explains how a Python client calls an API. Read https://example.com/api for details.", "",
      "1. Prepare a request", "2. Send the request", "",
      "- Check the status code.", "- Parse the JSON response.", "",
      "Name\tValue\tMeaning", "GET\t200\tRequest succeeded", "POST\t201\tResource created", "",
      "Use `requests.get(url)` and inspect `response.status_code`.", "",
      "An HTTP request contains a method, a path and headers.", "",
    ].join("\n");
    expect(parseRichSource(source)).toMatchObject({ lineEnding: "\n", suffix: "\n" });
  });

  it("distinguishes bare URLs from explicitly written links", () => {
    expect(parseLosslessMarkdown("https://example.com and [https://example.com](https://example.com)"))
      .toMatchObject({ type: "doc" });
    expect(parseLosslessMarkdown("![alt](https://example.com/a.png)")).toMatchObject({ type: "doc" });
  });

  it("continues rejecting mixed line endings when they cannot round-trip", () => {
    expect(() => parseLosslessMarkdown("First\r\n\r\nSecond\n\nThird")).toThrow("cannot preserve");
  });

  it("keeps image attributes in normalized Markdown and finds local assets", () => {
    const source = "![alt](images/a%20b.png \"title\")\n\n![web](https://example.com/a.png)";
    expect(parseLosslessMarkdown(normalizeRichSource(source))).toEqual(parseLosslessMarkdown(source));
    expect(localImagesInMarkdown(source)).toEqual(["images/a b.png"]);
    expect(localImagesInMarkdown("`![not an image](x.png)`")).toEqual([]);
    expect(parseLosslessMarkdown(source)).toMatchObject({
      content: [{ type: "paragraph", content: [{ type: "image", attrs: { src: "images/a%20b.png", alt: "alt", title: "title" } }] },
        { type: "paragraph", content: [{ type: "image" }] }],
    });
    expect(() => localImagesInMarkdown("![bad](images/%zz.png)")).toThrow();
  });
});
