import type { LoaderContext } from "webpack";

import globalCssLoader from "./globalCssLoader";

function runLoader(resourceQuery: string, source: string): Error[] {
  const errors: Error[] = [];
  const context = {
    resourcePath: "/extension/src/Panel.vue",
    resourceQuery,
    rootContext: "/extension",
    emitError: (error: Error) => errors.push(error),
    callback: () => undefined,
  };
  globalCssLoader.call(context as unknown as LoaderContext<unknown>, source);
  return errors;
}

describe("globalCssLoader", () => {
  it("skips Vue <style scoped> blocks, which Vue scopes to the component", () => {
    expect(
      runLoader("?vue&type=style&index=0&scoped=true&lang.css", "button { all: unset; }"),
    ).toEqual([]);
  });

  it("checks Vue <style> blocks that aren't scoped", () => {
    const errors = runLoader("?vue&type=style&index=0&lang.css", "body { margin: 0; }");
    expect(errors.map((error) => error.message)).toEqual([
      expect.stringContaining("src/Panel.vue:1:1  body"),
    ]);
  });
});
