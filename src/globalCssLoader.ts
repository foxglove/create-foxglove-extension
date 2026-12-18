import { realpathSync } from "fs";
import * as path from "path";
import type { Root } from "postcss";
import type { LoaderContext } from "webpack";

import { findGlobalSelectors, formatGlobalCssError, type GlobalSelector } from "./globalCss";
import { ALLOWED_GLOBAL_STYLE_WARNING } from "./globalStyleAllowlist";

type Options = {
  /** Stylesheets that `allowGlobalStyles.files` in config.ts allows */
  readonly allowFiles?: readonly string[];
};

type Callback = LoaderContext<Options>["callback"];
type SourceMap = Parameters<Callback>[2];
type Meta = Parameters<Callback>[3];

// Vue adds a `[data-v-…]` attribute to every selector in a `<style scoped>` block except those in
// `:global()`.
const VUE_STYLE = /[?&]type=style(?:&|$)/;
const VUE_SCOPED = /[?&]scoped(?:=(?!false)|&|$)/;

/**
 * Runs right before css-loader on every stylesheet, after loaders such as postcss-loader or
 * sass-loader. Passes the CSS through unchanged and reports an error for the rules that would
 * restyle the Foxglove app, or a warning for those in files that `allowGlobalStyles.files` lists.
 */
export default function globalCssLoader(
  this: LoaderContext<Options>,
  source: string,
  map?: SourceMap,
  meta?: Meta,
): void {
  const vueScoped = VUE_STYLE.test(this.resourceQuery) && VUE_SCOPED.test(this.resourceQuery);
  const found = check(this, { source, map, meta, vueScoped });
  if (found.length > 0) {
    report(this, found);
  }
  this.callback(undefined, source, map, meta);
}

type CheckInput = {
  readonly source: string;
  readonly map: SourceMap;
  readonly meta: Meta;
  /** Whether the stylesheet is a Vue `<style scoped>` block */
  readonly vueScoped: boolean;
};

function check(
  loader: LoaderContext<Options>,
  { source, map, meta, vueScoped }: CheckInput,
): GlobalSelector[] {
  // postcss-loader passes its AST along. Its nodes carry their original sources, and it's what
  // css-loader reads when the file has a custom syntax such as postcss-scss.
  const ast = postcssAst(meta);
  if (ast != undefined) {
    return findGlobalSelectors(ast, { vueScoped });
  }
  const hasMap = typeof map === "string" || (typeof map === "object" && map != undefined);
  try {
    return findGlobalSelectors(source, {
      from: loader.resourcePath,
      map: hasMap ? map : undefined,
      vueScoped,
    });
  } catch (error) {
    if (isCssSyntaxError(error)) {
      // css-loader reports CSS syntax errors with better context.
      return [];
    }
    if (hasMap) {
      // A malformed source map from an earlier loader shouldn't stop the check.
      return findGlobalSelectors(source, { from: loader.resourcePath, vueScoped });
    }
    throw error;
  }
}

function report(loader: LoaderContext<Options>, found: readonly GlobalSelector[]): void {
  const rootContext = loader.rootContext;
  const allowed = new Set(
    (loader.getOptions().allowFiles ?? []).flatMap((entry) => resolveEntry(rootContext, entry)),
  );
  const fileOf = (item: GlobalSelector) => item.file ?? loader.resourcePath;
  const isAllowed = (item: GlobalSelector) => allowed.has(realPath(fileOf(item)));
  const display = (file: string) => displayPath(rootContext, file);

  const allowedItems = found.filter(isAllowed);
  if (allowedItems.length > 0) {
    const files = [...new Set(allowedItems.map((item) => display(fileOf(item))))];
    const count =
      allowedItems.length === 1 ? "1 global CSS rule" : `${allowedItems.length} global CSS rules`;
    loader.emitWarning(new Error(`${ALLOWED_GLOBAL_STYLE_WARNING} ${files.join(", ")} (${count})`));
  }
  const blocked = found.filter((item) => !isAllowed(item));
  if (blocked.length > 0) {
    // Suggest a stable entry for each package stylesheet, such as `node_modules/katex/x.css`,
    // even when pnpm or a workspace puts the package somewhere else.
    const allowEntries = new Set<string>();
    for (const item of blocked) {
      const entry = packageEntry(fileOf(item));
      if (entry != undefined) {
        allowEntries.add(entry);
      }
    }
    loader.emitError(
      new Error(
        formatGlobalCssError(
          display(loader.resourcePath),
          blocked.map((item) => ({ ...item, file: display(fileOf(item)) })),
          [...allowEntries],
        ),
      ),
    );
  }
}

/**
 * The real paths an `allowGlobalStyles.files` entry can name: a path relative to the extension
 * directory, or a package path such as `katex/dist/katex.css`.
 */
function resolveEntry(rootContext: string, entry: string): string[] {
  const resolved = [realPath(path.resolve(rootContext, entry))];
  const packagePath = entry.replace(/\\/g, "/").replace(/^(?:\.\/)?node_modules\//, "");
  try {
    resolved.push(realPath(require.resolve(packagePath, { paths: [rootContext] })));
  } catch {
    // Not a package path
  }
  return resolved;
}

function realPath(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

/** `node_modules/<package path>` for a file in a package, from its last `node_modules` folder */
function packageEntry(file: string): string | undefined {
  const normalized = file.split(path.sep).join("/");
  const index = normalized.lastIndexOf("/node_modules/");
  return index === -1 ? undefined : normalized.slice(index + 1);
}

function displayPath(rootContext: string, file: string): string {
  const relative = path.isAbsolute(file) ? path.relative(rootContext, file) : file;
  return relative.split(path.sep).join("/");
}

function postcssAst(meta: Meta): Root | undefined {
  const ast: unknown = (meta as { ast?: unknown } | undefined)?.ast;
  if (
    typeof ast === "object" &&
    ast != undefined &&
    "type" in ast &&
    ast.type === "postcss" &&
    "root" in ast &&
    isPostcssRoot(ast.root)
  ) {
    return ast.root;
  }
  return undefined;
}

function isPostcssRoot(value: unknown): value is Root {
  return (
    typeof value === "object" &&
    value != undefined &&
    "type" in value &&
    value.type === "root" &&
    "nodes" in value
  );
}

function isCssSyntaxError(error: unknown): boolean {
  return error instanceof Error && error.name === "CssSyntaxError";
}
