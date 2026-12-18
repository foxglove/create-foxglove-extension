/** An import that the build allows, by the name and module that its build error prints */
export type AllowedImport = {
  readonly name: string;
  readonly from: string;
};

/**
 * Global styles that an extension's `config.ts` allows in `allowGlobalStyles`. The build prints a
 * warning for each of them instead of failing.
 */
export type AllowGlobalStyles = {
  /** Stylesheets, as paths relative to the extension directory, such as `node_modules/x/x.css` */
  readonly files: readonly string[];
  readonly imports: readonly AllowedImport[];
};

export const NO_ALLOWED_GLOBAL_STYLES: AllowGlobalStyles = { files: [], imports: [] };

/** Starts the warning for each allowed global style, which the build prints even when it succeeds */
export const ALLOWED_GLOBAL_STYLE_WARNING = "Allowed by allowGlobalStyles in config.ts:";

const USAGE =
  'allowGlobalStyles in config.ts must look like { files: ["node_modules/x/x.css"], ' +
  'imports: [{ name: "GlobalStyles", from: "@mui/material" }] }';

/** Reads `allowGlobalStyles` from an extension's `config.ts`, and throws when it's malformed */
export function parseAllowGlobalStyles(value: unknown): AllowGlobalStyles {
  if (value == undefined) {
    return NO_ALLOWED_GLOBAL_STYLES;
  }
  if (typeof value !== "object") {
    throw new Error(USAGE);
  }
  const files: unknown = "files" in value ? value.files : [];
  const imports: unknown = "imports" in value ? value.imports : [];
  if (!Array.isArray(files) || !files.every((file) => typeof file === "string")) {
    throw new Error(USAGE);
  }
  if (!Array.isArray(imports) || !imports.every(isAllowedImport)) {
    throw new Error(USAGE);
  }
  return { files: files.map(normalizeFile), imports };
}

/** A path relative to the extension directory, with forward slashes and no leading `./` */
export function normalizeFile(file: string): string {
  return file.replace(/\\/g, "/").replace(/^\.\//, "");
}

function isAllowedImport(value: unknown): value is AllowedImport {
  return (
    typeof value === "object" &&
    value != undefined &&
    "name" in value &&
    typeof value.name === "string" &&
    "from" in value &&
    typeof value.from === "string"
  );
}
