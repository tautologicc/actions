import childProcess from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { promisify } from "node:util";

const execFile = promisify(childProcess.execFile);

let workDir = "";

async function git(args: string[]): Promise<string> {
  const { stdout } = await execFile("git", args, {
    cwd: workDir,
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_CONFIG")),
      ),
      GIT_CONFIG_GLOBAL: os.devNull,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
    },
    encoding: "utf8",
  });
  return stdout.trim();
}

let GITHUB_SERVER_URL = "";

before(async () => {
  workDir = await fs.mkdtemp(path.join(os.tmpdir(), "checkout-test-"));
  GITHUB_SERVER_URL = `file://${workDir}/server`;

  await fs.mkdir(path.join(workDir, "server", "acme"), { recursive: true });

  await git(["init", "--quiet", "--initial-branch=main", "--object-format=sha256", "source"]);

  await fs.writeFile(path.join(workDir, "source", "a.txt"), "a\n");
  await fs.writeFile(path.join(workDir, "source", "b.txt"), "b\n");
  await fs.writeFile(path.join(workDir, "source", "c.txt"), "c\n");

  await git(["-C", "source", "add", "a.txt"]);
  await git(["-C", "source", "commit", "--quiet", "--message", "Add a.txt"]);
  await git(["-C", "source", "tag", "v1"]);
  await git(["-C", "source", "add", "b.txt"]);
  await git(["-C", "source", "commit", "--quiet", "--message", "Add b.txt"]);
  await git(["-C", "source", "switch", "--quiet", "--create", "other", "v1"]);
  await git(["-C", "source", "add", "c.txt"]);
  await git(["-C", "source", "commit", "--quiet", "--message", "Add c.txt"]);

  await git(["clone", "--quiet", "--bare", "source", path.join("server", "acme", "repo.git")]);
});

after(async () => {
  await fs.rm(workDir, { recursive: true, force: true });
});

type Run = { exitCode: number; stdout: string; workspace: string };

async function runAction(inputs: Record<string, string> = {}): Promise<Run> {
  const workspace = await fs.mkdtemp(path.join(workDir, "workspace-"));
  const inputsAll: Record<string, string> = {
    repository: "acme/repo",
    ref: "refs/heads/main",
    token: "not-used-over-file",
    "fetch-depth": "1",
    "fetch-tags": "false",
    workspace: ".",
    ...inputs,
  };
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
    GITHUB_SERVER_URL,
    GITHUB_WORKSPACE: workspace,
  };
  for (const [name, value] of Object.entries(inputsAll)) {
    env[`INPUT_${name.toUpperCase()}`] = value;
  }
  return await new Promise<Run>((resolve) => {
    childProcess.execFile(
      process.execPath,
      [
        path.join(import.meta.dirname, "main.mts"),
      ],
      {
        cwd: workspace,
        env,
        encoding: "utf8",
      },
      (error, stdout) => {
        const exitCode = typeof error?.code === "number" ? error.code : error ? -1 : 0;
        resolve({ exitCode, stdout, workspace });
      },
    );
  });
}

test("the default fetches one commit of the ref, without tags", async (t: TestContext) => {
  const { exitCode, stdout, workspace } = await runAction();
  t.assert.strictEqual(exitCode, 0, stdout);
  t.assert.strictEqual(
    await git(["-C", workspace, "rev-parse", "HEAD"]),
    await git(["-C", "source", "rev-parse", "main"]),
  );
  t.assert.strictEqual(
    await git(["-C", workspace, "rev-parse", "--is-shallow-repository"]),
    "true",
  );
  t.assert.strictEqual(
    await git(["-C", workspace, "tag"]),
    "",
  );
  t.assert.strictEqual(
    await git(["-C", workspace, "status", "--porcelain"]),
    "",
  );
  await t.assert.doesNotReject(fs.access(path.join(workspace, "b.txt")));
  t.assert.strictEqual(
    await git(["-C", workspace, "config", "remote.origin.url"]),
    `${GITHUB_SERVER_URL}/acme/repo.git`,
  );
  t.assert.strictEqual(
    await git(["-C", workspace, "rev-parse", "--show-object-format"]),
    "sha256",
  );
});

test("fetch-depth 0 and fetch-tags fetch the full history and its tags", async (t: TestContext) => {
  const { exitCode, stdout, workspace } = await runAction({
    "fetch-depth": "0",
    "fetch-tags": "true",
  });
  t.assert.strictEqual(exitCode, 0, stdout);
  t.assert.strictEqual(
    await git(["-C", workspace, "rev-parse", "--is-shallow-repository"]),
    "false",
  );
  t.assert.strictEqual(
    await git(["-C", workspace, "rev-list", "--count", "HEAD"]),
    "2",
  );
  t.assert.strictEqual(
    await git(["-C", workspace, "tag"]),
    "v1",
  );
});

test("another ref checks out into a workspace relative to GITHUB_WORKSPACE", async (t: TestContext) => {
  const { exitCode, stdout, workspace } = await runAction({
    ref: "refs/heads/other",
    workspace: "nested",
  });
  t.assert.strictEqual(exitCode, 0, stdout);
  t.assert.strictEqual(
    await git(["-C", path.join(workspace, "nested"), "rev-parse", "HEAD"]),
    await git(["-C", "source", "rev-parse", "other"]),
  );
  await t.assert.doesNotReject(fs.access(path.join(workspace, "nested", "c.txt")));
  await t.assert.rejects(fs.access(path.join(workspace, "nested", "b.txt")));
});

test("invalid inputs fail before Git runs", async (t: TestContext) => {
  const cases: [Record<string, string>, string][] = [
    [{ "fetch-depth": "x" }, "fetch-depth must be a whole number"],
    [{ "fetch-depth": "-1" }, "fetch-depth must be a whole number"],
    [{ "fetch-tags": "yes" }, "fetch-tags must be true or false"],
    [{ repository: "acme" }, "repository must be owner/name"],
    [{ repository: "acme/.." }, "repository must be owner/name"],
    [{ ref: "" }, "ref must name a branch, tag or commit"],
  ];
  for (const [inputs, message] of cases) {
    await t.test(JSON.stringify(inputs), async (t: TestContext) => {
      const { exitCode, stdout, workspace } = await runAction({
        workspace: "never-created",
        ...inputs,
      });
      t.assert.strictEqual(exitCode, 1, stdout);
      t.assert.match(stdout, new RegExp(`^::error::${message}`, "m"), stdout);
      await t.assert.rejects(fs.access(path.join(workspace, "never-created")));
    });
  }
});

test("a ref the repository lacks fails the step with Git's exit code", async (t: TestContext) => {
  const { exitCode, stdout } = await runAction({ ref: "refs/heads/missing" });
  t.assert.equal(exitCode, 1);
  t.assert.match(stdout, /^::error::git fetch exited with code 128$/m);
});
