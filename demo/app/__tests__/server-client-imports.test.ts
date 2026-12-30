import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import ts from "typescript";

// A server file may render a component from a "use client" file, but calling a plain function from one
// throws when the page is requested. Neither the type check nor the build notices: the owner's calendar
// page passed both and answered 500 for every calendar that had a booking.

const demo = join(import.meta.dir, "../..");
const parse = (path: string) => ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);

const isClient = (file: ts.SourceFile) => {
  const [first] = file.statements;
  return first !== undefined && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text === "use client";
};

/** The file of this app that an import names, or null for a package. */
function resolve(from: string, specifier: string): string | null {
  if (!specifier.startsWith("@/") && !specifier.startsWith(".")) return null;
  const base = specifier.startsWith("@/") ? join(demo, specifier.slice(2)) : join(dirname(from), specifier);
  return [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")].find((p) => existsSync(p)) ?? null;
}

/** Values that are not components, imported by a server file from a "use client" file. */
function serverImportsOfClientFunctions(path: string): string[] {
  const file = parse(path);
  if (isClient(file)) return [];
  return file.statements.filter(ts.isImportDeclaration).flatMap((statement) => {
    const clause = statement.importClause;
    const named = clause?.namedBindings;
    if (!clause || clause.isTypeOnly || !named || !ts.isNamedImports(named) || !ts.isStringLiteral(statement.moduleSpecifier)) return [];
    const target = resolve(path, statement.moduleSpecifier.text);
    if (!target || !isClient(parse(target))) return [];
    return named.elements
      .filter((e) => !e.isTypeOnly)
      .map((e) => (e.propertyName ?? e.name).text)
      .filter((name) => name.charAt(0) === name.charAt(0).toLowerCase())
      .map((name) => `${relative(demo, path)} imports ${name} from ${relative(demo, target)}`);
  });
}

test("no page or layout imports a plain function from a browser-only file", () => {
  const files = [...new Bun.Glob("app/**/{page,layout,route}.{ts,tsx}").scanSync(demo)];
  expect(files).toContain("app/dashboard/c/[id]/page.tsx");
  expect(files.flatMap((f) => serverImportsOfClientFunctions(join(demo, f)))).toEqual([]);
});
