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
    ["@chakra-ui/css-reset", "CSSReset"],
    ["@mui/styled-engine-sc", "GlobalStyles"],
    ["@emotion/core", "Global"],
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
    "@mui/material/node/CssBaseline",
    "@mui/material/esm/CssBaseline/index.js",
    "@mui/material/CssBaseline/CssBaseline",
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
      import Reset = require("@mui/material/CssBaseline");
      const { GlobalStyles: Styles } = await import("@mui/system");
      export const parts = [Baseline, <Mui.CssBaseline />, emotion.Global, Lazy, createGlobalStyle];
    `;
    expect(imports(source)).toEqual([
      "@mui/material#CssBaseline",
      "@mui/material#GlobalStyles",
      "styled-components#createGlobalStyle",
      "@emotion/css#injectGlobal",
      "@mui/joy/CssBaseline#default",
      "@mui/material/CssBaseline#default",
      "@mui/system#GlobalStyles",
      "@mui/material#CssBaseline",
      "@emotion/react#Global",
    ]);
  });

  it("ignores type-only imports, other exports and whole-module re-exports", () => {
    const source = `
      import type { CssBaseline } from "@mui/material";
      import { type GlobalStyles, Button, ScopedCssBaseline } from "@mui/material";
      export type { Global } from "@emotion/react";
      import * as Mui from "@mui/material";
      export * from "@mui/material";
      export const parts = [Button, ScopedCssBaseline, Mui.Button];
    `;
    expect(imports(source)).toEqual([]);
  });

  it("reports a default import read through require once", () => {
    expect(imports('const { default: Reset } = require("@mui/material/CssBaseline");')).toEqual([
      "@mui/material/CssBaseline#default",
    ]);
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
