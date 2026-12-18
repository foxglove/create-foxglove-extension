import * as path from "path";
import type * as ts from "typescript";

import { STYLING_DOCS_URL } from "./globalCss";

type TypeScript = typeof ts;

export type GlobalStyleImport = {
  readonly moduleName: string;
  /** The imported export. "default" is a default import. */
  readonly exportName: string;
  readonly line: number;
  readonly column: number;
};

const SCOPED_BASELINE =
  "it resets styles for the whole Foxglove app. Wrap your panel in ScopedCssBaseline instead.";
const GLOBAL_STYLES =
  "its styles apply to the whole Foxglove app, and the build can't check their selectors. Use " +
  "styled or sx on your panel's own elements, or move the rules to a CSS file and put each one " +
  "under a class on your panel's root element.";
const CHAKRA_RESET =
  "it resets styles for the whole Foxglove app. Remove it, and pass resetCSS={false} and " +
  "disableGlobalStyle to ChakraProvider.";
const CHAKRA_GLOBAL_STYLE =
  "it adds the theme's page styles to the whole Foxglove app. Remove it, and pass " +
  "disableGlobalStyle to ChakraProvider.";

// Exports that add styles to the whole document, by module, with the reason the build gives.
const GLOBAL_STYLE_EXPORTS: ReadonlyMap<string, Readonly<Record<string, string>>> = new Map<
  string,
  Readonly<Record<string, string>>
>([
  ["@mui/material", { CssBaseline: SCOPED_BASELINE, GlobalStyles: GLOBAL_STYLES }],
  ["@mui/material/CssBaseline", { default: SCOPED_BASELINE }],
  ["@mui/material/GlobalStyles", { default: GLOBAL_STYLES }],
  ["@mui/joy", { CssBaseline: SCOPED_BASELINE, GlobalStyles: GLOBAL_STYLES }],
  ["@mui/joy/CssBaseline", { default: SCOPED_BASELINE }],
  ["@mui/joy/GlobalStyles", { default: GLOBAL_STYLES }],
  ["@mui/system", { GlobalStyles: GLOBAL_STYLES }],
  ["@mui/system/GlobalStyles", { default: GLOBAL_STYLES }],
  ["@mui/styled-engine", { GlobalStyles: GLOBAL_STYLES }],
  ["@mui/styled-engine/GlobalStyles", { default: GLOBAL_STYLES }],
  ["@mui/styled-engine-sc", { GlobalStyles: GLOBAL_STYLES }],
  ["@mui/styled-engine-sc/GlobalStyles", { default: GLOBAL_STYLES }],
  ["@emotion/react", { Global: GLOBAL_STYLES }],
  ["@emotion/core", { Global: GLOBAL_STYLES }],
  ["@emotion/css", { injectGlobal: GLOBAL_STYLES }],
  ["styled-components", { createGlobalStyle: GLOBAL_STYLES }],
  ["@chakra-ui/react", { CSSReset: CHAKRA_RESET, GlobalStyle: CHAKRA_GLOBAL_STYLE }],
  ["@chakra-ui/css-reset", { CSSReset: CHAKRA_RESET }],
]);

/** The packages {@link findGlobalStyleImports} looks for, for a quick check before parsing */
export const GLOBAL_STYLE_PACKAGES: readonly string[] = [
  ...new Set([...GLOBAL_STYLE_EXPORTS.keys()].map((moduleName) => packageOf(moduleName))),
];

// Build folders in MUI's packages that hold the same entries, such as
// `@mui/material/node/CssBaseline`.
const BUILD_FOLDERS = new Set(["esm", "legacy", "modern", "node"]);

function packageOf(moduleName: string): string {
  const segments = moduleName.split("/");
  return segments.slice(0, moduleName.startsWith("@") ? 2 : 1).join("/");
}

/**
 * The entry that `moduleName` names, without build folders, `index` files or extensions:
 * `@mui/material/node/CssBaseline/CssBaseline.js` becomes `@mui/material/CssBaseline`.
 */
function entryOf(moduleName: string): string {
  const packageName = packageOf(moduleName);
  const rest = moduleName
    .slice(packageName.length)
    .split("/")
    .filter((segment) => segment !== "")
    .map((segment) => segment.replace(/\.[cm]?js$/, ""));
  if (rest[0] != undefined && BUILD_FOLDERS.has(rest[0])) {
    rest.shift();
  }
  if (rest[rest.length - 1] === "index") {
    rest.pop();
  }
  if (rest.length === 2 && rest[0] === rest[1]) {
    rest.pop();
  }
  return [packageName, ...rest].join("/");
}

function reasonFor(moduleName: string, exportName: string): string | undefined {
  const exports = GLOBAL_STYLE_EXPORTS.get(entryOf(moduleName));
  return exports != undefined && Object.prototype.hasOwnProperty.call(exports, exportName)
    ? exports[exportName]
    : undefined;
}

/**
 * Finds the places in `source` that use an export that adds styles to the whole document. Reads
 * the source as written, so it works whatever module format TypeScript emits. Covers named,
 * default and namespace imports, re-exports, `require()` and dynamic `import()`. Type-only imports
 * are skipped.
 */
