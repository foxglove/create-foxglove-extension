import * as path from "path";
import { type Compiler, type javascript, WebpackError } from "webpack";

import { STYLING_DOCS_URL } from "./globalCss";

const PLUGIN_NAME = "GlobalStyleImportsPlugin";

const SCOPED_BASELINE =
  "it resets styles for the whole Foxglove app. Wrap your panel in ScopedCssBaseline instead.";
const CHAKRA_RESET =
  "it resets styles for the whole Foxglove app. Remove it, and pass resetCSS={false} to ChakraProvider.";
const GLOBAL_STYLES =
  "it adds styles to the whole Foxglove app. Style your panel's own elements instead, " +
  "or put every selector under a class on your panel's root element.";

// Exports that add styles to the whole document, by package. "default" is a default import.
const GLOBAL_STYLE_EXPORTS: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map([
  [
    "@mui/material",
    new Map([
      ["CssBaseline", SCOPED_BASELINE],
      ["GlobalStyles", GLOBAL_STYLES],
    ]),
  ],
  ["@mui/material/CssBaseline", new Map([["default", SCOPED_BASELINE]])],
  ["@mui/material/GlobalStyles", new Map([["default", GLOBAL_STYLES]])],
  [
    "@mui/joy",
    new Map([
      ["CssBaseline", SCOPED_BASELINE],
      ["GlobalStyles", GLOBAL_STYLES],
    ]),
  ],
  ["@mui/joy/CssBaseline", new Map([["default", SCOPED_BASELINE]])],
  ["@mui/joy/GlobalStyles", new Map([["default", GLOBAL_STYLES]])],
  ["@mui/system", new Map([["GlobalStyles", GLOBAL_STYLES]])],
  ["@mui/styled-engine", new Map([["GlobalStyles", GLOBAL_STYLES]])],
  ["@emotion/react", new Map([["Global", GLOBAL_STYLES]])],
  ["@emotion/css", new Map([["injectGlobal", GLOBAL_STYLES]])],
  ["styled-components", new Map([["createGlobalStyle", GLOBAL_STYLES]])],
  ["@chakra-ui/react", new Map([["CSSReset", CHAKRA_RESET]])],
]);

/**
 * Fails the build when the extension's own source imports a component or function that adds
 * styles to the whole document, such as MUI's CssBaseline. Foxglove runs extensions in the app's
 * document, so those styles restyle the app. Packages in node_modules are not checked.
 */
export class GlobalStyleImportsPlugin {
  public apply(compiler: Compiler): void {
    compiler.hooks.normalModuleFactory.tap(PLUGIN_NAME, (factory) => {
      const check = (parser: javascript.JavascriptParser) => {
        parser.hooks.importSpecifier.tap(PLUGIN_NAME, (_statement, source, exportName) => {
          const module = parser.state.module;
          if (
            typeof source !== "string" ||
            exportName == undefined ||
            /[\\/]node_modules[\\/]/.test(module.resource)
          ) {
            return;
          }
          const reason = GLOBAL_STYLE_EXPORTS.get(source)?.get(exportName);
          if (reason == undefined) {
            return;
          }
          const file = path.relative(compiler.context, module.resource).split(path.sep).join("/");
          const name = exportName === "default" ? path.posix.basename(source) : exportName;
          module.addError(
            new WebpackError(
              `${file} imports ${name} from "${source}": ${reason}\nSee ${STYLING_DOCS_URL}`,
            ),
          );
        });
      };
      for (const type of ["javascript/auto", "javascript/esm", "javascript/dynamic"]) {
        factory.hooks.parser.for(type).tap(PLUGIN_NAME, (parser) => {
          check(parser as javascript.JavascriptParser);
        });
      }
    });
  }
}
