import postcss, { type AtRule, type Container, type Input, type Rule } from "postcss";
import selectorParser from "postcss-selector-parser";

// Foxglove loads extension CSS into the app's own document, so any rule that isn't scoped to the
// extension's elements restyles the app too. These helpers find those rules so the build can fail.

export const STYLING_DOCS_URL =
  "https://github.com/foxglove/create-foxglove-extension#styling-your-extension";

export type GlobalSelector = {
  selector: string;
  /** The file the rule comes from, when a source map traces it to a file other than the input */
  file?: string;
  line?: number;
  column?: number;
};

export type FindGlobalSelectorsOptions = {
  /** Path of the CSS file, used to resolve a source map */
  from?: string;
  /** Source map from an earlier loader, such as postcss-loader, to report original locations */
  map?: string | object;
};

// Child rules of these at-rules select keyframes, pages or font features rather than elements.
const NON_ELEMENT_AT_RULES = /^(?:-[a-z]+-)?keyframes$|^page$|^font-feature-values$/i;

// Pseudo-classes that match when one of their arguments matches. A class inside them still scopes
// the selector. `:not(.foo)` is left out because it matches every element without that class, and
// `:has(.foo)` because it matches the ancestors and siblings of `.foo`, which are app elements.
const MATCHING_PSEUDOS = /^:(?:is|where|matches|-webkit-any|-moz-any)$/i;

// CSS Modules wrappers. Their argument is checked as if it were written without them.
const CSS_MODULES_PSEUDOS = /^:(?:global|local)$/i;

// CSS Modules `:export` and `:import(...)` blocks pass values between modules. css-loader removes
// them, so they never reach the page.
const ICSS_BLOCK = /^:(?:export|import\()/i;

// Internet Explorer's pseudo-classes and pseudo-elements. Browsers that run Foxglove drop any rule
// whose selector list contains one, so the rule can't restyle anything.
const DROPPED_PSEUDOS = /^::?-ms-/i;

// Hooks on the Foxglove app's own elements, or that UI libraries put on the page's `<html>`
// element. A selector that relies on one of them matches app elements, so it isn't scoped.
const APP_IDS = new Set(["root", "splash-screen"]);
const APP_ATTRIBUTES = new Set([
  "data-color-mode",
  "data-joy-color-scheme",
  "data-mui-color-scheme",
  "data-testid",
  "data-theme",
]);
// MUI's global class names, such as `MuiButton-root` and `Mui-disabled`
const APP_CLASS_PREFIX = "Mui";

const MAX_REPORTED_SELECTORS = 20;

type Position = { line: number; column: number };

type Context = {
  readonly input: Input;
  /** Whether `input` has a source map to trace positions back through */
  readonly hasMap: boolean;
  readonly found: GlobalSelector[];
  readonly reported: Set<string>;
};

/** Returns every selector in `css` that can match elements outside the extension. */
export function findGlobalSelectors(
  css: string,
  options: FindGlobalSelectorsOptions = {},
): GlobalSelector[] {
  const root = postcss.parse(css, {
    from: options.from,
    map: options.map != undefined ? { prev: options.map } : undefined,
  });
  const input = root.source?.input;
  if (input == undefined) {
    return [];
  }
  const context: Context = {
    input,
    hasMap: options.map != undefined,
    found: [],
    reported: new Set(),
  };
  checkChildren(root, undefined, context);
  return context.found;
}

export function formatGlobalCssError(file: string, found: readonly GlobalSelector[]): string {
  const lines = found.slice(0, MAX_REPORTED_SELECTORS).map((item) => {
    const itemFile = item.file ?? file;
    const location =
      item.line != undefined ? `${itemFile}:${item.line}:${item.column ?? 1}` : itemFile;
    return `  ${location}  ${item.selector}`;
  });
  if (found.length > MAX_REPORTED_SELECTORS) {
    lines.push(`  ...and ${found.length - MAX_REPORTED_SELECTORS} more`);
  }
  return [
    `${file} has CSS rules that would restyle the Foxglove app, not just this extension:`,
    ...lines,
    "Scope each rule to your extension: give your panel's root element a class and put every rule " +
      "under it, for example `.my-panel button` instead of `button`. Rules on html, body and :root " +
      "are not allowed. If the rules come from a package, import a stylesheet from it that doesn't " +
      "include its global reset, or copy the stylesheet into your extension and scope its rules.",
    ...(file.includes("node_modules/")
      ? [
          `If you can't change or replace this stylesheet, add "${file}" to ` +
            "allowGlobalStyles.files in config.ts to allow it.",
        ]
      : []),
    `See ${STYLING_DOCS_URL}`,
  ].join("\n");
}

/**
 * Checks the rules in `container`. `parent` is the selector list of the rule that `container` is
 * nested in, if any, which nested selectors are resolved against.
 */
function checkChildren(container: Container, parent: string | undefined, context: Context): void {
  for (const node of container.nodes ?? []) {
    if (node.type === "rule") {
      checkRule(node, parent, context);
    } else if (node.type === "atrule") {
      checkAtRule(node, parent, context);
    }
  }
}

function checkRule(rule: Rule, parent: string | undefined, context: Context): void {
  const selectors = parseSelectors(rule.selector);
  if (selectors == undefined) {
    // Browsers skip only the parts of a forgiving selector list that they can't parse, so the
    // rest of the rule can still apply.
    report(rule.selector, rule.source?.start, context);
    return;
  }
  if (
    ICSS_BLOCK.test(rule.selector.trim()) ||
    selectors.some((selector) => containsPseudo(selector, DROPPED_PSEUDOS))
  ) {
    return;
  }
  const restyles = setsProperties(rule);
  const resolved: string[] = [];
  const reportedInRule = new Set<string>();
  for (const selector of selectors) {
    const effective = resolveNesting(selector, parent);
    resolved.push(effective);
    const text = selector.toString().replace(/\s+/g, " ").trim();
    if (restyles && !reportedInRule.has(text) && isGlobalSelector(effective)) {
      reportedInRule.add(text);
      report(text, selectorStart(rule, selector), context);
    }
  }
  checkChildren(rule, resolved.join(", "), context);
}

function checkAtRule(atRule: AtRule, parent: string | undefined, context: Context): void {
  if (NON_ELEMENT_AT_RULES.test(atRule.name)) {
    return;
  }
  if (atRule.name.toLowerCase() === "scope") {
    // `@scope (root)` styles only inside `root`. Without a prelude it styles only inside the
    // element that holds the stylesheet, which is the document's `<head>`.
    const start = /^\s*\(([^)]*)\)/.exec(atRule.params)?.[1];
    if (start == undefined) {
      return;
    }
    const startSelectors = parseSelectors(start);
    if (
      startSelectors == undefined ||
      startSelectors.some((selector) => isGlobalSelector(resolveNesting(selector, parent)))
    ) {
      report(`@scope (${start})`, atRule.source?.start, context);
    }
    return;
  }
  checkChildren(atRule, parent, context);
}

