import * as querystring from "querystring";
import type { Configuration, RuleSetRule, RuleSetUseItem } from "webpack";

import { type AllowGlobalStyles, NO_ALLOWED_GLOBAL_STYLES } from "./globalStyleAllowlist";

const GLOBAL_CSS_LOADER = require.resolve("./globalCssLoader");
const GLOBAL_STYLE_IMPORTS_LOADER = require.resolve("./globalStyleImportsLoader");

const CSS_LOADER = /(?:^|[\\/])css-loader(?:[\\/?]|$)/;

/** An entry of a rule's `use` array, which can be falsy to leave a loader out */
type UseEntry = Extract<RuleSetRule["use"], unknown[]>[number];

/**
 * Adds the checks that fail the build on styles that would restyle the Foxglove app. Runs after an
 * extension's `config.ts`, so its changes to the CSS rule are checked too:
 *
 * - Every rule that uses css-loader gets the global CSS check right before css-loader runs, after
 *   loaders such as postcss-loader or sass-loader. css-loader's `importLoaders` goes up by one, so
 *   files pulled in with `@import` still run through the same loaders, the check included.
 * - The extension's own source files get the global style import check before ts-loader.
 */
export function addGlobalStyleChecks(
  config: Configuration,
  allow: AllowGlobalStyles = NO_ALLOWED_GLOBAL_STYLES,
): Configuration {
  const cssCheck: RuleSetUseItem = {
    loader: GLOBAL_CSS_LOADER,
    options: { allowPackages: allow.packages },
  };
  const rules = config.module?.rules;
  if (rules != undefined) {
    for (const rule of rules) {
      if (isRule(rule)) {
        addCssCheck(rule, cssCheck);
      }
    }
  }
  config.module = {
    ...config.module,
    rules: [
      ...(rules ?? []),
      {
        test: /\.[cm]?[jt]sx?$/i,
        exclude: /[\\/]node_modules[\\/]/,
        // Files imported as raw strings aren't run.
        resourceQuery: { not: [/\?raw$/] },
        enforce: "pre",
        use: [{ loader: GLOBAL_STYLE_IMPORTS_LOADER, options: { allowImports: allow.imports } }],
      },
    ],
  };
  return config;
}

function addCssCheck(rule: RuleSetRule, cssCheck: RuleSetUseItem): void {
  for (const nested of [...(rule.rules ?? []), ...(rule.oneOf ?? [])]) {
    if (isRule(nested)) {
      addCssCheck(nested, cssCheck);
    }
  }
  // `loader` and `options` on the rule are shorthand for a one-entry `use` array.
  if (rule.loader != undefined && rule.use == undefined) {
    rule.use = [{ loader: rule.loader, options: rule.options }];
    delete rule.loader;
    delete rule.options;
  }
  // A `use` function picks loaders per file, after this runs, so it can't get the check.
  if (rule.use == undefined || typeof rule.use === "function") {
    return;
  }
  const use: UseEntry[] = Array.isArray(rule.use) ? [...rule.use] : [rule.use];
  if (use.some((item) => loaderOf(item)?.startsWith(GLOBAL_CSS_LOADER) === true)) {
    return;
  }
  const cssIndex = use.findIndex((item) => CSS_LOADER.test(loaderOf(item) ?? ""));
  const cssLoader = cssIndex === -1 ? undefined : parseLoader(use[cssIndex]);
  if (cssLoader == undefined) {
    return;
  }
  // These export the CSS to the extension's code instead of adding it to the page, for example to
  // put it in a shadow root.
  if (
    cssLoader.options.exportType === "string" ||
    cssLoader.options.exportType === "css-style-sheet"
  ) {
    return;
  }
  const importLoaders = Number(cssLoader.options.importLoaders);
  use.splice(
    cssIndex,
    1,
    {
      loader: cssLoader.loader,
      options: {
        ...cssLoader.options,
        importLoaders: (Number.isFinite(importLoaders) ? importLoaders : 0) + 1,
      },
    },
    cssCheck,
  );
  rule.use = use;
}

/**
 * A loader entry's path and options. Options given as a string, or as a query on the loader's
 * path, are parsed as webpack parses them: JSON when they look like an object, otherwise a query
 * string.
 */
function parseLoader(
  item: UseEntry,
): { loader: string; options: Record<string, unknown> } | undefined {
  const raw = loaderOf(item);
  if (raw == undefined) {
    return undefined;
  }
  const queryStart = raw.indexOf("?");
  const loader = queryStart === -1 ? raw : raw.slice(0, queryStart);
  const entryOptions = typeof item === "object" ? item?.options : undefined;
  const options: unknown =
    entryOptions ?? (queryStart === -1 ? undefined : raw.slice(queryStart + 1));
  if (options == undefined) {
    return { loader, options: {} };
  }
  if (typeof options === "string") {
    try {
      const parsed: unknown =
        options.startsWith("{") && options.endsWith("}")
          ? JSON.parse(options)
          : querystring.parse(options, "&", "=", { maxKeys: 0 });
      return isRecord(parsed) ? { loader, options: parsed } : undefined;
    } catch {
      return undefined;
    }
  }
  return isRecord(options) ? { loader, options } : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value != undefined && !Array.isArray(value);
}

function loaderOf(item: UseEntry): string | undefined {
  if (typeof item === "string") {
    return item;
  }
  return typeof item === "object" && item != undefined ? item.loader : undefined;
}

function isRule(rule: unknown): rule is RuleSetRule {
  return typeof rule === "object" && rule != undefined;
}
