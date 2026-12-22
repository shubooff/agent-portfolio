import { existsSync, globSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { type Expression, parseSync, Visitor } from "oxc-parser";

export type ModuleGraph = {
  /** Every project file reached, relative to the root. */
  readonly files: ReadonlySet<string>;
  /** Every npm package reached. */
  readonly packages: ReadonlySet<string>;
  /** Loads that cannot be followed. A safety check must treat these as failures. */
  readonly unknown: readonly string[];
};

const EXTENSIONS = ["", ".ts", ".tsx", ".mjs", ".js", "/index.ts", "/index.tsx"];
const NODE = new Set(builtinModules);
const EVALUATORS = new Set(["eval", "Function", "createRequire"]);

/** Walks every import, re-export, `import()`, `require()` and `import.meta.glob()` from `entries`. */
export function moduleGraph(root: string, entries: readonly string[]): ModuleGraph {
  const files = new Set<string>();
  const packages = new Set<string>();
  const unknown: string[] = [];
  const queue = [...entries];

  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (files.has(file)) continue;
    files.add(file);
    if (!/\.(ts|tsx|mjs|js)$/.test(file)) continue;

    const { specifiers, globs, unreadable } = loadsOf(path.join(root, file));
    unknown.push(...unreadable.map((what) => `${file}: ${what}`));
    for (const glob of globs) {
      const pattern = glob.startsWith("/") ? glob.slice(1) : path.join(path.dirname(file), glob);
      queue.push(...globSync(pattern, { cwd: root }));
    }
    for (const specifier of specifiers) {
      const local = specifier.startsWith("@/")
        ? path.join("src", specifier.slice(2))
        : specifier.startsWith(".")
          ? path.join(path.dirname(file), specifier)
          : null;
      if (local === null) {
        if (!specifier.startsWith("node:") && !NODE.has(specifier)) {
          packages.add(packageName(specifier));
        }
        continue;
      }
      const found = EXTENSIONS.map((extension) => local + extension).find((candidate) => {
        const full = path.join(root, candidate);
        return existsSync(full) && statSync(full).isFile();
      });
      if (found === undefined) unknown.push(`${file}: cannot resolve ${specifier}`);
      else queue.push(found);
    }
  }
  return { files, packages, unknown };
}

function packageName(specifier: string): string {
  return specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");
}

function loadsOf(file: string) {
  const specifiers: string[] = [];
  const globs: string[] = [];
  const unreadable: string[] = [];
  const { program, errors } = parseSync(file, readFileSync(file, "utf8"));
  if (errors.length > 0) unreadable.push("does not parse");

  const read = (node: Expression | undefined, into: string[], what: string): void => {
    if (node?.type === "Literal" && typeof node.value === "string") into.push(node.value);
    else if (node?.type === "TemplateLiteral" && node.expressions.length === 0) {
      into.push(node.quasis[0]?.value.cooked ?? "");
    } else unreadable.push(what);
  };

  new Visitor({
    ImportDeclaration: (node) => void specifiers.push(node.source.value),
    ExportAllDeclaration: (node) => void specifiers.push(node.source.value),
    ExportNamedDeclaration: (node) => {
      if (node.source !== null) specifiers.push(node.source.value);
    },
    TSExternalModuleReference: (node) => void specifiers.push(node.expression.value),
    ImportExpression: (node) => read(node.source, specifiers, "import() of a computed name"),
    CallExpression: ({ callee, arguments: args }) => {
      const first = args[0]?.type === "SpreadElement" ? undefined : args[0];
      if (callee.type === "Identifier" && callee.name === "require") {
        read(first, specifiers, "require() of a computed name");
      } else if (callee.type === "Identifier" && EVALUATORS.has(callee.name)) {
        unreadable.push(callee.name);
      } else if (callee.type === "MemberExpression" && isGlob(callee)) {
        const patterns = first?.type === "ArrayExpression" ? first.elements : [first];
        for (const pattern of patterns) {
          read(
            pattern?.type === "SpreadElement" ? undefined : (pattern ?? undefined),
            globs,
            "import.meta.glob() of a computed pattern",
          );
        }
      }
    },
    NewExpression: ({ callee }) => {
      if (callee.type === "Identifier" && callee.name === "Function") unreadable.push("Function");
    },
  }).visit(program);
  return { specifiers, globs, unreadable };
}

function isGlob(callee: {
  readonly object: { readonly type: string };
  readonly property: { readonly type: string; readonly name?: unknown };
}): boolean {
  return callee.object.type === "MetaProperty" && callee.property.name === "glob";
}
