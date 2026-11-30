/**
 * The registry check: the npm registry has every release directory.json lists, with the listed
 * integrity. The Client fetches each listed release from npm and checks it against its integrity,
 * so a release npm doesn't have, or has with other bytes, fails for every person who installs it.
 *
 * Usage: node scripts/check-registry.mjs [--registry <url>]
 *
 *   --registry <url>  the npm registry to ask (default https://registry.npmjs.org)
 *
 * Exits 0 when every listed release is on the registry with its listed integrity, and 1 otherwise,
 * listing every problem.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { count, DIRECTORY_FILE } from "./lib.mjs";
import { checkListedReleases, DEFAULT_REGISTRY } from "./registry.mjs";

const USAGE = "Usage: node scripts/check-registry.mjs [--registry <url>]";

let registry;
try {
    ({ values: { registry } } = parseArgs({ options: { registry: { type: "string", default: DEFAULT_REGISTRY } } }));
} catch (error) {
    console.error(error.message);
    console.error(USAGE);
    process.exit(2);
}

let result;
try {
    const directory = JSON.parse(readFileSync(DIRECTORY_FILE, "utf8"));
    result = await checkListedReleases({ directory, registry });
} catch (error) {
    console.error(`Could not check directory.json against ${registry}: ${error.message}`);
    process.exit(1);
}

const summary = `${count(result.extensions, "extension")} with ${count(result.releases, "release")}`;
if (result.problems.length > 0) {
    console.error(`Found ${count(result.problems.length, "problem")} with the releases directory.json lists (${summary}):`);
    for (const problem of result.problems) console.error(`  ${problem}`);
    console.error('README.md, under "How CI works", says what to do about each problem.');
    process.exit(1);
}
console.log(`Every release directory.json lists is on ${registry} with its listed integrity: ${summary}.`);
