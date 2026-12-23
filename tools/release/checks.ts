import { gh } from "./github";
import type { PreparedRelease } from "./release";

type WorkflowRun = {
  id: number;
  head_branch: string;
  head_sha: string;
  event: string;
  status: string;
  conclusion: string | null;
};

function workflowRun(value: unknown): WorkflowRun {
  if (
    typeof value !== "object" ||
    value === null ||
    !("id" in value) ||
    !("head_branch" in value) ||
    !("head_sha" in value) ||
    !("event" in value) ||
    !("status" in value) ||
    !("conclusion" in value)
  ) {
    throw new Error("Invalid GitHub Actions workflow run response.");
  }
  const { id, head_branch, head_sha, event, status, conclusion } = value;
  if (
    typeof id !== "number" ||
    !Number.isSafeInteger(id) ||
    id <= 0 ||
    typeof head_branch !== "string" ||
    typeof head_sha !== "string" ||
    typeof event !== "string" ||
    typeof status !== "string" ||
    (conclusion !== null && typeof conclusion !== "string")
  ) {
    throw new Error("Invalid GitHub Actions workflow run response.");
  }
  return { id, head_branch, head_sha, event, status, conclusion };
}

export async function waitForHostedChecks(release: PreparedRelease, pollMs = 5_000) {
  console.log(`Starting hosted checks for ${release.tag} at ${release.commit}.`);
  const response: unknown = JSON.parse(
    await gh(
      "api",
      "repos/{owner}/{repo}/actions/workflows/ci.yml/dispatches",
      "--method",
      "POST",
      "-f",
      `ref=refs/tags/${release.tag}`,
      "-F",
      "return_run_details=true",
    ),
  );
  if (
    typeof response !== "object" ||
    response === null ||
    !("workflow_run_id" in response) ||
    typeof response.workflow_run_id !== "number" ||
    !Number.isSafeInteger(response.workflow_run_id) ||
    response.workflow_run_id <= 0
  ) {
    throw new Error("GitHub did not identify the dispatched CI run.");
  }
  const id = response.workflow_run_id;
  if ("html_url" in response && typeof response.html_url === "string") {
    console.log(`Waiting for hosted checks: ${response.html_url}`);
  }
  while (true) {
    const run = workflowRun(JSON.parse(await gh("api", `repos/{owner}/{repo}/actions/runs/${id}`)));
    if (
      run.id !== id ||
      run.event !== "workflow_dispatch" ||
      run.head_branch !== release.tag ||
      run.head_sha !== release.commit
    ) {
      throw new Error("The dispatched CI run does not match the tagged release.");
    }
    if (run.status === "completed") {
      if (run.conclusion !== "success") {
        throw new Error(`Hosted release checks did not pass: ${run.conclusion ?? "unknown"}.`);
      }
      return;
    }
    await Bun.sleep(pollMs);
  }
}
