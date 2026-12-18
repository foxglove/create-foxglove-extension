import { mkdir, symlink, writeFile } from "fs/promises";
import * as path from "path";
import { dirSync, setGracefulCleanup } from "tmp";

import { buildCommand } from "./build";

jest.setTimeout(120 * 1000);

jest.mock("./log.ts", () => ({
  info: jest.fn(),
  fatal: jest.fn((msg) => {
    throw new Error(`fatal() called: ${String(msg)}`);
  }),
}));

beforeAll(() => {
  setGracefulCleanup();
});

// The build resolves these loaders from the extension's node_modules, as it does for a real
// extension. Extensions that import CSS install style-loader and css-loader themselves.
const LOADERS = ["css-loader", "style-loader", "ts-loader"];

const TSCONFIG = JSON.stringify({
  compilerOptions: { module: "esnext", moduleResolution: "bundler", target: "es2020" },
});

async function buildExtension(files: Record<string, string>): Promise<void> {
  const dir = dirSync({ unsafeCleanup: true }).name;
  await mkdir(path.join(dir, "node_modules"));
  for (const loader of LOADERS) {
    const target = path.dirname(require.resolve(`${loader}/package.json`));
    await symlink(target, path.join(dir, "node_modules", loader), "junction");
  }
  for (const [name, contents] of Object.entries({ "tsconfig.json": TSCONFIG, ...files })) {
    const file = path.join(dir, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, contents);
  }
  await buildCommand({ cwd: dir, mode: "development" });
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
    ).resolves.toBeUndefined();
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
      'src/index.ts imports CssBaseline from "@mui/material/CssBaseline"',
    );
    await expect(build).rejects.toThrow(
      'src/index.ts imports createGlobalStyle from "styled-components"',
    );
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
    ).resolves.toBeUndefined();
  });
});
