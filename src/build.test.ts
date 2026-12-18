import { mkdir, readFile, symlink, writeFile } from "fs/promises";
import * as path from "path";
import { dirSync, type DirResult } from "tmp";

import { buildCommand } from "./build";
import { info } from "./log";

jest.setTimeout(120 * 1000);

jest.mock("./log.ts", () => ({
  info: jest.fn(),
  fatal: jest.fn((msg) => {
    throw new Error(`fatal() called: ${String(msg)}`);
  }),
}));

const tempDirs: DirResult[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    dir.removeCallback();
  }
});

// The build resolves these from the extension's node_modules, as it does for a real extension.
// Extensions that import CSS install style-loader and css-loader themselves.
const LINKED_PACKAGES = ["css-loader", "style-loader", "ts-loader", "typescript"];

// Like the template's, it includes only src, so config.ts isn't type-checked.
const TSCONFIG = JSON.stringify({
  include: ["src"],
  compilerOptions: { module: "esnext", moduleResolution: "bundler", target: "es2020" },
});

type BuildExtensionOptions = {
  readonly entryPoint?: string;
  /** Runs after the files are written, before the build */
  readonly beforeBuild?: (dir: string) => Promise<void>;
  /** Whether the extension has TypeScript installed */
  readonly linkTypeScript?: boolean;
};

// Lets TypeScript import a stylesheet's exports, as an extension that uses them declares.
const CSS_MODULE_TYPES =
  'declare module "*.css" {\n  const value: unknown;\n  export default value;\n}\n';

/** Builds an extension made of `files` and returns its directory */
async function buildExtension(
  files: Record<string, string>,
  { entryPoint, linkTypeScript = true, beforeBuild }: BuildExtensionOptions = {},
): Promise<string> {
  const tempDir = dirSync({ unsafeCleanup: true });
  tempDirs.push(tempDir);
  const dir = tempDir.name;
  await mkdir(path.join(dir, "node_modules"));
  for (const name of LINKED_PACKAGES.filter((pkg) => linkTypeScript || pkg !== "typescript")) {
    const target = path.dirname(require.resolve(`${name}/package.json`));
    await symlink(target, path.join(dir, "node_modules", name), "junction");
  }
  for (const [name, contents] of Object.entries({ "tsconfig.json": TSCONFIG, ...files })) {
    const file = path.join(dir, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, contents);
  }
  await beforeBuild?.(dir);
  await buildCommand({ cwd: dir, mode: "development", entryPoint });
  return dir;
}

function fakePackage(name: string, index: string): Record<string, string> {
  return {
    [`node_modules/${name}/package.json`]: JSON.stringify({ name, main: "index.js" }),
    [`node_modules/${name}/index.js`]: index,
  };
}

