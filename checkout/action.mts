import assert from "node:assert/strict";
import * as action from "../lib/action.mts";
import git from "../lib/git.mts";

export const main = () => action.run(() => checkOut(settingsFromInputs()));

type Settings = {
  repositoryUrl: string;
  ref: string;
  fetchDepth: number;
  fetchTags: boolean;
  workspace: string;
};

async function checkOut(settings: Settings): Promise<void> {
  const { workspace } = settings;
  await git(["init", "--quiet", "--initial-branch=main", "--object-format=sha256", workspace]);
  await git([
    "-C",
    workspace,
    "fetch",
    ...(settings.fetchDepth > 0 ? [`--depth=${settings.fetchDepth}`] : []),
    settings.fetchTags ? "--tags" : "--no-tags",
    settings.repositoryUrl,
    `+${settings.ref}:refs/remotes/origin/head`,
  ], {
    env: {
      GIT_CONFIG_COUNT: "3",
      // NOTE(tau): This empty helper first clears any helper that the runner's
      // Git configuration sets.
      GIT_CONFIG_KEY_0: "credential.helper",
      GIT_CONFIG_VALUE_0: "",
      // NOTE(tau): The token reaches Git's credential helper through `INPUT_TOKEN`,
      // an environment variable set by the runner for this process. We don't pass the
      // token through the command line so other processes can't read it.
      GIT_CONFIG_KEY_1: "credential.helper",
      GIT_CONFIG_VALUE_1: "!printf \"username=x-access-token\\npassword=%s\\n\" \"$INPUT_TOKEN\"; :",
      GIT_CONFIG_KEY_2: "credential.useHttpPath",
      GIT_CONFIG_VALUE_2: "true",
    },
  });
  const commit = await git(["-C", workspace, "rev-parse", "--verify", "refs/remotes/origin/head^{commit}"]);
  await git(["-C", workspace, "update-ref", "--no-deref", "HEAD", commit]);
  await git(["-C", workspace, "read-tree", "--reset", "-u", commit]);
  await git(["-C", workspace, "config", "remote.origin.url", settings.repositoryUrl]);
  await git(["-C", workspace, "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]);
}

function settingsFromInputs(): Settings {
  const { GITHUB_SERVER_URL = "" } = process.env;
  assert.notEqual(GITHUB_SERVER_URL, "", "GHA runners must set GITHUB_SERVER_URL");

  const repository = action.input("repository");
  const repositoryMatch = /^[A-Za-z0-9-]+\/([A-Za-z0-9_.-]+)$/.exec(repository);
  action.ensure(
    repositoryMatch && repositoryMatch[1] !== "." && repositoryMatch[1] !== "..",
    "repository must be owner/name",
  );

  const ref = action.input("ref");
  action.ensure(ref, "ref must name a branch, tag or commit");

  const fetchDepth = action.input("fetch-depth");
  action.ensure(/^[0-9]+$/.test(fetchDepth), "fetch-depth must be a whole number");

  const fetchTags = action.input("fetch-tags");
  action.ensure(["false", "true"].includes(fetchTags), "fetch-tags must be true or false");

  const workspace = action.input("workspace") ?? ".";

  return {
    repositoryUrl: `${GITHUB_SERVER_URL}/${repository}.git`,
    ref,
    fetchDepth: Number(fetchDepth),
    fetchTags: fetchTags === "true",
    workspace,
  };
}
