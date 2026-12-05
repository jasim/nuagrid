// Text measurers for content-sized columns (FC-1, lemma L2): canvas
// `measureText` in the font the grid's own CSS gives a body cell and a
// header label. The fonts are read once from probe elements placed inside
// the level root, so app and preset CSS apply to them exactly as to real
// cells.

import { cachedTextMeasurer, type Px, type TextMeasurer } from "../../geometry";

export type CellTextStyle = {
  readonly measurer: TextMeasurer;
  /** Horizontal padding plus the inline-end border. */
  readonly chromePx: Px;
};

export type ProbedStyles = {
  readonly cell: CellTextStyle;
  readonly header: CellTextStyle;
  readonly rowHeaderGutterPx: Px;
  readonly nestedRowHeaderGutterPx: Px;
};

export function probeStyles(root: HTMLElement): ProbedStyles {
  const doc = root.ownerDocument;
  const probe = doc.createElement("div");
  probe.setAttribute("aria-hidden", "true");
  probe.style.cssText =
    "position:absolute;visibility:hidden;pointer-events:none;left:0;top:0;contain:layout style";
  probe.innerHTML =
    '<div data-grid-part="header-row"><div data-grid-part="header-cell"><div data-grid-part="cell-content"><span data-grid-part="header-label">M</span></div></div></div>' +
    '<div data-grid-part="row"><div data-grid-part="cell"><div data-grid-part="cell-content"><span>M</span></div></div></div>';
  root.appendChild(probe);
  try {
    const label = probe.querySelector<HTMLElement>('[data-grid-part="header-label"]')!;
    const headerCell = probe.querySelector<HTMLElement>('[data-grid-part="header-cell"]')!;
    const headerContent = headerCell.firstElementChild as HTMLElement;
    const cell = probe.querySelector<HTMLElement>('[data-grid-part="cell"]')!;
    const cellContent = cell.firstElementChild as HTMLElement;
    const cellText = cellContent.firstElementChild as HTMLElement;
    const rootStyle = getComputedStyle(root);
    return {
      cell: {
        measurer: textMeasurer(getComputedStyle(cellText)),
        chromePx: horizontalChrome(getComputedStyle(cellContent), getComputedStyle(cell)),
      },
      header: {
        measurer: textMeasurer(getComputedStyle(label)),
        chromePx: horizontalChrome(getComputedStyle(headerContent), getComputedStyle(headerCell)),
      },
      rowHeaderGutterPx: pxVar(rootStyle, "--nua-grid-row-header-column-width", 40),
      nestedRowHeaderGutterPx: pxVar(rootStyle, "--nua-nested-row-header-column-width", 30),
    };
  } finally {
    probe.remove();
  }
}

function horizontalChrome(content: CSSStyleDeclaration, cell: CSSStyleDeclaration): Px {
  return (
    px(content.paddingLeft) +
    px(content.paddingRight) +
    px(cell.paddingLeft) +
    px(cell.paddingRight) +
    px(cell.borderLeftWidth) +
    px(cell.borderRightWidth)
  );
}

function px(value: string): Px {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

function pxVar(style: CSSStyleDeclaration, name: string, fallback: Px): Px {
  const raw = style.getPropertyValue(name).trim();
  if (!raw.endsWith("px")) return fallback;
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * A measurer for text drawn in `style`: its font, letter spacing and text
 * transform. Falls back to an estimate where there is no canvas (jsdom).
 */
export function textMeasurer(style: CSSStyleDeclaration): TextMeasurer {
  const transform = style.textTransform;
  const shape = (text: string) =>
    transform === "uppercase"
      ? text.toUpperCase()
      : transform === "lowercase"
        ? text.toLowerCase()
        : text;
  const context = canvasContext();
  const fontSize = px(style.fontSize) || 14;
  const letterSpacing = style.letterSpacing === "normal" ? 0 : px(style.letterSpacing);
  if (!context) {
    return cachedTextMeasurer({
      measure: (text) => shape(text).length * (fontSize * 0.6 + letterSpacing),
    });
  }
  const font =
    style.font ||
    `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  return cachedTextMeasurer({
    measure: (text) => {
      const shaped = shape(text);
      context.font = font;
      return context.measureText(shaped).width + letterSpacing * shaped.length;
    },
  });
}

let sharedContext: CanvasRenderingContext2D | null | undefined;

function canvasContext(): CanvasRenderingContext2D | null {
  if (sharedContext !== undefined) return sharedContext;
  try {
    if (typeof document === "undefined") return (sharedContext = null);
    // jsdom has a canvas element but no 2D context without the canvas package.
    if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) {
      return (sharedContext = null);
    }
    sharedContext = document.createElement("canvas").getContext("2d");
  } catch {
    sharedContext = null;
  }
  return sharedContext;
}
