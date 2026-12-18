import { findGlobalSelectors, formatGlobalCssError } from "./globalCss";

function globalSelectors(css: string): string[] {
  return findGlobalSelectors(css).map(({ selector }) => selector);
}

describe("findGlobalSelectors", () => {
  it.each([
    "*",
    "*::before",
    "html",
    "body",
    ":root",
    "button",
    "h1 + p",
    "::selection",
    "::-webkit-scrollbar",
    ":focus-visible",
    "[hidden]",
    'input[type="checkbox"]',
    "button:not(.my-panel)",
    ":is(.my-panel, p)",
    "body.my-panel",
    "html.dark body",
    ":root.dark",
    ".my-panel :root",
    ":global(body)",
    ":global button",
  ])("reports %s", (selector) => {
    expect(globalSelectors(`${selector} { color: red; }`)).toEqual([selector]);
  });

  it.each([
    ".my-panel",
    ".my-panel button",
    ".my-panel > *",
    "#my-panel p",
    "[data-panel] p",
    '[class*="my-"] p',
    "html.dark .my-panel",
    ":root[data-theme=dark] .my-panel",
    "button.my-button",
    ":is(.my-panel, .my-dialog) p",
    ":where(.my-panel) *",
    ":host",
    ":global(.my-panel) button",
  ])("allows %s", (selector) => {
    expect(globalSelectors(`${selector} { color: red; }`)).toEqual([]);
  });

  it("reports only the global selectors in a list", () => {
    expect(globalSelectors(":root, :host, .my-panel { color: red; }")).toEqual([":root"]);
  });

  it("allows rules that only declare custom properties", () => {
    const css = `
      :root { --my-panel-accent: red; }
      :root, :host { --spacing: 4px; /* theme */ }
      *, ::before { --tw-ring-offset-width: 0px; }
    `;
    expect(globalSelectors(css)).toEqual([]);
  });

  it("reports custom property rules that also restyle elements", () => {
    expect(globalSelectors(":root { --accent: red; color: var(--accent); }")).toEqual([":root"]);
    expect(globalSelectors("body { --accent: red; & p { color: red; } }")).toEqual(["body"]);
  });

  it("checks rules inside @media, @supports and @layer", () => {
    const css = `
      @media (min-width: 100px) { body { margin: 0; } }
      @supports (display: grid) { p { display: grid; } }
      @layer base { *, ::before { box-sizing: border-box; } }
    `;
    expect(globalSelectors(css)).toEqual(["body", "p", "*", "::before"]);
  });

  it("ignores keyframes, @scope and nested rules", () => {
    const css = `
      @keyframes spin { from { rotate: 0deg; } to { rotate: 360deg; } }
      @-webkit-keyframes spin { 50% { rotate: 180deg; } }
      @scope (.my-panel) { p { color: red; } }
      @font-face { font-family: Mine; src: url(mine.woff2); }
      .my-panel { & p { color: red; } p { color: blue; } }
    `;
    expect(globalSelectors(css)).toEqual([]);
  });

  it("reports the rule's location", () => {
    expect(findGlobalSelectors(".a {}\n\n  body { margin: 0; }")).toEqual([
      { selector: "body", line: 3, column: 3 },
    ]);
  });
});

describe("formatGlobalCssError", () => {
  it("lists each selector with its location", () => {
    const message = formatGlobalCssError("src/styles.css", [
      { selector: "body", line: 3, column: 1 },
      { selector: "*", line: 7, column: 1 },
    ]);
    expect(message).toContain("src/styles.css:3:1  body");
    expect(message).toContain("src/styles.css:7:1  *");
    expect(message).toContain("#styling-your-extension");
  });
});
