import postcss, { type AtRule, type Container, type Root, type Rule } from "postcss";
import selectorParser from "postcss-selector-parser";

// Foxglove loads extension CSS into the app's own document, so any rule that isn't scoped to the
// extension's elements restyles the app too. These helpers find those rules so the build can fail.

export const STYLING_DOCS_URL =
  "https://github.com/foxglove/create-foxglove-extension#styling-your-extension";

export type GlobalSelector = {
  selector: string;
  /** Absolute path of the file the rule comes from, when it isn't the checked stylesheet itself */
  file?: string;
  line?: number;
  column?: number;
};

export type FindGlobalSelectorsOptions = {
  /** Path of the CSS file */
  from?: string;
  /** Source map from an earlier loader, such as sass-loader, to report original locations */
  map?: string | object;
  /**
   * Report only selectors that escape Vue's `<style scoped>`, which adds a `[data-v-…]` attribute
   * to every other selector.
   */
  vueScoped?: boolean;
};

// Child rules of these at-rules select keyframes, pages or font features rather than elements.
const NON_ELEMENT_AT_RULES = /^(?:-[a-z]+-)?keyframes$|^page$|^font-feature-values$/i;

// Pseudo-classes that match when one of their arguments matches. A class inside them still scopes
// the selector. `:not(.foo)` is left out because it matches every element without that class, and
// `:has(.foo)` because it matches the ancestors and siblings of `.foo`, which are app elements.
const MATCHING_PSEUDOS = /^:(?:is|where|matches|-webkit-any|-moz-any)$/i;

// CSS Modules and Vue wrappers. Their argument is checked as if it were written without them.
const GLOBAL_WRAPPERS = /^::?(?:global|local|v-global)$/i;

// Selectors that escape Vue's `<style scoped>`
const VUE_GLOBAL = /^::?(?:global|v-global)$/i;

// CSS Modules `:export` and `:import(...)` blocks pass values between modules. css-loader removes
// them, so they never reach the page.
const ICSS_BLOCK = /^:(?:export|import\()/i;

// Internet Explorer's pseudo-classes and pseudo-elements. Browsers that run Foxglove drop any rule
// whose selector list contains one outside `:is()` or `:where()`, so the rule restyles nothing.
const DROPPED_PSEUDOS = /^::?-ms-/i;

// Hooks on the Foxglove app's own elements. A selector that relies on one of them matches app
// elements, so it isn't scoped.
const APP_IDS = new Set(["root", "splash-screen"]);
const APP_ATTRIBUTES = new Set(["data-color-mode", "data-testid"]);
// MUI's global class names, such as `MuiButton-root` and `Mui-disabled`, and the app's panel
// layout, such as `mosaic-window`.
const APP_CLASS = /^(?:Mui|mosaic(?:-|$))/;

// Attribute operators that compare against the whole value or a whole word of it. A substring
// match such as `[class*=Button]` can match app class names too, unless its value is a library's
// namespace prefix such as `language-` or `ag-theme-`.
const EXACT_ATTRIBUTE_OPERATORS = new Set(["=", "~=", "|="]);
const NAMESPACE_PREFIX = /^[a-z][a-z0-9]*-/i;

const MAX_REPORTED_SELECTORS = 20;

// Stand-ins for a parent rule's selectors when resolving the rules nested in it. Only whether a
// parent selector is scoped, and whether it selects the document, decide whether a nested selector
// is global, so this keeps resolved selectors short however deep the nesting goes.
const DOCUMENT_PARENT = ":root";
const GLOBAL_PARENT = "*";
const SCOPED_PARENT = ".scoped-parent";

type Position = { line: number; column: number };

type Context = {
  readonly found: GlobalSelector[];
  readonly reported: Set<string>;
  readonly useMap: boolean;
  readonly vueScoped: boolean;
};

/**
 * Returns every selector in `css` that can match elements outside the extension. `css` can be a
 * stylesheet's text or a PostCSS AST from an earlier loader, whose nodes carry their own sources.
 */
export function findGlobalSelectors(
  css: string | Root,
  options: FindGlobalSelectorsOptions = {},
): GlobalSelector[] {
  const root =
    typeof css === "string"
      ? postcss.parse(css, {
          from: options.from,
          // Without a map from a loader, ignore any `sourceMappingURL` comment in the file.
          map: options.map != undefined ? { prev: options.map } : false,
        })
      : css;
  const context: Context = {
    found: [],
    reported: new Set(),
    useMap: typeof css === "string" && options.map != undefined,
    vueScoped: options.vueScoped === true,
  };
  checkChildren(root, undefined, context);
  return context.found;
}

export function formatGlobalCssError(
  file: string,
  found: readonly GlobalSelector[],
  allowEntries: readonly string[] = [],
): string {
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
    ...(allowEntries.length > 0
      ? [
          "If you can't change or replace a package's stylesheet, allow it by adding " +
            allowEntries.map((entry) => `"${entry}"`).join(", ") +
            " to allowGlobalStyles.files in config.ts.",
        ]
      : []),
    `See ${STYLING_DOCS_URL}`,
  ].join("\n");
}

