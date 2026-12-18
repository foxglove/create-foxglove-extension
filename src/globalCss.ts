import postcss, { type AtRule, type Node as CssNode, type Rule } from "postcss";
import selectorParser from "postcss-selector-parser";

// Foxglove loads extension CSS into the app's own document, so any rule that isn't scoped to the
// extension's elements restyles the app too. These helpers find those rules so the build can fail.

export const STYLING_DOCS_URL =
  "https://github.com/foxglove/create-foxglove-extension#styling-your-extension";

export type GlobalSelector = {
  selector: string;
  line?: number;
  column?: number;
};

// Child rules of these at-rules select keyframes, pages or font features rather than elements,
// or are already scoped by `@scope`.
const NON_ELEMENT_AT_RULES = /^(?:-[a-z]+-)?keyframes$|^scope$|^page$|^font-feature-values$/i;

// Pseudo-classes that match when one of their arguments matches. A class inside them still scopes
// the selector. `:not(.foo)` is left out on purpose: it matches every element without that class.
const MATCHING_PSEUDOS = /^:(?:is|where|has|matches|-webkit-any|-moz-any)$/i;

// CSS Modules wrappers. Their argument is checked as if it were written without them.
const CSS_MODULES_PSEUDOS = /^:(?:global|local)$/i;

/** Returns every selector in `css` that can match elements outside the extension. */
export function findGlobalSelectors(css: string, from?: string): GlobalSelector[] {
  const root = postcss.parse(css, { from });
  const found: GlobalSelector[] = [];
  root.walkRules((rule) => {
    if (!isCheckedRule(rule) || declaresOnlyCustomProperties(rule)) {
      return;
    }
    for (const selector of globalSelectorsIn(rule.selector)) {
      found.push({
        selector,
        line: rule.source?.start?.line,
        column: rule.source?.start?.column,
      });
    }
  });
  return found;
}

export function formatGlobalCssError(file: string, found: readonly GlobalSelector[]): string {
  const lines = found.map(({ selector, line, column }) => {
    const location = line != undefined ? `${file}:${line}:${column ?? 1}` : file;
    return `  ${location}  ${selector}`;
  });
  return [
    `${file} has CSS rules that would restyle the Foxglove app, not just this extension:`,
    ...lines,
    "Scope each rule to your extension: give your panel's root element a class and put every rule " +
      "under it, for example `.my-panel button` instead of `button`. Rules on html, body and :root " +
      "are not allowed. If the rules come from a package, import a stylesheet that doesn't include " +
      "its global reset.",
    `See ${STYLING_DOCS_URL}`,
  ].join("\n");
}

// Custom properties don't restyle anything by themselves, so a package can declare its theme
// variables on :root. A rule with nested rules is still checked.
function declaresOnlyCustomProperties(rule: Rule): boolean {
  return rule.nodes.every(
    (node) => node.type === "comment" || (node.type === "decl" && node.prop.startsWith("--")),
  );
}

// Nested rules are covered by the rule that contains them.
function isCheckedRule(rule: Rule): boolean {
  for (let parent: CssNode["parent"] = rule.parent; parent; parent = parent.parent) {
    if (parent.type === "rule") {
      return false;
    }
    if (parent.type === "atrule" && NON_ELEMENT_AT_RULES.test((parent as AtRule).name)) {
      return false;
    }
  }
  return true;
}

function globalSelectorsIn(selectorList: string): string[] {
  const found: string[] = [];
  let root: selectorParser.Root;
  try {
    root = selectorParser().astSync(selectorList);
  } catch {
    // Leave selectors the parser can't read to css-loader.
    return found;
  }
  for (const selector of root.nodes) {
    const original = selector.toString().trim();
    unwrapCssModulesPseudos(selector);
    if (isGlobal(selector)) {
      found.push(original);
    }
  }
  return found;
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

function isGlobal(selector: selectorParser.Selector): boolean {
  const compounds: selectorParser.Node[][] = [[]];
  for (const node of selector.nodes) {
    if (node.type === "combinator") {
      compounds.push([]);
    } else {
      compounds[compounds.length - 1]!.push(node);
    }
  }
  const subject = compounds[compounds.length - 1]!;
  if (subject.some(selectsDocument)) {
    return true;
  }
  return !selector.nodes.some(isScoping);
}

function selectsDocument(node: selectorParser.Node): boolean {
  if (node.type === "tag") {
    const tag = node.value.toLowerCase();
    return tag === "html" || tag === "body";
  }
  return node.type === "pseudo" && node.value.toLowerCase() === ":root";
}

// A class, an id or a `data-` attribute ties a selector to the extension's own markup. Standard
// attributes such as `[type="button"]` or `[hidden]` appear on the app's elements too.
function isScoping(node: selectorParser.Node): boolean {
  switch (node.type) {
    case "class":
    case "id":
      return true;
    case "attribute": {
      const name = node.attribute.toLowerCase();
      return name.startsWith("data-") || name === "class" || name === "id";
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
    case "tag":
    case "universal":
      return false;
  }
}