// Declarations in at-rules nested in a rule, such as `@media`, apply to the rule's selector.
// Custom properties don't restyle anything by themselves, so a package can declare its theme
// variables on :root.
function setsProperties(container: Container): boolean {
  return (container.nodes ?? []).some(
    (node) =>
      (node.type === "decl" && !node.prop.startsWith("--")) ||
      (node.type === "atrule" && !NON_ELEMENT_AT_RULES.test(node.name) && setsProperties(node)),
  );
}

function parseSelectors(selectorList: string): selectorParser.Selector[] | undefined {
  try {
    return selectorParser().astSync(selectorList).nodes;
  } catch {
    return undefined;
  }
}

/**
 * The selector that `selector` matches as written inside a rule whose selector list is `parent`:
 * each `&` becomes `:is(parent)`, and a selector without `&` is a descendant of `parent`. At the
 * top level, `&` is the document root.
 */
function resolveNesting(selector: selectorParser.Selector, parent: string | undefined): string {
  const copy = selector.clone();
  const nestings: selectorParser.Nesting[] = [];
  copy.walkNesting((nesting) => {
    nestings.push(nesting);
  });
  for (const nesting of nestings) {
    nesting.replaceWith(selectorParser.string({ value: `:is(${parent ?? ":root"})` }));
  }
  const text = copy.toString().trim();
  return nestings.length > 0 || parent == undefined ? text : `:is(${parent}) ${text}`;
}

function isGlobalSelector(selectorText: string): boolean {
  const selectors = parseSelectors(selectorText);
  if (selectors == undefined) {
    return true;
  }
  return selectors.some((selector) => {
    unwrapCssModulesPseudos(selector);
    return subjectOf(selector).some(selectsDocument) || !selector.nodes.some(isScoping);
  });
}