/**
 * Checks the rules in `container`. `parent` stands in for the selector list of the rule that
 * `container` is nested in, if any, which nested selectors are resolved against.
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
  // The raw selector keeps comments, so positions within it match the file.
  const rawSelector = rule.raws.selector?.raw ?? rule.selector;
  const selectors = parseSelectors(rawSelector);
  if (selectors == undefined) {
    // Browsers skip only the parts of a forgiving selector list that they can't parse, so the
    // rest of the rule can still apply.
    report(rule.selector, rule, undefined, context);
    return;
  }
  if (
    ICSS_BLOCK.test(rule.selector.trim()) ||
    selectors.some((selector) => containsDroppedPseudo(selector))
  ) {
    return;
  }
  const restyles = setsProperties(rule);
  const classes: SelectorClass[] = [];
  const reportedInRule = new Set<string>();
  for (const selector of selectors) {
    const effective = resolveNesting(selector, parent);
    const selectorClass = classify(effective);
    classes.push(selectorClass);
    const text = withoutComments(selector);
    if (
      restyles &&
      selectorClass !== "scoped" &&
      (!context.vueScoped || containsPseudo(selector, VUE_GLOBAL)) &&
      !reportedInRule.has(text)
    ) {
      reportedInRule.add(text);
      const first = selector.nodes.find((node) => node.type !== "comment");
      report(text, rule, first?.source?.start, context);
    }
  }
  checkChildren(rule, parentStandIn(classes), context);
}

function checkAtRule(atRule: AtRule, parent: string | undefined, context: Context): void {
  if (NON_ELEMENT_AT_RULES.test(atRule.name)) {
    return;
  }
  if (atRule.name.toLowerCase() === "scope") {
    // `@scope (root)` styles only inside `root`. Without a prelude it styles only inside the
    // element that holds the stylesheet, which is the document's `<head>`.
    const start = scopeStart(atRule.params);
    if (start == undefined) {
      return;
    }
    const startSelectors = parseSelectors(start);
    if (
      startSelectors == undefined ||
      startSelectors.some((selector) => classify(resolveNesting(selector, parent)) !== "scoped")
    ) {
      report(`@scope (${start})`, atRule, undefined, context);
    }
    return;
  }
  checkChildren(atRule, parent, context);
}

/** The selector list in `@scope (…)`, matching nested parentheses and skipping strings */
function scopeStart(params: string): string | undefined {
  const open = params.indexOf("(");
  if (open === -1 || params.slice(0, open).trim() !== "") {
    return undefined;
  }
  let depth = 0;
  let quote: string | undefined;
  for (let index = open; index < params.length; index++) {
    const char = params[index]!;
    if (quote != undefined) {
      if (char === "\\") {
        index++;
      } else if (char === quote) {
        quote = undefined;
      }
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "(") {
      depth++;
    } else if (char === ")" && --depth === 0) {
      return params.slice(open + 1, index);
    }
  }
  return undefined;
}

// Declarations in at-rules nested in a rule, such as `@media`, apply to the rule's selector.
// Custom properties don't restyle anything by themselves, so a package can declare its theme
// variables on :root. Declarations in a nested `@scope` apply to its root instead.
function setsProperties(container: Container): boolean {
  return (container.nodes ?? []).some(
    (node) =>
      (node.type === "decl" && !node.prop.startsWith("--")) ||
      (node.type === "atrule" &&
        !NON_ELEMENT_AT_RULES.test(node.name) &&
        node.name.toLowerCase() !== "scope" &&
        setsProperties(node)),
  );
}

function parseSelectors(selectorList: string): selectorParser.Selector[] | undefined {
  try {
    return selectorParser().astSync(selectorList).nodes;
  } catch {
    return undefined;
  }
}

function withoutComments(selector: selectorParser.Selector): string {
  const copy = selector.clone();
  copy.walkComments((comment) => {
    comment.remove();
  });
  return copy.toString().replace(/\s+/g, " ").trim();
}

/**
 * The selector that `selector` matches as written inside a rule whose selector list `parent`
 * stands in for: each `&` becomes `:is(parent)`, and a selector without `&` is a descendant of
 * `parent`. At the top level, `&` is the document root.
 */
function resolveNesting(selector: selectorParser.Selector, parent: string | undefined): string {
  const copy = selector.clone();
  const nestings: selectorParser.Nesting[] = [];
  copy.walkNesting((nesting) => {
    nestings.push(nesting);
  });
  for (const nesting of nestings) {
    nesting.replaceWith(selectorParser.string({ value: `:is(${parent ?? DOCUMENT_PARENT})` }));
  }
  const text = withoutComments(copy);
  return nestings.length > 0 || parent == undefined ? text : `:is(${parent}) ${text}`;
}

type SelectorClass = "document" | "global" | "scoped";