describe("buildCommand global style checks", () => {
  it("builds CSS that is scoped to the extension", async () => {
    await expect(
      buildExtension({
        "src/index.ts": 'import "./styles.css";\nexport function activate(): void {}\n',
        "src/styles.css":
          ".my-panel button { color: red; }\nhtml.dark .my-panel { color: white; }\n",
      }),
    ).resolves.toBeDefined();
  });

  it("fails on global CSS in the extension's own files", async () => {
    await expect(
      buildExtension({
        "src/index.ts": 'import "./styles.css";\nexport function activate(): void {}\n',
        "src/styles.css": ".my-panel { color: red; }\n\nbody { margin: 0; }\n",
      }),
    ).rejects.toThrow(/src\/styles\.css:3:1 {2}body/);
  });

  it("fails on global CSS pulled in with @import", async () => {
    await expect(
      buildExtension({
        "src/index.ts": 'import "./styles.css";\nexport function activate(): void {}\n',
        "src/styles.css": '@import "./reset.css";\n.my-panel { color: red; }\n',
        "src/reset.css": "*, ::before { box-sizing: border-box; }\n",
      }),
    ).rejects.toThrow(/src\/reset\.css:1:1 {2}\*/);
  });

  it("fails on global CSS from a package", async () => {
    await expect(
      buildExtension({
        "src/index.ts": 'import "fake-reset/reset.css";\nexport function activate(): void {}\n',
        "node_modules/fake-reset/package.json": JSON.stringify({ name: "fake-reset" }),
        "node_modules/fake-reset/reset.css": "button { all: unset; }\n",
      }),
    ).rejects.toThrow(/node_modules\/fake-reset\/reset\.css:1:1 {2}button/);
  });

  it("allows the stylesheets and imports that config.ts lists in allowGlobalStyles", async () => {
    const files = {
      "src/index.ts": [
        'import "fake-reset/reset.css";',
        'import { createGlobalStyle } from "styled-components";',
        "export const style = createGlobalStyle;",
        "",
      ].join("\n"),
      "node_modules/fake-reset/package.json": JSON.stringify({ name: "fake-reset" }),
      "node_modules/fake-reset/reset.css": "button { all: unset; }\n",
      ...fakePackage("styled-components", "export function createGlobalStyle() {}"),
    };
    await expect(buildExtension(files)).rejects.toThrow(
      'allow it by adding "node_modules/fake-reset/reset.css" to allowGlobalStyles.files',
    );

    const configTs = `
      module.exports = {
        allowGlobalStyles: {
          files: ["node_modules/fake-reset/reset.css"],
          imports: [{ name: "createGlobalStyle", from: "styled-components" }],
        },
      };
    `;
    jest.mocked(info).mockClear();
    await expect(buildExtension({ ...files, "config.ts": configTs })).resolves.toBeDefined();
    expect(jest.mocked(info).mock.calls.map(([message]) => message)).toEqual(
      expect.arrayContaining([
        "Allowed by allowGlobalStyles in config.ts: node_modules/fake-reset/reset.css (1 global CSS rule)",
        'Allowed by allowGlobalStyles in config.ts: src/index.ts:2:10 imports createGlobalStyle from "styled-components"',
      ]),
    );
  });

  it("suggests and accepts a stable allow entry for a package that pnpm links", async () => {
    const files = {
      "src/index.ts": 'import "fake-reset/reset.css";\n',
      "node_modules/.pnpm/fake-reset@1.0.0/node_modules/fake-reset/package.json": JSON.stringify({
        name: "fake-reset",
      }),
      "node_modules/.pnpm/fake-reset@1.0.0/node_modules/fake-reset/reset.css":
        "button { all: unset; }\n",
    };
    const link = async (dir: string) => {
      await symlink(
        path.join(dir, "node_modules/.pnpm/fake-reset@1.0.0/node_modules/fake-reset"),
        path.join(dir, "node_modules/fake-reset"),
        "junction",
      );
    };
    await expect(buildExtension(files, { beforeBuild: link })).rejects.toThrow(
      'allow it by adding "node_modules/fake-reset/reset.css" to allowGlobalStyles.files',
    );
    for (const entry of ["node_modules/fake-reset/reset.css", "fake-reset/reset.css"]) {
      const configTs = `module.exports = { allowGlobalStyles: { files: ["${entry}"] } };`;
      await expect(
        buildExtension({ ...files, "config.ts": configTs }, { beforeBuild: link }),
      ).resolves.toBeDefined();
    }
  });

  it("doesn't check CSS that css-loader exports as a string, such as for a shadow root", async () => {
    const configTs = `
      module.exports = {
        webpack: (config: any) => {
          config.module.rules[2].exclude = /\\.shadow\\.css$/;
          config.module.rules.push({
            test: /\\.shadow\\.css$/,
            use: [{ loader: "css-loader", options: { exportType: "string" } }],
          });
          return config;
        },
      };
    `;
    await expect(
      buildExtension({
        "config.ts": configTs,
        "src/index.ts": 'import css from "./panel.shadow.css";\nexport const styles = css;\n',
        "src/css.d.ts": CSS_MODULE_TYPES,
        "src/panel.shadow.css": "button { color: red; }\n",
      }),
    ).resolves.toBeDefined();
  });

  it("keeps css-loader options given as a query on the loader", async () => {
    const configTs = `
      module.exports = {
        webpack: (config: any) => {
          config.module.rules[2].use = [
            "style-loader",
            'css-loader?{"modules":{"localIdentName":"QQ_[local]"}}',
          ];
          return config;
        },
      };
    `;
    const dir = await buildExtension({
      "config.ts": configTs,
      "src/index.ts": 'import styles from "./panel.css";\nexport const s = styles;\n',
      "src/css.d.ts": CSS_MODULE_TYPES,
      "src/panel.css": ".panel { color: red; }\n",
    });
    const bundle = await readFile(path.join(dir, "dist", "extension.js"), "utf8");
    expect(bundle).toContain("QQ_panel");
  });

  it("checks every configuration when config.ts returns several", async () => {
    const configTs = `
      module.exports = {
        webpack: (config: any) => [
          config,
          { ...config, output: { ...config.output, filename: "second.js", clean: false } },
        ],
      };
    `;
    await expect(
      buildExtension({
        "config.ts": configTs,
        "src/index.ts": 'import "./styles.css";\n',
        "src/styles.css": "body { margin: 0; }\n",
      }),
    ).rejects.toThrow(/src\/styles\.css:1:1 {2}body/);
  });

  it("allows an import only when both its name and module match", async () => {
    const configTs = `
      module.exports = {
        allowGlobalStyles: { imports: [{ name: "createGlobalStyle", from: "@emotion/css" }] },
      };
    `;
    await expect(
      buildExtension({
        "config.ts": configTs,
        "src/index.ts":
          'import { createGlobalStyle } from "styled-components";\nexport const s = createGlobalStyle;\n',
        ...fakePackage("styled-components", "export function createGlobalStyle() {}"),
      }),
    ).rejects.toThrow('imports createGlobalStyle from "styled-components"');
  });

  it.each([
    '{ files: "src/styles.css" }',
    '{ file: ["src/styles.css"] }',
    '[{ files: ["src/styles.css"] }]',
    '{ imports: [{ name: "Global" }] }',
  ])("rejects a malformed allowGlobalStyles: %s", async (allowGlobalStyles) => {
    await expect(
      buildExtension({
        "config.ts": `module.exports = { allowGlobalStyles: ${allowGlobalStyles} };`,
        "src/index.ts": "export {};\n",
      }),
    ).rejects.toThrow("allowGlobalStyles in config.ts must look like");
  });

  it("checks JavaScript sources and warns when it can't load TypeScript", async () => {
    // A JavaScript entry builds without TypeScript, so the import check can't run.
    jest.mocked(info).mockClear();
    await expect(
      buildExtension(
        {
          "src/index.js": 'import { Global } from "@emotion/react";\nexport const g = Global;\n',
          ...fakePackage("@emotion/react", "export function Global() {}"),
        },
        { entryPoint: "./src/index.js", linkTypeScript: false },
      ),
    ).resolves.toBeDefined();
    expect(jest.mocked(info).mock.calls.map(([message]) => message)).toContainEqual(
      expect.stringContaining("Skipped the check for global style imports"),
    );
    await expect(
      buildExtension(
        {
          "src/index.js": 'import { Global } from "@emotion/react";\nexport const g = Global;\n',
          ...fakePackage("@emotion/react", "export function Global() {}"),
        },
        { entryPoint: "./src/index.js" },
      ),
    ).rejects.toThrow('src/index.js:1:10 imports Global from "@emotion/react"');
  });

  it("fails when the extension imports a global style API", async () => {
    const build = buildExtension({
      "src/index.ts": [
        'import CssBaseline from "@mui/material/CssBaseline";',
        'import { createGlobalStyle } from "styled-components";',
        "export function activate(): unknown[] {",
        "  return [CssBaseline, createGlobalStyle];",
        "}",
        "",
      ].join("\n"),
      "node_modules/@mui/material/package.json": JSON.stringify({ name: "@mui/material" }),
      "node_modules/@mui/material/CssBaseline/index.js": "export default function CssBaseline() {}",
      ...fakePackage("styled-components", "export function createGlobalStyle() {}"),
    });
    await expect(build).rejects.toThrow(
      'src/index.ts:1:8 imports CssBaseline from "@mui/material/CssBaseline"',
    );
    await expect(build).rejects.toThrow(
      'src/index.ts:2:10 imports createGlobalStyle from "styled-components"',
    );
  });

  it("fails on global style imports when TypeScript emits CommonJS", async () => {
    await expect(
      buildExtension({
        "tsconfig.json": JSON.stringify({
          include: ["src"],
          compilerOptions: { module: "commonjs", target: "es2020" },
        }),
        "src/index.ts":
          'import { CssBaseline } from "@mui/material";\nexport const b = CssBaseline;\n',
        ...fakePackage("@mui/material", "exports.CssBaseline = function CssBaseline() {};"),
      }),
    ).rejects.toThrow('src/index.ts:1:10 imports CssBaseline from "@mui/material"');
  });

  it("checks a CSS rule that config.ts replaces, and keeps its string loader names", async () => {
    // config.ts finds the default rule by its "css-loader" entry, as published extensions do.
    const configTs = `
      module.exports = {
        webpack: (config: any) => {
          config.module.rules = config.module.rules.filter(
            (rule: any) => !rule?.use?.includes?.("css-loader"),
          );
          config.module.rules.push({ test: /\\.css$/i, use: ["style-loader", "css-loader"] });
          return config;
        },
      };
    `;
    const files = { "config.ts": configTs, "src/index.ts": 'import "./styles.css";\n' };
    await expect(
      buildExtension({ ...files, "src/styles.css": ".my-panel { color: red; }\n" }),
    ).resolves.toBeDefined();
    await expect(
      buildExtension({ ...files, "src/styles.css": "body { margin: 0; }\n" }),
    ).rejects.toThrow(/src\/styles\.css:1:1 {2}body/);
  });

  it("keeps running a config's loaders on @imported files", async () => {
    // mark-loader appends a custom property named after each file it processes.
    const configTs = `
      const path = require("path");
      module.exports = {
        webpack: (config: any) => {
          const rule = config.module.rules.find((r: any) => String(r.test) === String(/\\.css$/i));
          rule.use[1] = { loader: "css-loader", options: { importLoaders: 1 } };
          rule.use.push(path.join(__dirname, "mark-loader.js"));
          return config;
        },
      };
    `;
    const markLoader = `
      module.exports = function (source) {
        const name = require("path").basename(this.resourcePath).replace(/\\W/g, "-");
        return source + "\\n.my-panel { --from-" + name + ": 1; }\\n";
      };
    `;
    const dir = await buildExtension({
      "config.ts": configTs,
      "mark-loader.js": markLoader,
      "src/index.ts": 'import "./styles.css";\n',
      "src/styles.css": '@import "./theme.css";\n.my-panel { color: red; }\n',
      "src/theme.css": ".my-panel { color: blue; }\n",
    });
    const bundle = await readFile(path.join(dir, "dist", "extension.js"), "utf8");
    expect(bundle).toContain("--from-styles-css");
    expect(bundle).toContain("--from-theme-css");
  });

  it("doesn't check global style imports inside packages", async () => {
    await expect(
      buildExtension({
        "src/index.ts": 'import { Panel } from "ui-kit";\nexport const panel = Panel;\n',
        ...fakePackage(
          "ui-kit",
          'import { Global } from "@emotion/react";\nexport const Panel = Global;',
        ),
        ...fakePackage("@emotion/react", "export function Global() {}"),
      }),
    ).resolves.toBeDefined();
  });
});
