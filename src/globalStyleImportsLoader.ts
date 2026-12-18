import * as path from "path";
import type * as ts from "typescript";
import type { LoaderContext } from "webpack";

import {
  ALLOWED_GLOBAL_STYLE_WARNING,
  type AllowedImport,
  IMPORT_CHECK_SKIPPED_WARNING,
} from "./globalStyleAllowlist";
import {
  findGlobalStyleImports,
  formatGlobalStyleImportError,
  GLOBAL_STYLE_PACKAGES,
  importedName,
} from "./globalStyleImports";

type Options = {
  /** Imports that `allowGlobalStyles.imports` in config.ts allows */
  readonly allowImports?: readonly AllowedImport[];
};

type SourceMap = Parameters<LoaderContext<Options>["callback"]>[2];

// The extension's TypeScript by extension directory, or false when it has no compiler API.
const typescriptByRoot = new Map<string, typeof ts | false>();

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
  // Most files import none of these packages, so skip parsing them.
  if (GLOBAL_STYLE_PACKAGES.some((packageName) => source.includes(packageName))) {
    const typescript = loadTypeScript(this.rootContext);
    if (typescript == undefined) {
      this.emitWarning(new Error(IMPORT_CHECK_SKIPPED_WARNING));
    } else {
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

/**
 * The extension's own TypeScript, which ts-loader also uses, if it has the compiler API that the
 * check parses with. TypeScript 7 and later don't.
 */
function loadTypeScript(rootContext: string): typeof ts | undefined {
  if (!typescriptByRoot.has(rootContext)) {
    typescriptByRoot.set(rootContext, requireCompilerApi(rootContext) ?? false);
  }
  const typescript = typescriptByRoot.get(rootContext);
  return typescript === false ? undefined : typescript;
}

function requireCompilerApi(rootContext: string): typeof ts | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const loaded: unknown = require(require.resolve("typescript", { paths: [rootContext] }));
    return typeof loaded === "object" &&
      loaded != undefined &&
      "createSourceFile" in loaded &&
      typeof loaded.createSourceFile === "function"
      ? (loaded as typeof ts)
      : undefined;
  } catch {
    return undefined;
  }
}
