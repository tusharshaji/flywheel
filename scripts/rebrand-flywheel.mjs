#!/usr/bin/env node
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const root = NodeURL.fileURLToPath(new URL("../", import.meta.url));
const git = (...args) =>
  NodeChildProcess.execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 32 << 20 })
    .split("\0")
    .filter(Boolean);
const roots = [
  "apps/web/src",
  "apps/web/index.html",
  "apps/desktop/src",
  "apps/server/src",
  "packages/shared/src",
  "packages/client-runtime/src",
];
const protectedKeys = new Set([
  "3260726e13a6882b",
  "a561dea696a57dbd",
  "0070a15f6b693068", // T3's mobile app
  "8c9d5cbed108b314",
  "56797e3d37a036a9", // attribution and service policy
]);

export function rebrand(path, source) {
  if (
    !source.includes("T3 Code") ||
    /(?:\.test\.|\/triage\/|MobileClientsUserProfilePage|PeerClientPairing\.ts)/.test(path)
  )
    return source;
  const catalog = path.includes("/i18n/translations/");
  let preserve = false;
  return source
    .split("\n")
    .map((line) => {
      if (catalog) {
        const key = /^  "([a-f0-9]{16})":/.exec(line)?.[1];
        if (key) preserve = protectedKeys.has(key);
        if (preserve) return line;
      }
      if (!line.includes("T3 Code") || /^\s*(?:\/\/|\/\*|\*)/.test(line)) return line;
      if (
        /context[:=].*T3 Code|fork of T3 Code|T3 Code's policy|T3 Code (?:app for iPhone|on your phone|for GitHub)|T3 Code (?:Connect|Cloud)|pingdotgg\/t3code/.test(
          line,
        )
      )
        return line;
      return line.replace(/\bT3 Code\b/g, "Flywheel");
    })
    .join("\n");
}

if (
  process.argv[1] &&
  NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url)
) {
  const conflicts = new Set(git("diff", "--name-only", "--diff-filter=U", "-z"));
  const check = process.argv.includes("--check");
  let changed = 0;
  for (const path of git("ls-files", "-z", "--", ...roots)) {
    if (
      conflicts.has(path) ||
      !(/\.(?:tsx?|html)$/.test(path) || /\/i18n\/translations\/[^/]+\.json$/.test(path))
    )
      continue;
    const file = NodePath.resolve(root, path);
    let before;
    try {
      before = NodeFS.readFileSync(file, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    const after = rebrand(path, before);
    if (after === before) continue;
    if (!check) NodeFS.writeFileSync(file, after);
    console.log(path);
    changed++;
  }
  console.log(changed + " files " + (check ? "need rebranding" : "rebranded"));
  if (check && changed) process.exitCode = 1;
}
