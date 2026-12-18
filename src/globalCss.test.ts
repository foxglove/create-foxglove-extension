import postcss, { type Root } from "postcss";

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
    ":has(.my-panel) p",
    "div:has(> .my-panel)",
    ":is(body).my-panel",
    '[class*="Button"] p',
    "[class$=-root]",
    '[class="my-panel" i] p',
    ".mosaic-window",
    "&.my-panel",
    "#root",
    "#root > div",
    "[data-color-mode=dark]",
    ".MuiButton-root",
    ".Mui-disabled",
    "[class] *",
    "[id] p",
  ])("reports %s", (selector) => {
    expect(globalSelectors(`${selector} { color: red; }`)).toEqual([selector]);
  });

  it.each([
    ".my-panel",
    ".my-panel button",
    ".my-panel > *",
    "#my-panel p",
    "[data-panel] p",
    "html.dark .my-panel",
    ":root[data-theme=dark] .my-panel",
    "button.my-button",
    ":is(.my-panel, .my-dialog) p",
    ":where(.my-panel) *",
    ":host",
    ":global(.my-panel) button",
    ".my-panel:has(> img)",
    '[id="my-panel"] p',
    "ag-grid",
    '.markdown-body, [data-theme="dark"]',
    '[class*="my-"] p',
    'code[class*="language-"]',
    '[class*=" bi-"]::before',
    "::-ms-clear",
    "body, ::-ms-clear",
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
    expect(globalSelectors(":root { --bg: #fff; @media print { color: black; } }")).toEqual([
      ":root",
    ]);
    expect(globalSelectors("body { --accent: red; & p { color: red; } }")).toEqual(["& p"]);
  });

  it("ignores CSS Modules :export and :import blocks", () => {
    const css = ':export { accent: #ff0000; }\n:import("./theme.css") { accent: accent; }';
    expect(globalSelectors(css)).toEqual([]);
  });

  it("allows custom properties in at-rules nested in a rule", () => {
    const css = ":root { --bg: #fff; @media (prefers-color-scheme: dark) { --bg: #000; } }";
    expect(globalSelectors(css)).toEqual([]);
  });

  it("resolves nested selectors against their parent rule", () => {
    const css = `
      .my-panel {
        & p { color: red; }
        p { color: red; }
        > button { color: red; }
        :not(&) { color: red; }
        div:has(> &) { padding: 0; }
        @media print { body & { color: black; } }
      }
    `;
    expect(globalSelectors(css)).toEqual([":not(&)", "div:has(> &)"]);
  });

  it("checks the root of @scope", () => {
    const css = `
      @scope (body) { button { all: unset; } }
      @scope (.my-panel) { p { color: red; } }
      @scope (.my-panel) to (.content) { p { color: red; } }
      @scope (.my-panel:not(.hidden)) { p { color: red; } }
      @scope { p { color: red; } }
      body { @scope (.my-panel) { color: red; } }
    `;
    expect(globalSelectors(css)).toEqual(["@scope (body)"]);
  });

  it("checks Internet Explorer pseudos inside :is(), where browsers keep the rest", () => {
    expect(globalSelectors(":is(::-ms-clear, body) { margin: 0; }")).toEqual([
      ":is(::-ms-clear, body)",
    ]);
  });

  it("treats :scope outside @scope as the document root", () => {
    expect(globalSelectors(":scope.my-panel { color: red; }")).toEqual([":scope.my-panel"]);
  });

  it("stays fast for deeply nested selector lists", () => {
    let css = "color: red;";
    for (let depth = 0; depth < 20; depth++) {
      css = `.a${depth}, .b${depth} { & + & { ${css} } }`;
    }
    const start = Date.now();
    expect(globalSelectors(css)).toEqual([]);
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it("reports only selectors that escape Vue's <style scoped>", () => {
    const css =
      "button { color: red; }\n:global(body) { margin: 0; }\n::v-global(p) { color: red; }";
    expect(findGlobalSelectors(css, { vueScoped: true }).map(({ selector }) => selector)).toEqual([
      ":global(body)",
      "::v-global(p)",
    ]);
  });

  it("reports rules whose selector it can't parse", () => {
    expect(globalSelectors("body, :where(p, !!) { margin: 0; }")).toEqual(["body, :where(p, !!)"]);
  });

  it("reports positions after comments in a selector list", () => {
    expect(findGlobalSelectors(".a, /* reset */ body { margin: 0; }")).toEqual([
      { selector: "body", line: 1, column: 17 },
    ]);
  });

  it("reports each selector once, at its own position, on one line", () => {
    expect(findGlobalSelectors("button,\n  input, body, body,\nhtml\n  p { margin: 0; }")).toEqual([
      { selector: "button", line: 1, column: 1 },
      { selector: "input", line: 2, column: 3 },
      { selector: "body", line: 2, column: 10 },
      { selector: "html p", line: 3, column: 1 },
    ]);
  });

  it("reports original locations through a source map", () => {
    const original = ".my-panel { color: red; }\n\nbody { margin: 0; }\n";
    const result = postcss([
      (root: Root) => {
        root.prepend(postcss.rule({ selector: ".generated", nodes: [] }));
      },
    ]).process(original, {
      from: "/project/src/styles.css",
      to: "/project/src/styles.css",
      map: { inline: false, annotation: false },
    });
    expect(
      findGlobalSelectors(result.css, {
        from: "/project/src/styles.css",
        map: result.map.toJSON(),
      }),
    ).toEqual([{ selector: "body", file: "/project/src/styles.css", line: 3, column: 1 }]);
  });

  it("maps selectors on a rule's later lines from the rule's mapped start", () => {
    // PostCSS maps only the start of each rule.
    const original = ".my-panel { color: red; }\nbutton,\ninput { margin: 0; }\n";
    const result = postcss([
      (root: Root) => {
        root.prepend(postcss.rule({ selector: ".generated", nodes: [] }));
      },
    ]).process(original, {
      from: "/project/src/styles.css",
      to: "/project/src/styles.css",
      map: { inline: false, annotation: false },
    });
    expect(
      findGlobalSelectors(result.css, {
        from: "/project/src/styles.css",
        map: result.map.toJSON(),
      }),
    ).toEqual([
      { selector: "button", file: "/project/src/styles.css", line: 2, column: 1 },
      { selector: "input", file: "/project/src/styles.css", line: 3, column: 1 },
    ]);
  });

  it("reads a PostCSS AST, where each node keeps its own source", () => {
    const root = postcss.parse(".my-panel { color: red; }\nbody { margin: 0; }", {
      from: "/project/node_modules/reset/reset.css",
    });
    expect(findGlobalSelectors(root)).toEqual([
      { selector: "body", file: "/project/node_modules/reset/reset.css", line: 2, column: 1 },
    ]);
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

  it("lists at most 20 selectors", () => {
    const found = Array.from({ length: 25 }, (_, index) => ({
      selector: `h${index}`,
      line: index,
    }));
    const message = formatGlobalCssError("src/styles.css", found);
    expect(message).toContain("src/styles.css:19:1  h19");
    expect(message).not.toContain("h20");
    expect(message).toContain("...and 5 more");
  });
});