/** Whether a selector selects the document root, can match other app elements, or is scoped */
function classify(selectorText: string): SelectorClass {
  const selectors = parseSelectors(selectorText);
  if (selectors == undefined) {
    return "global";
  }
  let result: SelectorClass = "scoped";
  for (const selector of selectors) {
    unwrapGlobalWrappers(selector);
    if (subjectOf(selector).some(selectsDocument)) {
      return "document";
    }
    if (!selector.nodes.some(isScoping)) {
      result = "global";
    }
  }
  return result;
}

function parentStandIn(classes: readonly SelectorClass[]): string {
  const standIns = new Set(
    classes.map((selectorClass) => {
      switch (selectorClass) {
        case "document":
          return DOCUMENT_PARENT;
        case "global":
          return GLOBAL_PARENT;
        case "scoped":
          return SCOPED_PARENT;
      }
    }),
  );
  return [...standIns].join(", ");
}

function unwrapGlobalWrappers(selector: selectorParser.Selector): void {
  selector.walkPseudos((pseudo) => {
    if (!GLOBAL_WRAPPERS.test(pseudo.value)) {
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
    case "pseudo": {
      // Outside `@scope`, which this check doesn't look inside, `:scope` is the document root.
      const name = node.value.toLowerCase();
      return (
        name === ":root" ||
        name === ":scope" ||
        (MATCHING_PSEUDOS.test(name) &&
          node.nodes.some((argument) => subjectOf(argument).some(selectsDocument)))
      );
    }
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
// and so do the hooks in APP_IDS, APP_ATTRIBUTES and APP_CLASS.
function isScoping(node: selectorParser.Node): boolean {
  switch (node.type) {
    case "class":
      return !APP_CLASS.test(node.value);
    case "id":
      return !APP_IDS.has(node.value);
    case "tag":
      // Custom element names contain a hyphen. The app defines none.
      return node.value.includes("-");
    case "attribute": {
      const name = node.attribute.toLowerCase();
      if (name === "class" || name === "id") {
        // `[class]` and `[id]` with no value match nearly every element.
        const value = node.value?.trim();
        if (
          value == undefined ||
          value === "" ||
          node.insensitive === true ||
          node.operator == undefined ||
          (name === "class" ? APP_CLASS.test(value) : APP_IDS.has(value))
        ) {
          return false;
        }
        return EXACT_ATTRIBUTE_OPERATORS.has(node.operator) || NAMESPACE_PREFIX.test(value);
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

/** Whether `selector` has an Internet Explorer pseudo outside a forgiving `:is()` or `:where()` */
function containsDroppedPseudo(selector: selectorParser.Selector): boolean {
  let contains = false;
  selector.walkPseudos((pseudo) => {
    if (DROPPED_PSEUDOS.test(pseudo.value) && !insideMatchingPseudo(pseudo)) {
      contains = true;
    }
  });
  return contains;
}

function insideMatchingPseudo(node: selectorParser.Node): boolean {
  for (let parent = node.parent; parent != undefined; parent = parent.parent) {
    if (parent.type === "pseudo" && MATCHING_PSEUDOS.test(parent.value)) {
      return true;
    }
  }
  return false;
}

/**
 * Records `selector` at its position in the file the rule comes from. `offset` is the selector's
 * position within the rule's selector, if it's known.
 */
function report(
  selector: string,
  node: Rule | AtRule,
  offset: Position | undefined,
  context: Context,
): void {
  const item: GlobalSelector = { selector: selector.replace(/\s+/g, " ").trim() };
  const start = node.source?.start;
  const input = node.source?.input;
  if (start != undefined && input != undefined) {
    const position =
      offset == undefined
        ? start
        : offset.line === 1
          ? { line: start.line, column: start.column + offset.column - 1 }
          : { line: start.line + offset.line - 1, column: offset.column };
    if (context.useMap) {
      // A source map may only map the start of each rule, so fall back to the rule's start and
      // add the selector's offset in the rule. Leave the position out if neither maps.
      const origin = input.origin(position.line, position.column);
      const ruleOrigin = origin === false ? input.origin(start.line, start.column) : false;
      if (origin !== false && isSourceFile(origin.file)) {
        Object.assign(item, { file: origin.file, line: origin.line, column: origin.column });
      } else if (ruleOrigin !== false && isSourceFile(ruleOrigin.file)) {
        Object.assign(item, {
          file: ruleOrigin.file,
          line: ruleOrigin.line + position.line - start.line,
          column:
            position.line === start.line
              ? ruleOrigin.column + position.column - start.column
              : position.column,
        });
      }
    } else {
      Object.assign(item, { line: position.line, column: position.column });
      if (isSourceFile(input.file)) {
        item.file = input.file;
      }
    }
  }
  const key = `${item.file ?? ""}:${item.line ?? ""}:${item.column ?? ""}:${item.selector}`;
  if (!context.reported.has(key)) {
    context.reported.add(key);
    context.found.push(item);
  }
}

// Plugins that create nodes without a source give them names such as `<no source>`.
function isSourceFile(file: string | undefined): file is string {
  return file != undefined && !/^<.*>$/.test(file);
}
