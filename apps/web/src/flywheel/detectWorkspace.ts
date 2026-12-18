export function detectWorkspace(packageJson?: string, makefile?: string, python?: string) {
  let manager = "npm";
  let scripts: string[] = [];
  try {
    const pkg: unknown = JSON.parse(packageJson ?? "{}");
    if (pkg && typeof pkg === "object") {
      if ("packageManager" in pkg && typeof pkg.packageManager === "string")
        manager = /^(npm|pnpm|bun|yarn)@/.exec(pkg.packageManager)?.[1] ?? manager;
      if ("scripts" in pkg && pkg.scripts && typeof pkg.scripts === "object")
        scripts = ["test", "typecheck", "check", "lint", "build"].filter((key) =>
          Object.hasOwn(pkg.scripts as object, key),
        );
    }
  } catch {
    /* A malformed manifest has no usable scripts. */
  }
  const script = scripts.find((key) => key === "test" || key === "check" || key === "typecheck");
  const suggestion = script
    ? manager + " run " + script
    : /^test\s*:/m.test(makefile ?? "")
      ? "make test"
      : python !== undefined
        ? "python -m pytest"
        : null;
  return { suggestion, manager: packageJson ? manager : null, scripts };
}
