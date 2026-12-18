import { existsSync, realpathSync } from "fs";
import * as path from "path";
import webpack from "webpack";

import {
  ALLOWED_GLOBAL_STYLE_WARNING,
  NO_ALLOWED_GLOBAL_STYLES,
  parseAllowGlobalStyles,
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

  let webpackConfig = buildWebpackConfig(extensionPath, entryPoint, env);
  let allowGlobalStyles = NO_ALLOWED_GLOBAL_STYLES;
  if (existsSync(configPath)) {
    info(`Using config file at ${configPath}`);
    const config: unknown = await import(configPath);
    if (objectIsWebpackConfig(config)) {
      webpackConfig = config.webpack(webpackConfig);
    }
    if (typeof config === "object" && config != undefined && "allowGlobalStyles" in config) {
      allowGlobalStyles = parseAllowGlobalStyles(config.allowGlobalStyles);
    }
  }
  // Extensions run in the Foxglove app's document. Fail the build on styles that would restyle the
  // app, including in rules that config.ts adds or changes.
  webpackConfig = addGlobalStyleChecks(webpackConfig, allowGlobalStyles);
  const compiler = webpack(webpackConfig);

  await new Promise<void>((resolve, reject) => {
    info("Building...");
    compiler.run((err, result) => {
      compiler.close(() => {
        if (err) {
          reject(err);
          return;
        }
        if (result == undefined) {
          reject(new Error(`build did not produce any output`));
          return;
        }
        if (result.hasErrors()) {
          reject(new Error(`build failed: ${getErrorOutput(result.compilation)}`));
          return;
        }
        for (const warning of result.compilation.getWarnings()) {
          const start = warning.message.indexOf(ALLOWED_GLOBAL_STYLE_WARNING);
          if (start !== -1) {
            info(warning.message.slice(start));
          }
        }
        info("Build complete");
        resolve();
      });
    });
  });
}

function getErrorOutput(compilation: webpack.Compilation): string {
  const warnings = compilation
    .getWarnings()
    .map((warning) => warning.message)
    .join("\n");
  const errors = compilation
    .getErrors()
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
