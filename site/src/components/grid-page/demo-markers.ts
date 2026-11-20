// A grid guide places a live demo with a Markdown line such as
// `<!-- grid-demo: column-types -->`. An HTML comment renders as nothing on
// its own, and in the Markdown served to coding agents it reads as a note
// rather than as markup. The MarkdownContent override splits a page's rendered
// HTML at these comments and renders the demo in each one's place.

const marker = /<!--\s*grid-demo:\s*([a-z0-9-]+)\s*-->/g;

export type ContentPart = { kind: "html"; html: string } | { kind: "demo"; id: string };

export function hasDemoMarker(markdown: string): boolean {
  return new RegExp(marker.source).test(markdown);
}

export function splitAtDemoMarkers(html: string): ContentPart[] {
  const parts: ContentPart[] = [];
  let last = 0;
  for (const match of html.matchAll(marker)) {
    parts.push({ kind: "html", html: html.slice(last, match.index) });
    parts.push({ kind: "demo", id: match[1] });
    last = match.index + match[0].length;
  }
  parts.push({ kind: "html", html: html.slice(last) });
  return parts;
}
