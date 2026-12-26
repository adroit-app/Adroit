import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

/** How an attempt ends: every job passed, one found no machine, or one failed on its machine. */
type Ending = "success" | "unstarted" | "ran";

// Stands in for GitHub: `sleep` is when time passes, so it ends the attempt
// under way, and is when someone runs the workflow again by hand.
const GH = `#!/usr/bin/env bash
set -euo pipefail
cd "$WORLD"
attempt=$(cat attempt)
if [ "$1 $2" = "run rerun" ]; then
  [ ! -e by-hand-at-rerun ] || "$WORLD/start-by-hand" by-hand-at-rerun
  if [ "$(cat status)" != completed ]; then
    echo "run $3 cannot be rerun; This workflow is already running" >&2
    exit 1
  fi
  echo "$attempt" >>reruns
  echo $((attempt + 1)) >attempt
  echo in_progress >status
  exit
fi
path= filter=
while [ $# -gt 0 ]; do
  case "$1" in
    --jq) filter=$2; shift ;;
    repos/*) path=$1 ;;
  esac
  shift
done
case "$path" in
  */jobs*) path=\${path#*/attempts/}; ending=$(sed -n "\${path%%/*}p" endings) ;;
  *) ending=$(sed -n "\${attempt}p" endings) ;;
esac
jq -nr --arg ending "$ending" --arg status "$(cat status)" --argjson attempt "$attempt" '{
  run_attempt: $attempt,
  status: $status,
  conclusion: (if $status != "completed" then null elif $ending == "success" then "success" else "failure" end),
  run_started_at: (now | todate),
  jobs: [
    {name: "linux", conclusion: "success", runner_name: "a machine"},
    {name: "macos", conclusion: {success: "success", unstarted: "cancelled", ran: "failure"}[$ending],
     runner_name: (if $ending == "unstarted" then "" else "a machine" end)}
  ]
}' | jq -r "$filter"
`;
const SLEEP = `#!/usr/bin/env bash
cd "$WORLD"
if [ -e by-hand-while-waiting ]; then
  ./start-by-hand by-hand-while-waiting
else
  echo completed >status
fi
`;
const START_BY_HAND = `#!/usr/bin/env bash
cd "$WORLD"
rm "$1"
echo $(($(cat attempt) + 1)) >attempt
echo in_progress >status
`;

let world: string;
beforeEach(() => {
  world = mkdtempSync(join(tmpdir(), "rerun-"));
});
afterEach(() => rmSync(world, { recursive: true }));

/** Follows a run whose attempts end so; the attempts it ran again, and how it exited. */
function follow(
  endings: Ending[],
  options: { byHand?: "while-waiting" | "at-rerun"; attempts?: number } = {},
) {
  const { byHand, attempts = 10 } = options;
  const files = { attempt: "1", status: "completed", reruns: "", endings: endings.join("\n") };
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(world, name), `${text}${text && "\n"}`);
  }
  if (byHand) writeFileSync(join(world, `by-hand-${byHand}`), "");
  for (const [name, text] of Object.entries({
    gh: GH,
    sleep: SLEEP,
    "start-by-hand": START_BY_HAND,
  })) {
    writeFileSync(join(world, name), text);
    chmodSync(join(world, name), 0o755);
  }
  const { status, stderr } = spawnSync("bash", ["scripts/rerun-unstarted.sh", "1"], {
    encoding: "utf8",
    timeout: 20_000,
    env: {
      ...process.env,
      PATH: `${world}:${process.env.PATH}`,
      WORLD: world,
      ATTEMPTS: `${attempts}`,
    },
  });
  const reruns = readFileSync(join(world, "reruns"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map(Number);
  return { reruns, status, stderr };
}

it("runs again what no machine took, until one does", () => {
  expect(follow(["unstarted", "unstarted", "success"])).toMatchObject({
    reruns: [1, 2],
    status: 0,
  });
});

it("leaves alone what failed on a machine", () => {
  expect(follow(["ran"])).toMatchObject({ reruns: [], status: 0 });
});

it("fails once no machine took it in the most attempts", () => {
  expect(follow(["unstarted", "unstarted"], { attempts: 2 })).toMatchObject({
    reruns: [1],
    status: 1,
  });
});

it("follows the attempt someone started by hand while it waited", () => {
  expect(follow(["unstarted", "unstarted", "success"], { byHand: "while-waiting" })).toMatchObject({
    reruns: [2],
    status: 0,
  });
});

it("follows the attempt someone started by hand just before its own", () => {
  expect(follow(["unstarted", "success"], { byHand: "at-rerun" })).toMatchObject({
    reruns: [],
    status: 0,
  });
});

it("leaves alone what failed on a machine in an attempt started by hand", () => {
  expect(follow(["unstarted", "ran"], { byHand: "while-waiting" })).toMatchObject({
    reruns: [],
    status: 0,
  });
});
