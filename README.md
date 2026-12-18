# create-foxglove-extension

[![npm version](https://img.shields.io/npm/v/create-foxglove-extension.svg?style=flat)](https://www.npmjs.com/package/create-foxglove-extension)

## Introduction

[Foxglove](https://foxglove.dev) allows developers to create
[extensions](https://docs.foxglove.dev/docs/visualization/extensions/introduction), or custom code
that is loaded and executed inside the Foxglove application. Extensions are authored in TypeScript
using the `@foxglove/extension` SDK.

## Creating Your First Extension

Make sure you have [Node.js](https://nodejs.org/) 14 or newer installed. In a terminal, go
into the directory where you keep source code (ex: `cd ~/Code`) and run the following
command:

```sh
npm init foxglove-extension@latest helloworld
```

Feel free to choose an extension name other than _helloworld_. Otherwise, this will create
a folder named _helloworld_ containing your extension. Run a one-time initialization step:

```sh
cd helloworld
npm install
```

This installs all of the dependencies needed to edit and build the extension. You can use
any editor to work on this project, although [VSCode](https://code.visualstudio.com/) is
the best supported IDE for authoring Foxglove extensions. Look at the files
`src/index.ts` and `src/ExamplePanel.tsx` for a simple example of creating a React element
and registering it as a custom panel. To build and install this extension into your local
Foxglove extensions folder, run:

```sh
npm run local-install
```

This should create a folder under your home directory such as
`~/.foxglove-studio/extensions/unknown.helloworld-0.0.0` containing your compiled
extension. Start Foxglove. If everything succeeded, you should be able to add a new
panel in Foxglove named _"ExamplePanel"_. Each time you make a change to your
extension, you will need to run `npm run local-install` again to build it and copy the
build output to the Foxglove extensions folder in your home directory. You can
either reload Foxglove or close and reopen it to load your latest extension code.

If you just want to confirm your code compiles without installing it locally, run `npm run build`.

You can customize the build and install process by editing your `./config.ts` file. The
config file should look something like this:

```typescript
module.exports = {
  webpack: (config) => {
    config.module.rules.push({
      test: /\.svg$/i,
      type: "asset/inline",
    });
    return config;
  },
};
```

If your TypeScript code imports a new file type, declare it too, for example in `src/svg.d.ts`:

```typescript
declare module "*.svg" {
  const url: string;
  export default url;
}
```

## Styling Your Extension

Foxglove loads your extension's styles into the same page as the app. A CSS rule that isn't scoped
to your extension, such as a rule on `body`, `*` or `button`, restyles the Foxglove app around your
panels too. Global resets cause this most often. Examples are `normalize.css`, Bootstrap, Tailwind's
preflight and MUI's `CssBaseline`.

`foxglove-extension build` fails when your extension includes global styles, and it lists each
rule or import that it rejected.

### CSS files

To import CSS files, install the loaders that the build uses for them:

```sh
npm install --save-dev style-loader css-loader
```

Every rule must select elements through a class, an id or a `data-` attribute. Rules on `html`,
`body` and `:root` are rejected. The build checks every CSS file that your extension imports,
including files from packages, files pulled in with `@import`, and stylesheets that a rule in
`config.ts` processes, such as Sass. Rules that only set custom properties, such as
`:root { --my-panel-accent: red; }`, are allowed. Custom properties are shared with the app, so
give yours a prefix that is unique to your extension. Stylesheets that css-loader exports to your
code instead of adding to the page, with `exportType: "string"` or `"css-style-sheet"`, aren't
checked, because your code decides where they go, such as into a shadow root.

Hooks that the Foxglove app itself uses don't count as scoping, such as `#root`, MUI's `Mui`
classes and `[data-color-mode]`. The check can't tell your other class names from the app's, so a
rule on a class that the app also uses still restyles the app. Put those rules under your panel's
class too.

Give your panel's root element a class and put every rule under it:

```tsx
function ExamplePanel(): React.JSX.Element {
  return <div className="my-panel">{/* ... */}</div>;
}
```

```css
/* Restyles every button in Foxglove */
button {
  border-radius: 0;
}

/* Restyles only the buttons in your panel */
.my-panel button {
  border-radius: 0;
}
```

If a package's stylesheet fails the check, import a stylesheet from that package without its
global reset. If you need the stylesheet as it is, copy it into your extension and scope or remove
its global rules, or allow it as described in
[Allowing a global stylesheet or import](#allowing-a-global-stylesheet-or-import).

For Tailwind CSS, turn off preflight. In Tailwind 3, set `corePlugins: { preflight: false }` in
`tailwind.config.js`. In Tailwind 4, import `tailwindcss/theme.css` and `tailwindcss/utilities.css`
instead of `tailwindcss`. Tailwind runs through PostCSS. Install `postcss`, `postcss-loader` and
Tailwind's PostCSS plugin, add a `postcss.config.js`, and add the loader in `config.ts`:

```typescript
module.exports = {
  webpack: (config) => {
    config.module.rules.push({ test: /\.css$/i, use: ["postcss-loader"] });
    return config;
  },
};
```

Don't add a second rule with `style-loader` and `css-loader`. The build already has one.

### CSS-in-JS

The build also rejects these imports in your extension's own source files, including through
`require()`, namespace imports and re-exports:

| Import                                                                                 | Use instead                                                                                       |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `CssBaseline` from `@mui/material` or `@mui/joy`                                       | `ScopedCssBaseline` around your panel                                                             |
| `GlobalStyles` from `@mui/material`, `@mui/joy`, `@mui/system` or `@mui/styled-engine` | `sx` or `styled` on your panel's elements, or a CSS file with every rule under your panel's class |
| `Global` from `@emotion/react`                                                         | `css` or `styled`                                                                                 |
| `injectGlobal` from `@emotion/css`                                                     | `css`                                                                                             |
| `createGlobalStyle` from `styled-components`                                           | `styled`                                                                                          |
| `CSSReset` or `GlobalStyle` from `@chakra-ui/react` (Chakra UI 2)                      | Leave them out and pass `resetCSS={false}` and `disableGlobalStyle` to `ChakraProvider`           |

Some UI libraries add global styles from a provider component, and the build can't detect those.
Check your UI library's provider for options that turn them off. For example:

- Chakra UI 2's `ChakraProvider` adds a reset and page styles unless you pass `resetCSS={false}`
  and `disableGlobalStyle`. Even with both, it sets `color-scheme` and `data-theme` on the page's
  `<html>` element and adds a class to `<body>`, which can change the app's scrollbars and form
  controls.
- Chakra UI 3's default system styles `html`, `body` and `*`. Create a system without its global
  styles and with its reset scoped to your panel, and pass it to `ChakraProvider` as `value`:

  ```typescript
  import { createSystem, defaultBaseConfig } from "@chakra-ui/react";
  import { defaultThemeConfig } from "@chakra-ui/react/theme";

  const system = createSystem(defaultBaseConfig, {
    ...defaultThemeConfig,
    preflight: { scope: ".my-panel" },
    globalCss: {},
  });
  ```

- MUI's `ThemeProvider` with `cssVariables` sets `color-scheme` on `:root`. Pass
  `cssVariables: { rootSelector: ".my-panel" }` to `createTheme` to keep it on your panel.

Styles that your code sets at run time, such as on `document.body`, reach the app as well. Set
them on your panel's own elements instead.

### Allowing a global stylesheet or import

Some global styles can't be scoped, such as a stylesheet that a package imports from its own code.
To build anyway, list them in `allowGlobalStyles` in your `config.ts`. The build then prints a
warning for each one instead of failing. An allowed style still applies to the whole Foxglove app,
so only allow styles that you have checked don't change it.

```typescript
module.exports = {
  allowGlobalStyles: {
    // Packages whose stylesheets may have global rules, by the name you install them by
    packages: ["katex"],
    // Imports, by the name and module that the build error prints
    imports: [{ name: "GlobalStyles", from: "@mui/material" }],
  },
};
```

A package's entry covers all of its stylesheets, wherever your package manager installs it. Your
extension's own stylesheets can't be allowed. Scope their rules instead.

`allowGlobalStyles` can sit next to `webpack` in the same `config.ts`.

## Publishing Your Extension

All of the metadata for your extension is contained in the _package.json_ file. Before
publishing, make sure you have set `name`, `publisher`, `version`, and `description`. When
you are ready to distribute your extension, run:

```sh
npm run package
```

This will produce a _.foxe_ file such as `helloworld-0.0.0.foxe`. This is essentially a
ZIP archive containing your extension manifest and compiled code that can be opened by the
Foxglove application, which will unpack it and install it to the
`~/.foxglove-studio/extensions` folder. Stay tuned for future instructions on how to
publish Foxglove extensions to a registry so other users can easily search for and
install your extension.

## Examples

You can find examples of different kinds of extensions in the `./examples` directory.

## Stay in touch

Join our [Discord](https://foxglove.dev/chat) to ask questions, share
feedback, and stay up to date on what our team is working on.

## Developer information

Information on developing `create-foxglove-extension` itself.

### Build and Run Locally

Build the `create-foxglove-extension` package locally with:

```bash
npm pack
```

Run the extension generator:

```bash
 npx create-foxglove-extension-{VERSION}.tgz example-extension-name
```

### Release process

1. Bump the version in package.json, and merge to main
2. [Create a new release](https://github.com/foxglove/create-foxglove-extension/releases/new)
3. Create a tag for the version above, with a leading "v" (`v0.0.0`)
4. Generate release notes
5. Publish the release