export function findGlobalStyleImports(
  typescript: TypeScript,
  fileName: string,
  source: string,
): GlobalStyleImport[] {
  const sourceFile = typescript.createSourceFile(
    fileName,
    source,
    typescript.ScriptTarget.Latest,
    true,
    scriptKind(typescript, fileName),
  );
  const found: GlobalStyleImport[] = [];
  const reported = new Set<string>();
  // Local names bound to a whole module, by namespace import or `const x = require("...")`
  const namespaces = new Map<string, string>();

  const add = (node: ts.Node, moduleName: string, exportName: string): void => {
    if (reasonFor(moduleName, exportName) == undefined) {
      return;
    }
    const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    const item = {
      moduleName,
      exportName,
      line: position.line + 1,
      column: position.character + 1,
    };
    const key = `${item.line}:${moduleName}:${exportName}`;
    if (!reported.has(key)) {
      reported.add(key);
      found.push(item);
    }
  };

  const visit = (node: ts.Node): void => {
    if (typescript.isImportDeclaration(node) && typescript.isStringLiteral(node.moduleSpecifier)) {
      const moduleName = node.moduleSpecifier.text;
      const clause = node.importClause;
      if (clause != undefined && !clause.isTypeOnly) {
        if (clause.name != undefined) {
          add(clause.name, moduleName, "default");
        }
        const bindings = clause.namedBindings;
        if (bindings != undefined && typescript.isNamespaceImport(bindings)) {
          namespaces.set(bindings.name.text, moduleName);
        } else if (bindings != undefined) {
          for (const element of bindings.elements) {
            if (!element.isTypeOnly) {
              add(element, moduleName, (element.propertyName ?? element.name).text);
            }
          }
        }
      }
    } else if (
      typescript.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      typescript.isExternalModuleReference(node.moduleReference) &&
      typescript.isStringLiteral(node.moduleReference.expression)
    ) {
      add(node.name, node.moduleReference.expression.text, "default");
      namespaces.set(node.name.text, node.moduleReference.expression.text);
    } else if (
      typescript.isExportDeclaration(node) &&
      !node.isTypeOnly &&
      node.moduleSpecifier != undefined &&
      typescript.isStringLiteral(node.moduleSpecifier) &&
      node.exportClause != undefined &&
      typescript.isNamedExports(node.exportClause)
    ) {
      for (const element of node.exportClause.elements) {
        if (!element.isTypeOnly) {
          const name = element.propertyName ?? element.name;
          if (typescript.isIdentifier(name)) {
            add(element, node.moduleSpecifier.text, name.text);
          }
        }
      }
    } else if (isModuleCall(typescript, node)) {
      const moduleName = node.arguments[0].text;
      add(node, moduleName, "default");
      // `(await import("..."))` binds or reads the module like `require("...")` does.
      let value: ts.Node = node;
      while (
        typescript.isAwaitExpression(value.parent) ||
        typescript.isParenthesizedExpression(value.parent)
      ) {
        value = value.parent;
      }
      const parent = value.parent;
      if (typescript.isVariableDeclaration(parent) && parent.initializer === value) {
        if (typescript.isIdentifier(parent.name)) {
          namespaces.set(parent.name.text, moduleName);
        } else if (typescript.isObjectBindingPattern(parent.name)) {
          for (const element of parent.name.elements) {
            const name = element.propertyName ?? element.name;
            if (typescript.isIdentifier(name)) {
              add(element, moduleName, name.text);
            }
          }
        }
      } else if (typescript.isPropertyAccessExpression(parent) && parent.expression === value) {
        add(parent, moduleName, parent.name.text);
      }
    } else if (
      typescript.isPropertyAccessExpression(node) &&
      typescript.isIdentifier(node.expression)
    ) {
      const moduleName = namespaces.get(node.expression.text);
      if (moduleName != undefined) {
        add(node, moduleName, node.name.text);
      }
    }
    typescript.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

/** The name the build prints for an import, which `allowGlobalStyles.imports` matches */
export function importedName(item: GlobalStyleImport): string {
  return item.exportName === "default"
    ? path.posix.basename(entryOf(item.moduleName))
    : item.exportName;
}

export function formatGlobalStyleImportError(file: string, item: GlobalStyleImport): string {
  const name = importedName(item);
  const reason = reasonFor(item.moduleName, item.exportName) ?? "";
  return (
    `${file}:${item.line}:${item.column} imports ${name} from "${item.moduleName}": ${reason}\n` +
    `See ${STYLING_DOCS_URL}`
  );
}

/** A `require("...")` or `import("...")` call with a string argument */
function isModuleCall(
  typescript: TypeScript,
  node: ts.Node,
): node is ts.CallExpression & { arguments: readonly [ts.StringLiteralLike, ...ts.Expression[]] } {
  if (!typescript.isCallExpression(node)) {
    return false;
  }
  const [argument] = node.arguments;
  if (argument == undefined || !typescript.isStringLiteralLike(argument)) {
    return false;
  }
  return (
    node.expression.kind === typescript.SyntaxKind.ImportKeyword ||
    (typescript.isIdentifier(node.expression) && node.expression.text === "require")
  );
}

function scriptKind(typescript: TypeScript, fileName: string): ts.ScriptKind {
  switch (path.extname(fileName).toLowerCase()) {
    case ".tsx":
      return typescript.ScriptKind.TSX;
    case ".jsx":
      return typescript.ScriptKind.JSX;
    case ".js":
    case ".mjs":
    case ".cjs":
      return typescript.ScriptKind.JS;
    default:
      return typescript.ScriptKind.TS;
  }
}
