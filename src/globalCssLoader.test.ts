import globalCssLoader from "./globalCssLoader";

type Problems = { errors: string[]; warnings: string[] };

function runLoader(
  resourceQuery: string,
  source: string,
  allowFiles: readonly string[] = [],
): Problems {
  const problems: Problems = { errors: [], warnings: [] };
  const context = {
    resourcePath: "/extension/src/Panel.vue",
    resourceQuery,
    rootContext: "/extension",
    getOptions: () => ({ allowFiles }),
    emitError: (error: Error) => problems.errors.push(error.message),
    emitWarning: (warning: Error) => problems.warnings.push(warning.message),
    callback: () => undefined,
  };
  globalCssLoader.call(context as unknown as ThisParameterType<typeof globalCssLoader>, source);
  return problems;
}

describe("globalCssLoader", () => {
  it("skips Vue <style scoped> blocks, which Vue scopes to the component", () => {
    expect(
      runLoader("?vue&type=style&index=0&scoped=true&lang.css", "button { all: unset; }"),
    ).toEqual({ errors: [], warnings: [] });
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
