import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";

/**
 * `ActionError` represents a failure that the action reports to the workflow as
 * an error annotation, such as an invalid input or a failed request. It is
 * opposed to a broken assumption of the code, which an assertion reports with
 * its stack.
 */
export class ActionError extends Error {}

/**
 * `run` runs an action stage, reporting an `ActionError` as a workflow error
 * and failing the step. Any other error propagates with its stack.
 */
export async function run(stage: () => void | Promise<void>): Promise<void> {
  try {
    await stage();
  } catch (err) {
    if (err instanceof ActionError) {
      error(err.message);
      process.exitCode = 1;
    } else {
      throw err;
    }
  }
}

/**
 * `input` returns the action input `name`, or "" when the workflow sets none
 * and the input has no default.
 */
export function input(name: string): string {
  assert.doesNotMatch(name, / /);
  return process.env[`INPUT_${name.toUpperCase()}`] ?? "";
}

/**
 * `setOutput` sets the step output `name` to `value`.
 */
export async function setOutput(name: string, value: string): Promise<void> {
  await appendEnvironmentFile("GITHUB_OUTPUT", name, value);
}

/**
 * `saveState` saves `value` under `name` for the post stage. Read the value
 * back with `state`.
 */
export async function saveState(name: string, value: string): Promise<void> {
  await appendEnvironmentFile("GITHUB_STATE", name, value);
}

async function appendEnvironmentFile(variable: string, name: string, value: string): Promise<void> {
  const filePath = process.env[variable] ?? "";
  assert.notEqual(filePath, "");
  assert.match(name, /^[A-Za-z0-9_-]+$/);
  const delimiter = `ghadelimiter_${randomUUID()}`;
  assert.doesNotMatch(value, new RegExp(`^${delimiter}\r?$`, "m"));
  await fs.appendFile(
    filePath,
    `${name}<<${delimiter}\n${value}\n${delimiter}\n`,
    { encoding: "utf8" },
  );
}

/**
 * `state` returns the value that the main stage saved under `name` with
 * `saveState`, or "" when the main stage saved none.
 */
export function state(name: string): string {
  assert.doesNotMatch(name, / /);
  return process.env[`STATE_${name}`] ?? "";
}

/**
 * `setSecret` makes the runner replace `value` with `***` wherever it appears in
 * the log from now on, including in later steps.
 */
export function setSecret(value: string): void {
  assert.notEqual(value, "");
  assert.doesNotMatch(value, /[\r\n]/);
  command("add-mask", value);
}

/**
 * `error` prints `message` as an error annotation.
 */
export function error(message: string, parameters?: Record<string, string>): void {
  command("error", message, parameters);
}

/**
 * `warning` prints `message` as a warning annotation.
 */
export function warning(message: string, parameters?: Record<string, string>): void {
  command("warning", message, parameters);
}

/**
 * `ensure` throws an `ActionError` with `message` when `condition` is falsy.
 */
export function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new ActionError(message);
  }
}

function command(name: string, value: string, parameters?: Record<string, string>): void {
  const params = parameters
    && Object.entries(parameters)
      .map(([name, value]) => `${name}=${escapedParameter(value)}`)
      .join(",");
  const header = params ? `${name} ${params}` : name;
  process.stdout.write(`::${header}::${escapedValue(value)}\n`);
}

function escapedValue(value: string): string {
  // The runner gives `%`, `\r`, and `\n` special meaning in workflow commands,
  // so we escape them to prevent text from an input or GitHub from ending or
  // forging a command.
  return value.replace(/[%\r\n]/g, (ch) => valueEscapes[ch]!);
}

function escapedParameter(parameter: string): string {
  // A workflow command parameter value also ends at `:` or `,`.
  return parameter.replace(/[%\r\n:,]/g, (ch) => parameterEscapes[ch]!);
}

const valueEscapes: Record<string, string> = {
  "%": "%25",
  "\r": "%0D",
  "\n": "%0A",
};

const parameterEscapes: Record<string, string> = {
  ...valueEscapes,
  ":": "%3A",
  ",": "%2C",
};
