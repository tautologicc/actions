import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { ActionError } from "./action.mts";

const execFile = promisify(childProcess.execFile);

const gitFile = await which("git");

const { GITHUB_WORKSPACE = "" } = process.env;
assert.notEqual(GITHUB_WORKSPACE, "", "GHA runners must set GITHUB_WORKSPACE");
assert.ok(path.isAbsolute(GITHUB_WORKSPACE), "GITHUB_WORKSPACE must be an absolute path");

export default async function git(args: string[], options?: { env?: NodeJS.ProcessEnv }): Promise<string> {
  const promise = execFile(gitFile, args, {
    cwd: GITHUB_WORKSPACE,
    env: options?.env ? { ...process.env, ...options?.env } : process.env,
    encoding: "utf8",
  });
  promise.child.stdin?.end();
  promise.child.stdout?.pipe(process.stdout, { end: false });
  promise.child.stderr?.pipe(process.stderr, { end: false });
  try {
    const { stdout } = await promise;
    return stdout.trim();
  } catch (e) {
    const command = `git ${args[0] !== "-C" ? args[0] : args[2]}`;
    const error = e as childProcess.ExecException;
    if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      throw new ActionError(`${command} wrote too much output: ${error.message}`);
    } else if (typeof error.code === "string") {
      throw new ActionError(`${command} could not start: ${error.message}`);
    } else if (error.signal) {
      throw new ActionError(`${command} was killed by ${error.signal}`);
    } else {
      throw new ActionError(`${command} exited with code ${String(error.code)}`);
    }
  }
}

/**
 * `which` returns the path of the executable `command` that PATH names, so that
 * a child process can run it without another lookup.
 */
async function which(command: string): Promise<string> {
  const win32 = process.platform === "win32";
  const fileName = win32 ? `${command}.exe` : command;
  for (let directory of (process.env.PATH ?? "").split(path.delimiter)) {
    // NOTE(tau): Windows installers sometimes quote PATH entries, as in
    // `"C:\\Program Files\\Git\\cmd"`.
    if (win32 && directory.startsWith("\"") && directory.endsWith("\"")) {
      directory = directory.slice(1, -1);
    }
    if (directory === "") {
      continue;
    }
    const candidate = path.resolve(directory, fileName);
    try {
      // NOTE(tau): On Windows, X_OK checks only that the file exists; the
      // `.exe` suffix is what makes it executable.
      await fs.access(candidate, fs.constants.X_OK);
      if ((await fs.stat(candidate)).isFile()) {
        return candidate;
      }
    } catch {
      // NOTE(tau): The path cannot be read or executed; proceed with the next
      // directory.
    }
  }
  throw new ActionError(`${command} is not on PATH`);
}
