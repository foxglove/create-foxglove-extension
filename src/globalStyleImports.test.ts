import * as ts from "typescript";

import { findGlobalStyleImports, formatGlobalStyleImportError } from "./globalStyleImports";

function imports(source: string, fileName = "src/index.tsx"): string[] {
  return findGlobalStyleImports(ts, fileName, source).map(
    ({ moduleName, exportName }) => `${moduleName}#${exportName}`,
  );
}

describe("findGlobalStyleImports", () => {
  it.each([
    ["@mui/material", "CssBaseline"],
    ["@mui/material", "GlobalStyles"],
    ["@mui/joy", "CssBaseline"],
    ["@mui/joy", "GlobalStyles"],
    ["@mui/system", "GlobalStyles"],
    ["@mui/styled-engine", "GlobalStyles"],
    ["@emotion/react", "Global"],
    ["@emotion/css", "injectGlobal"],
    ["styled-components", "createGlobalStyle"],
    ["@chakra-ui/react", "CSSReset"],
    ["@chakra-ui/react", "GlobalStyle"],
  ])("reports %s %s", (moduleName, exportName) => {
    expect(imports(`import { ${exportName} } from "${moduleName}";`)).toEqual([
      `${moduleName}#${exportName}`,
    ]);
  });

  it.each([
    "@mui/material/CssBaseline",
    "@mui/material/GlobalStyles",
    "@mui/joy/CssBaseline",
    "@mui/joy/GlobalStyles",
    "@mui/system/GlobalStyles",
    "@mui/styled-engine/GlobalStyles",
  ])("reports the default import of %s", (moduleName) => {
    expect(imports(`import Component from "${moduleName}";`)).toEqual([`${moduleName}#default`]);
  });

  it("reports every way of reaching an export", () => {
    const source = `
      import { CssBaseline as Baseline } from "@mui/material";
      import * as Mui from "@mui/material";
      export { GlobalStyles } from "@mui/material";
      const { createGlobalStyle } = require("styled-components");
      const injectGlobal = require("@emotion/css").injectGlobal;
      const emotion = require("@emotion/react");
      const Lazy = import("@mui/joy/CssBaseline");
      export const parts = [Baseline, <Mui.CssBaseline />, emotion.Global, Lazy, createGlobalStyle];
    `;
    expect(imports(source)).toEqual([
      "@mui/material#CssBaseline",
      "@mui/material#GlobalStyles",
      "styled-components#createGlobalStyle",
      "@emotion/css#injectGlobal",
      "@mui/joy/CssBaseline#default",
      "@mui/material#CssBaseline",
      "@emotion/react#Global",
    ]);
  });

  it("ignores type-only imports, other exports and whole-module re-exports", () => {
    const source = `
      import type { CssBaselineProps } from "@mui/material";
      import { type GlobalStylesProps, Button, ScopedCssBaseline } from "@mui/material";
      import * as Mui from "@mui/material";
      export * from "@mui/material";
      export type { GlobalProps } from "@emotion/react";
      export const parts = [Button, ScopedCssBaseline, Mui.Button];
    `;
    expect(imports(source)).toEqual([]);
  });

  it("reads JavaScript files", () => {
    expect(imports('import { Global } from "@emotion/react";', "src/index.js")).toEqual([
      "@emotion/react#Global",
    ]);
  });

  it("formats an error with the location and a fix", () => {
    const [item] = findGlobalStyleImports(
      ts,
      "src/Panel.tsx",
      '// panel\nimport CssBaseline from "@mui/material/CssBaseline";',
    );
    expect(formatGlobalStyleImportError("src/Panel.tsx", item!)).toContain(
      'src/Panel.tsx:2:8 imports CssBaseline from "@mui/material/CssBaseline": it resets styles ' +
        "for the whole Foxglove app. Wrap your panel in ScopedCssBaseline instead.",
    );
  });
});
