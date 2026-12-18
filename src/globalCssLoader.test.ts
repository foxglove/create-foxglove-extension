import { mkdirSync, writeFileSync } from "fs";
import * as path from "path";
import postcss from "postcss";
import { dirSync, type DirResult } from "tmp";

import globalCssLoader from "./globalCssLoader";

type Problems = { errors: string[]; warnings: string[]; meta?: unknown };

type RunOptions = {
  readonly resourcePath?: string;
  readonly resourceQuery?: string;
  readonly allowPackages?: readonly string[];
  readonly meta?: unknown;
};

let extension: DirResult;
let root: string;

beforeAll(() => {
  extension = dirSync({ unsafeCleanup: true });
  root = extension.name;
  const write = (file: string, contents: unknown) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), JSON.stringify(contents));
  };
  write("package.json", { name: "my-extension" });
  write("node_modules/fakepkg/package.json", { name: "fakepkg" });
  // Some packages nest a package.json without a name in a build folder.
  write("node_modules/fakepkg/dist/package.json", { type: "module" });
});

afterAll(() => {
  extension.removeCallback();
});

function runLoader(source: string, options: RunOptions = {}): Problems {
  const problems: Problems = { errors: [], warnings: [] };
  const context = {
    resourcePath: options.resourcePath ?? path.join(root, "src/Panel.vue"),
    resourceQuery: options.resourceQuery ?? "",
    rootContext: root,
    getOptions: () => ({ allowPackages: options.allowPackages ?? [] }),
    emitError: (error: Error) => problems.errors.push(error.message),
    emitWarning: (warning: Error) => problems.warnings.push(warning.message),
    callback: (_error: unknown, _source: unknown, _map: unknown, forwardedMeta: unknown) => {
      problems.meta = forwardedMeta;
    },
  };
  globalCssLoader.call(
    context as unknown as ThisParameterType<typeof globalCssLoader>,
    source,
    undefined,
    options.meta as never,
  );
  return problems;
}

describe("globalCssLoader", () => {
  it("checks only :global() in Vue <style scoped> blocks, which Vue scopes otherwise", () => {
    const { errors } = runLoader("button { all: unset; }\n:global(body) { margin: 0; }", {
      resourceQuery: "?vue&type=style&index=0&scoped=true&lang.css",
    });
    expect(errors).toEqual([expect.stringContaining("src/Panel.vue:2:1  :global(body)")]);
    expect(errors[0]).not.toContain("Panel.vue:1:1");
  });

  it("checks Vue <style> blocks that aren't scoped", () => {
    const { errors } = runLoader("body { margin: 0; }", {
      resourceQuery: "?vue&type=style&index=0&lang.css",
    });
    expect(errors).toEqual([expect.stringContaining("src/Panel.vue:1:1  body")]);
  });

  it("checks postcss-loader's AST and passes it on to css-loader", () => {
    // A custom syntax such as postcss-scss allows `//` comments, which plain CSS doesn't.
    const ast = postcss.parse("body { margin: 0; }", { from: path.join(root, "src/Panel.vue") });
    const meta = { ast: { type: "postcss", version: "8.5.0", root: ast } };
    const problems = runLoader("// not plain CSS\nbody { margin: 0; }", { meta });
    expect(problems.errors).toEqual([expect.stringContaining("src/Panel.vue:1:1  body")]);
    expect(problems.meta).toBe(meta);
  });

  it("suggests allowing the package that a failing stylesheet belongs to", () => {
    const { errors } = runLoader("body { margin: 0; }", {
      resourcePath: path.join(root, "node_modules/fakepkg/dist/reset.css"),
    });
    expect(errors).toEqual([
      expect.stringContaining('adding "fakepkg" to allowGlobalStyles.packages in config.ts'),
    ]);
  });

  it("allows the rules from an allowed package's stylesheet that another stylesheet pulls in", () => {
    // Like a Sass partial or postcss-import, the package's rules arrive inside the extension's file.
    const ast = postcss.parse("body { margin: 0; }", {
      from: path.join(root, "node_modules/fakepkg/dist/_reset.scss"),
    });
    ast.append(postcss.parse("html { margin: 0; }", { from: path.join(root, "src/Panel.vue") }));
    const problems = runLoader("", {
      allowPackages: ["fakepkg"],
      meta: { ast: { type: "postcss", version: "8.5.0", root: ast } },
    });
    expect(problems.warnings).toEqual([
      "Allowed by allowGlobalStyles in config.ts: node_modules/fakepkg/dist/_reset.scss (1 global CSS rule)",
    ]);
    expect(problems.errors).toEqual([expect.stringContaining("src/Panel.vue:1:1  html")]);
    expect(problems.errors[0]).not.toContain("_reset.scss");
  });

  it("doesn't let the extension allow its own stylesheets", () => {
    const { errors, warnings } = runLoader("body { margin: 0; }", {
      allowPackages: ["my-extension"],
    });
    expect(warnings).toEqual([]);
    expect(errors).toEqual([expect.stringContaining("src/Panel.vue:1:1  body")]);
    expect(errors[0]).not.toContain("allowGlobalStyles.packages");
  });
});
