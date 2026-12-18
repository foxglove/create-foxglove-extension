import * as path from "path";
import type { LoaderContext } from "webpack";

import { findGlobalSelectors, formatGlobalCssError, type GlobalSelector } from "./globalCss";

type SourceMap = Parameters<LoaderContext<unknown>["callback"]>[2];

// Runs before css-loader on every CSS file the extension imports, including files from packages and
// files pulled in with `@import`. It passes the CSS through unchanged and reports an error for any
// rule that would restyle the Foxglove app.
export default function globalCssLoader(
  this: LoaderContext<unknown>,
  source: string,
  map?: SourceMap,
): void {
  let found: GlobalSelector[] = [];
  try {
    found = findGlobalSelectors(source, this.resourcePath);
  } catch {
    // css-loader reports CSS syntax errors with better context.
  }
  if (found.length > 0) {
    const file = path.relative(this.rootContext, this.resourcePath).split(path.sep).join("/");
    this.emitError(new Error(formatGlobalCssError(file, found)));
  }
  this.callback(undefined, source, map);
}