function unwrapCssModulesPseudos(selector: selectorParser.Selector): void {
  selector.walkPseudos((pseudo) => {
    if (!CSS_MODULES_PSEUDOS.test(pseudo.value)) {
      return;
    }
    const inner = pseudo.nodes[0];
    if (pseudo.nodes.length === 1 && inner != undefined) {
      pseudo.replaceWith(...inner.nodes);
    } else {
      pseudo.remove();
    }
  });
}

/** The compound selector after the last combinator, which names the elements a rule styles */
function subjectOf(selector: selectorParser.Selector): selectorParser.Node[] {
  const subject: selectorParser.Node[] = [];
  for (const node of selector.nodes) {
    if (node.type === "combinator") {
      subject.length = 0;
    } else {
      subject.push(node);
    }
  }
  return subject;
}

function selectsDocument(node: selectorParser.Node): boolean {
  switch (node.type) {
    case "tag": {
      const tag = node.value.toLowerCase();
      return tag === "html" || tag === "body";
    }
    case "pseudo":
      return (
        node.value.toLowerCase() === ":root" ||
        (MATCHING_PSEUDOS.test(node.value) &&
          node.nodes.some((argument) => subjectOf(argument).some(selectsDocument)))
      );
    case "attribute":
    case "class":
    case "combinator":
    case "comment":
    case "id":
    case "nesting":
    case "root":
    case "selector":
    case "string":
    case "universal":
      return false;
  }
}

// A class, an id, a `data-` attribute or a custom element ties a selector to the extension's own
// markup. Standard attributes such as `[type="button"]` or `[hidden]` appear on app elements too,
// and so do the hooks in APP_IDS, APP_ATTRIBUTES and APP_CLASS_PREFIX.
function isScoping(node: selectorParser.Node): boolean {
  switch (node.type) {
    case "class":
      return !node.value.startsWith(APP_CLASS_PREFIX);
    case "id":
      return !APP_IDS.has(node.value);
    case "tag":
      // Custom element names contain a hyphen. The app defines none.
      return node.value.includes("-");
    case "attribute": {
      const name = node.attribute.toLowerCase();
      // `[class]` and `[id]` with no value match nearly every element.
      if (name === "class") {
        return (
          node.value != undefined && node.value !== "" && !node.value.startsWith(APP_CLASS_PREFIX)
        );
      }
      if (name === "id") {
        return node.value != undefined && node.value !== "" && !APP_IDS.has(node.value);
      }
      return name.startsWith("data-") && !APP_ATTRIBUTES.has(name);
    }
    case "pseudo": {
      const name = node.value.toLowerCase();
      // `:host` only matches a shadow root's host, which the app's document doesn't have.
      if (name === ":host" || name === ":host-context") {
        return true;
      }
      return (
        MATCHING_PSEUDOS.test(name) &&
        node.nodes.length > 0 &&
        node.nodes.every((argument) => argument.nodes.some(isScoping))
      );
    }
    case "combinator":
    case "comment":
    case "nesting":
    case "root":
    case "selector":
    case "string":
    case "universal":
      return false;
  }
}

function containsPseudo(selector: selectorParser.Selector, pattern: RegExp): boolean {
  let contains = false;
  selector.walkPseudos((pseudo) => {
    contains ||= pattern.test(pseudo.value);
  });
  return contains;
}

/** The position of `selector` in the file, from its rule's position and its offset in the rule */
function selectorStart(rule: Rule, selector: selectorParser.Selector): Position | undefined {
  const ruleStart = rule.source?.start;
  const offset = selector.nodes.length > 0 ? selector.first.source?.start : undefined;
  if (ruleStart == undefined || offset == undefined) {
    return ruleStart;
  }
  return offset.line === 1
    ? { line: ruleStart.line, column: ruleStart.column + offset.column - 1 }
    : { line: ruleStart.line + offset.line - 1, column: offset.column };
}

function report(selector: string, position: Position | undefined, context: Context): void {
  const item: GlobalSelector = { selector: selector.replace(/\s+/g, " ").trim() };
  if (position != undefined) {
    const origin = context.hasMap ? context.input.origin(position.line, position.column) : false;
    if (origin !== false) {
      item.file = origin.file;
      item.line = origin.line;
      item.column = origin.column;
    } else {
      item.line = position.line;
      item.column = position.column;
    }
  }
  const key = `${item.file ?? ""}:${item.line ?? ""}:${item.column ?? ""}:${item.selector}`;
  if (!context.reported.has(key)) {
    context.reported.add(key);
    context.found.push(item);
  }
}
