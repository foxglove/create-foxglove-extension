import * as path from "path";
import type { Configuration } from "webpack";

import { GlobalStyleImportsPlugin } from "./GlobalStyleImportsPlugin";

export default (
  extensionPath: string,
  entryPoint: string,
  env: string | undefined,
): Configuration => {
  const resolvedExtensionPath = path.resolve(extensionPath);
  const isDev = env == undefined || env === "development";
  const configFile = path.join(resolvedExtensionPath, "tsconfig.json");

  const config: Configuration = {
    target: "web",
    mode: isDev ? "development" : "production",
    context: resolvedExtensionPath,
    entry: entryPoint,
    output: {
      path: path.join(resolvedExtensionPath, "dist"),
      filename: "extension.js",
      libraryTarget: "commonjs2",
      clean: true,
    },
    // In development, use eval-source-map so each module is wrapped in its own eval() with a
    // per-module //# sourceURL marker. DevTools uses those markers as discrete script identities,
    // which is what allows breakpoints to bind when Foxglove evals the bundle at runtime. With a
    // single inline-source-map at the bottom of the bundle, every module collapses to one
    // anonymous eval script and per-file breakpoints do not bind.
    //
    // In production, keep inline-source-map: terser strips per-module eval markers regardless,
    // and a single inline map yields cleaner stack traces in error reports.
    devtool: isDev ? "eval-source-map" : "inline-source-map",
    externals: {
      "@foxglove/extension": "@foxglove/extension",
    },
    // Extensions run in the Foxglove app's document. Fail the build on styles that would restyle
    // the app. globalCssLoader below checks CSS files.
    plugins: [new GlobalStyleImportsPlugin()],
    resolve: {
      extensions: [".js", ".ts", ".jsx", ".tsx"],
      // The spirit of our fallback configuration is to do the expected thing when encountering a
      // native nodejs require.
      //
      // i.e. It wouldn't be surprising the `fs` module doesn't work since there's no file system in
      // extensions but it would be surprising the `path` doesn't work since thats just string
      // manipulation.
      fallback: {
        path: require.resolve("path-browserify"),

        // Since extensions don't have file-system access we disable any fallback for importing `fs`
        // This improves the out-of-the-box experience when importing files that require('fs') (i.e.
        // generated emscripten js loaders) without having to make a custom configuration to disable
        // fs fallback.
        fs: false,
      },
    },
    module: {
      rules: [
        // Allow importing files as a raw string
        // import foo from 'foo.ts?raw';
        {
          resourceQuery: /\?raw$/,
          type: "asset/source",
        },
        {
          test: /\.tsx?$/,
          exclude: /node_modules/,
          // Prevent the ts-loader from running on files with the raw query argument. We don't want
          // these to compile via the loader and instead be imported exactly as they are.
          resourceQuery: { not: [/\?raw$/] },
          use: [
            {
              loader: "ts-loader",
              options: {
                configFile,
              },
            },
          ],
        },
        {
          test: /\.css$/i,
          use: [
            "style-loader",
            // importLoaders: 1 runs the global CSS check on files pulled in with `@import` too.
            { loader: "css-loader", options: { importLoaders: 1 } },
            require.resolve("./globalCssLoader"),
          ],
        },
        {
          test: /\.wasm$/i,
          type: "asset/inline",
        },
      ],
    },
  };

  return config;
};
