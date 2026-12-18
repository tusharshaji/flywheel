import type { EnvironmentId } from "@t3tools/contracts";
import { projectEnvironment } from "../state/projects";
import { useEnvironmentQuery } from "../state/query";

import { detectWorkspace } from "./detectWorkspace";
function useOptionalFile(environmentId: EnvironmentId, cwd: string | null, relativePath: string) {
  const file = useEnvironmentQuery(
    cwd
      ? projectEnvironment.readFile({
          environmentId,
          input: { cwd, relativePath, allowMissing: true },
        })
      : null,
  ).data;
  return file && file.exists !== false && !file.truncated ? file.contents : undefined;
}
export function useWorkspaceFacts(environmentId: EnvironmentId, cwd: string | null) {
  const root = useEnvironmentQuery(
    cwd ? projectEnvironment.listEntries({ environmentId, input: { cwd } }) : null,
  ).data;
  const files = new Set(root?.entries.map((entry) => entry.path));
  const manifest = useOptionalFile(
    environmentId,
    files.has("package.json") ? cwd : null,
    "package.json",
  );
  const makefile = useOptionalFile(environmentId, files.has("Makefile") ? cwd : null, "Makefile");
  const python = files.has("pyproject.toml") ? "" : undefined;
  return {
    ...detectWorkspace(manifest, makefile, python),
    rules: ["AGENTS.md", "CLAUDE.md"].filter((name) => files.has(name)),
  };
}
