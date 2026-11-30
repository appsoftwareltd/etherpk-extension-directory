/**
 * Lists the releases a pull request adds or changes, so CI runs the release check on each of them.
 *
 * Usage: node scripts/changed-releases.mjs [base-ref] [head-ref]
 *        node scripts/changed-releases.mjs --pull-request
 *
 * Compares extensions/ at base-ref (default origin/main) with head-ref, or with the working tree
 * when no head-ref is given. Prints one "id@version" line for each release that is new or whose
 * integrity, minClientVersion or source changed. A change to an entry's package or repository lists
 * all of its releases. A removed release needs no rebuild, so it is not printed, but it is reported
 * on standard error.
 *
 * With --pull-request, HEAD must be the merge commit a pull_request job checks out, and it is
 * compared with that commit's first parent, the base the pull request merges into. CI uses this,
 * because origin/<base> can already hold the pull request's releases by the time the job runs (see
 * pullRequestBase in lib.mjs).
 */
import { parseArgs } from "node:util";
import { changedReleases, pullRequestReleases } from "./lib.mjs";

const USAGE = "Usage: node scripts/changed-releases.mjs [base-ref] [head-ref]\n       node scripts/changed-releases.mjs --pull-request";

let values;
let positionals;
try {
    ({ values, positionals } = parseArgs({
        allowPositionals: true,
        options: { "pull-request": { type: "boolean", default: false } },
    }));
} catch (error) {
    console.error(error.message);
    console.error(USAGE);
    process.exit(2);
}
if (positionals.length > 2 || (values["pull-request"] && positionals.length > 0)) {
    console.error(USAGE);
    process.exit(2);
}

let result;
try {
    if (values["pull-request"]) {
        result = pullRequestReleases();
        console.error(`Comparing HEAD with ${result.base}, its first parent and the base the pull request merges into.`);
    } else {
        const [base = "origin/main", head] = positionals;
        result = changedReleases({ base, head });
    }
} catch (error) {
    console.error(error.message);
    process.exit(1);
}

for (const release of result.removed) console.error(`removed: ${release}`);
for (const release of result.changed) console.log(release);
if (result.changed.length === 0) console.error("No releases added or changed.");
