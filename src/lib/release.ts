import type { Repository, StackPackage } from "@/lib/schema";
import manifest from "../../package.json" with { type: "json" };

// What the page says about its own build, read from `package.json`.

export const siteVersion = `v${manifest.version}`;

export type Release = {
  readonly version: string;
  // The repository's address, which the GitHub button and the Colophon's source row link.
  readonly repository: string;
};

// Null while the repository is private: no surface then shows a version or links the repository.
export function currentRelease(repository: Repository): Release | null {
  if (repository.visibility === "private") return null;
  return { version: siteVersion, repository: repository.url };
}

// The major version of a package the Colophon names.
export function stackMajor(name: StackPackage): string {
  return /\d+/.exec(manifest.dependencies[name])?.[0] ?? "";
}
