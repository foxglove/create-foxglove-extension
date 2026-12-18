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
    options: { allowFiles: allow.files },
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
  if (!Array.isArray(rule.use)) {
    return;
  }
  const use: UseEntry[] = [...rule.use];
  if (use.some((item) => loaderOf(item) === GLOBAL_CSS_LOADER)) {
    return;
  }
  const cssIndex = use.findIndex((item) => CSS_LOADER.test(loaderOf(item) ?? ""));
  const cssLoader = use[cssIndex];
  if (cssLoader == undefined) {
    return;
  }
  const withImportLoaders = addImportLoader(cssLoader);
  if (withImportLoaders == undefined) {
    return;
  }
  use.splice(cssIndex, 1, withImportLoaders, cssCheck);
  rule.use = use;
}

/** css-loader's entry with one more `importLoaders`, or undefined when its options are a string */
function addImportLoader(item: UseEntry): RuleSetUseItem | undefined {
  if (typeof item === "string") {
    return { loader: item, options: { importLoaders: 1 } };
  }
  if (typeof item !== "object" || item == undefined) {
    return undefined;
  }
  const options: unknown = item.options;
  if (options == undefined) {
    return { ...item, options: { importLoaders: 1 } };
  }
  if (typeof options !== "object") {
    return undefined;
  }
  const importLoaders = Number((options as { importLoaders?: unknown }).importLoaders);
  return {
    ...item,
    options: {
      ...(options as Record<string, unknown>),
      importLoaders: (Number.isFinite(importLoaders) ? importLoaders : 0) + 1,
    },
  };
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
