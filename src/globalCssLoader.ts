import { readFileSync, realpathSync } from "fs";
import * as path from "path";
import type { Root } from "postcss";
import type { LoaderContext } from "webpack";

import { findGlobalSelectors, formatGlobalCssError, type GlobalSelector } from "./globalCss";
import { ALLOWED_GLOBAL_STYLE_WARNING } from "./globalStyleAllowlist";

type Options = {
  /** Packages whose stylesheets `allowGlobalStyles.packages` in config.ts allows */
  readonly allowPackages?: readonly string[];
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
  const allowPackages = new Set(loader.getOptions().allowPackages ?? []);
  const fileOf = (item: GlobalSelector) => item.file ?? loader.resourcePath;
  const packageOf = (item: GlobalSelector) => owningPackage(fileOf(item), rootContext);
  const isAllowed = (item: GlobalSelector) => {
    const owner = packageOf(item);
    return owner != undefined && allowPackages.has(owner);
  };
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
    const packages = new Set<string>();
    for (const item of blocked) {
      const owner = packageOf(item);
      if (owner != undefined) {
        packages.add(owner);
      }
    }
    loader.emitError(
      new Error(
        formatGlobalCssError(
          display(loader.resourcePath),
          blocked.map((item) => ({ ...item, file: display(fileOf(item)) })),
          [...packages],
        ),
      ),
    );
  }
}

// The package name in the nearest named package.json above each directory, by directory
const packageNameByDirectory = new Map<string, string | undefined>();

/**
 * The name of the package a stylesheet belongs to, from the nearest package.json with a name
 * above it. Wherever the package manager puts the package, this is the name the extension
 * imports it by. The extension's own stylesheets, outside its node_modules, belong to no package,
 * so they can't be allowed.
 */
function owningPackage(file: string, rootContext: string): string | undefined {
  const realFile = realPath(file);
  const relative = path.relative(realPath(rootContext), realFile);
  const insideExtension = !relative.startsWith("..") && !path.isAbsolute(relative);
  if (insideExtension && !relative.split(path.sep).includes("node_modules")) {
    return undefined;
  }
  return packageNameAbove(path.dirname(realFile));
}

function packageNameAbove(directory: string): string | undefined {
  if (packageNameByDirectory.has(directory)) {
    return packageNameByDirectory.get(directory);
  }
  const parent = path.dirname(directory);
  const name =
    packageNameIn(directory) ?? (parent === directory ? undefined : packageNameAbove(parent));
  packageNameByDirectory.set(directory, name);
  return name;
}

/** The `name` in the directory's package.json. Some packages nest unnamed ones in subfolders. */
function packageNameIn(directory: string): string | undefined {
  try {
    const manifest: unknown = JSON.parse(
      readFileSync(path.join(directory, "package.json"), "utf8"),
    );
    return typeof manifest === "object" &&
      manifest != undefined &&
      "name" in manifest &&
      typeof manifest.name === "string" &&
      manifest.name !== ""
      ? manifest.name
      : undefined;
  } catch {
    return undefined;
  }
}

function realPath(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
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
