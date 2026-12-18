import * as path from "path";
import type * as ts from "typescript";
import type { LoaderContext } from "webpack";

import { ALLOWED_GLOBAL_STYLE_WARNING, type AllowedImport } from "./globalStyleAllowlist";
import {
  findGlobalStyleImports,
  formatGlobalStyleImportError,
  GLOBAL_STYLE_MODULES,
  importedName,
} from "./globalStyleImports";

type Options = {
  /** Imports that `allowGlobalStyles.imports` in config.ts allows */
  readonly allowImports?: readonly AllowedImport[];
};

type SourceMap = Parameters<LoaderContext<Options>["callback"]>[2];

let typescript: typeof ts | undefined;

/**
 * Runs first on each of the extension's own source files, before ts-loader, and reports an error
 * for each use of an export that adds styles to the whole document, such as MUI's CssBaseline.
 * Passes the source through unchanged.
 */
export default function globalStyleImportsLoader(
  this: LoaderContext<Options>,
  source: string,
  map?: SourceMap,
): void {
  // Most files import none of these modules, so skip parsing them.
  if (GLOBAL_STYLE_MODULES.some((moduleName) => source.includes(moduleName))) {
    typescript ??= loadTypeScript(this.rootContext);
    if (typescript != undefined) {
      const file = path.relative(this.rootContext, this.resourcePath).split(path.sep).join("/");
      const allowImports = this.getOptions().allowImports ?? [];
      for (const item of findGlobalStyleImports(typescript, this.resourcePath, source)) {
        const name = importedName(item);
        if (
          allowImports.some((allowed) => allowed.name === name && allowed.from === item.moduleName)
        ) {
          this.emitWarning(
            new Error(
              `${ALLOWED_GLOBAL_STYLE_WARNING} ${file}:${item.line}:${item.column} imports ${name} ` +
                `from "${item.moduleName}"`,
            ),
          );
        } else {
          this.emitError(new Error(formatGlobalStyleImportError(file, item)));
        }
      }
    }
  }
  this.callback(undefined, source, map);
}

// The extension's own TypeScript, which ts-loader also uses.
function loadTypeScript(rootContext: string): typeof ts | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require(require.resolve("typescript", { paths: [rootContext] })) as typeof ts;
  } catch {
    return undefined;
  }
}
