import postcss from "postcss";

import globalCssLoader from "./globalCssLoader";

type Problems = { errors: string[]; warnings: string[]; meta?: unknown };

function runLoader(
  resourceQuery: string,
  source: string,
  allowFiles: readonly string[] = [],
  meta?: unknown,
): Problems {
  const problems: Problems = { errors: [], warnings: [] };
  const context = {
    resourcePath: "/extension/src/Panel.vue",
    resourceQuery,
    rootContext: "/extension",
    getOptions: () => ({ allowFiles }),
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
    meta as never,
  );
  return problems;
}

describe("globalCssLoader", () => {
  it("checks only :global() in Vue <style scoped> blocks, which Vue scopes otherwise", () => {
    const { errors } = runLoader(
      "?vue&type=style&index=0&scoped=true&lang.css",
      "button { all: unset; }\n:global(body) { margin: 0; }",
    );
    expect(errors).toEqual([expect.stringContaining("src/Panel.vue:2:1  :global(body)")]);
    expect(errors[0]).not.toContain("Panel.vue:1:1");
  });

  it("checks postcss-loader's AST and passes it on to css-loader", () => {
    // A custom syntax such as postcss-scss allows `//` comments, which plain CSS doesn't.
    const root = postcss.parse("body { margin: 0; }", { from: "/extension/src/Panel.vue" });
    const meta = { ast: { type: "postcss", version: "8.5.0", root } };
    const problems = runLoader("", "// not plain CSS\nbody { margin: 0; }", [], meta);
    expect(problems.errors).toEqual([expect.stringContaining("src/Panel.vue:1:1  body")]);
    expect(problems.meta).toBe(meta);
  });

  it("allows the rules from a listed file that another stylesheet pulls in", () => {
    // Like a Sass partial or postcss-import, the package's rules arrive inside the extension's file.
    const root = postcss.parse("body { margin: 0; }", {
      from: "/extension/node_modules/fakepkg/_reset.scss",
    });
    root.append(postcss.parse("html { margin: 0; }", { from: "/extension/src/Panel.vue" }));
    const meta = { ast: { type: "postcss", version: "8.5.0", root } };
    const problems = runLoader("", "", ["node_modules/fakepkg/_reset.scss"], meta);
    expect(problems.warnings).toEqual([
      "Allowed by allowGlobalStyles in config.ts: node_modules/fakepkg/_reset.scss (1 global CSS rule)",
    ]);
    expect(problems.errors).toEqual([expect.stringContaining("src/Panel.vue:1:1  html")]);
    expect(problems.errors[0]).not.toContain("_reset.scss");
  });

  it("checks Vue <style> blocks that aren't scoped", () => {
    const { errors } = runLoader("?vue&type=style&index=0&lang.css", "body { margin: 0; }");
    expect(errors).toEqual([expect.stringContaining("src/Panel.vue:1:1  body")]);
  });

  it("warns instead of failing for a stylesheet that allowGlobalStyles.files lists", () => {
    expect(runLoader("", "body { margin: 0; }", ["./src/Panel.vue"])).toEqual({
      errors: [],
      warnings: ["Allowed by allowGlobalStyles in config.ts: src/Panel.vue (1 global CSS rule)"],
    });
  });
});
