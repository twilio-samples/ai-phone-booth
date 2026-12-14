import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadEnv } from "../loadEnv.ts";

describe("loadEnv", () => {
  const originalCwd = process.cwd();
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "load-env-"));
    writeFileSync(join(dir, ".env"), "LOAD_ENV_TEST=from-file\n");
    process.chdir(dir);
    process.env.LOAD_ENV_TEST = "from-shell";
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(dir, { recursive: true, force: true });
    delete process.env.LOAD_ENV_TEST;
    delete process.env.SKIP_DOTENV;
  });

  it("lets .env override variables already set in the shell", () => {
    loadEnv();
    expect(process.env.LOAD_ENV_TEST).toBe("from-file");
  });

  it("leaves the environment alone when SKIP_DOTENV=true", () => {
    process.env.SKIP_DOTENV = "true";
    loadEnv();
    expect(process.env.LOAD_ENV_TEST).toBe("from-shell");
  });
});
