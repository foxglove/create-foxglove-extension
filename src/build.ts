import { existsSync, realpathSync } from "fs";
import * as path from "path";
import webpack from "webpack";

import {
  NO_ALLOWED_GLOBAL_STYLES,
  parseAllowGlobalStyles,
  PRINTED_WARNINGS,
} from "./globalStyleAllowlist";
import { addGlobalStyleChecks } from "./globalStyleChecks";
import { info } from "./log";
import buildWebpackConfig from "./webpackConfigExtension";

export interface BuildOptions {
  readonly entryPoint?: string;
  readonly mode?: "development" | "production";
  readonly cwd?: string;
}

function objectIsWebpackConfig(
  obj: unknown,
): obj is { webpack: (config: webpack.Configuration) => webpack.Configuration } {
  return typeof obj === "object" && obj != undefined && "webpack" in obj;
}

export async function buildCommand(options: BuildOptions = {}): Promise<void> {
  const env =
    options.mode ?? (process.env.NODE_ENV === "production" ? "production" : "development");
  // The real path keeps file names in error messages short when the path goes through a symlink.
  const extensionPath = realpathSync(
    path.resolve((options.cwd ?? process.cwd()).replace(/"$/, "")),
  );
  const entryPoint = options.entryPoint ?? "./src/index.ts";
  const configPath = path.join(extensionPath, "config.ts");

  let webpackConfig: unknown = buildWebpackConfig(extensionPath, entryPoint, env);
  let allowGlobalStyles = NO_ALLOWED_GLOBAL_STYLES;
  if (existsSync(configPath)) {
    info(`Using config file at ${configPath}`);
    const config: unknown = await import(configPath);
    if (objectIsWebpackConfig(config)) {
      webpackConfig = config.webpack(webpackConfig as webpack.Configuration);
    }
    if (typeof config === "object" && config != undefined && "allowGlobalStyles" in config) {
      allowGlobalStyles = parseAllowGlobalStyles(config.allowGlobalStyles);
    }
  }
  if (typeof webpackConfig !== "object" || webpackConfig == undefined) {
    throw new Error("The webpack function in config.ts must return the webpack configuration");
  }
  // Extensions run in the Foxglove app's document. Fail the build on styles that would restyle the
  // app, including in rules that config.ts adds or changes.
  const configs = (
    Array.isArray(webpackConfig) ? webpackConfig : [webpackConfig]
  ) as webpack.Configuration[];
  const checkedConfigs = configs.map((config) => addGlobalStyleChecks(config, allowGlobalStyles));

  info("Building...");
  const stats = await runWebpack(checkedConfigs);
  // Child compilations, such as worker-loader's, report their problems on their own compilation.
  const compilations = stats.flatMap((result) => withChildren(result.compilation));
  if (stats.some((result) => result.hasErrors())) {
    throw new Error(`build failed: ${getErrorOutput(compilations)}`);
  }
  const printed = new Set<string>();
  for (const warning of compilations.flatMap((compilation) => compilation.getWarnings())) {
    for (const marker of PRINTED_WARNINGS) {
      const start = warning.message.indexOf(marker);
      const message = start === -1 ? undefined : warning.message.slice(start);
      if (message != undefined && !printed.has(message)) {
        printed.add(message);
        info(message);
      }
    }
  }
  info("Build complete");
}

async function runWebpack(configs: webpack.Configuration[]): Promise<webpack.Stats[]> {
  return await new Promise<webpack.Stats[]>((resolve, reject) => {
    const done = (
      err: Error | null | undefined,
      result: webpack.Stats | webpack.MultiStats | undefined,
      close: (callback: () => void) => void,
    ) => {
      close(() => {
        if (err) {
          reject(err);
        } else if (result == undefined) {
          reject(new Error(`build did not produce any output`));
        } else {
          resolve("stats" in result ? result.stats : [result]);
        }
      });
    };
    if (configs.length === 1) {
      const compiler = webpack(configs[0]!);
      compiler.run((err, result) => {
        done(err, result, (callback) => {
          compiler.close(callback);
        });
      });
    } else {
      const compiler = webpack(configs);
      compiler.run((err, result) => {
        done(err, result, (callback) => {
          compiler.close(callback);
        });
      });
    }
  });
}

function withChildren(compilation: webpack.Compilation): webpack.Compilation[] {
  return [compilation, ...compilation.children.flatMap(withChildren)];
}

function getErrorOutput(compilations: readonly webpack.Compilation[]): string {
  const warnings = compilations
    .flatMap((compilation) => compilation.getWarnings())
    .map((warning) => warning.message)
    .join("\n");
  const errors = compilations
    .flatMap((compilation) => compilation.getErrors())
    .map((error) => error.message)
    .join("\n");
  let output = "";
  if (warnings.length > 0) {
    output += `Warnings:\n${warnings}`;
  }
  if (errors.length > 0) {
    output += `${output.length > 0 ? "\n\n" : ""}Errors:\n${errors}`;
  }
  return output;
}
