import { existsSync } from "node:fs";
import { join } from "node:path";
import type { NextConfig } from "next";

// In a pnpm workspace Next.js must trace serverless function files from
// the workspace root, or the deploy fails after a successful build.
// Pin it only when the workspace root is really present next to web/.
const workspaceRoot = join(process.cwd(), "..");
const hasWorkspace = existsSync(join(workspaceRoot, "pnpm-workspace.yaml"));

const config: NextConfig = {
  // The shared config package ships TypeScript source.
  transpilePackages: ["@aevum-kit/aevum"],
  ...(hasWorkspace ? { outputFileTracingRoot: workspaceRoot } : {}),
};

export default config;
