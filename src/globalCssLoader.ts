import * as path from "path";
import type { LoaderContext } from "webpack";

import { findGlobalSelectors, formatGlobalCssError, type GlobalSelector } from "./globalCss";

type SourceMap = Parameters<LoaderContext<unknown>["callback"]>[2];

// Vue adds a `[data-v-…]` attribute to every selector in a `<style scoped>` block, which scopes
// it to the component.
const VUE_SCOPED_STYLE = /[?&]type=style(?:&|$)/;
const VUE_SCOPED = /[?&]scoped(?:=(?!false)|&|$)/;

/**
 * Runs right before css-loader on every stylesheet, after loaders such as postcss-loader or
 * sass-loader. Passes the CSS through unchanged and reports an error for any rule that would
 * restyle the Foxglove app.
 */
export default function globalCssLoader(
  this: LoaderContext<unknown>,
  source: string,
  map?: SourceMap,
): void {
  if (VUE_SCOPED_STYLE.test(this.resourceQuery) && VUE_SCOPED.test(this.resourceQuery)) {
    this.callback(undefined, source, map);
    return;
  }
  let found: GlobalSelector[] = [];
  try {
    found = findGlobalSelectors(source, {
      from: this.resourcePath,
      map:
        typeof map === "string" || (typeof map === "object" && map != undefined) ? map : undefined,
    });
  } catch {
    // css-loader reports CSS syntax errors with better context.
  }
  if (found.length > 0) {
    const display = (file: string) => displayPath(this.rootContext, file);
    this.emitError(
      new Error(
        formatGlobalCssError(
          display(this.resourcePath),
          found.map((item) =>
            item.file != undefined ? { ...item, file: display(item.file) } : item,
          ),
        ),
      ),
    );
  }
  this.callback(undefined, source, map);
}

function displayPath(rootContext: string, file: string): string {
  const absolute = file.startsWith("file://") ? new URL(file).pathname : file;
  if (!path.isAbsolute(absolute)) {
    return absolute.split(path.sep).join("/");
  }
  return path.relative(rootContext, absolute).split(path.sep).join("/");
}
