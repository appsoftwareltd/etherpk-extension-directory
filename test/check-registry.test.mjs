/**
 * The registry check: every release directory.json lists is on the registry with its listed
 * integrity. The registry is a fake fetch, so these tests make no network requests.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { buildDirectory } from "../scripts/lib.mjs";
import { checkListedReleases } from "../scripts/registry.mjs";
import { exampleEntry, exampleIntegrity, exampleRelease } from "./helpers.mjs";

const REGISTRY = "https://registry.example.com";
const GARDEN = "@example/etherpk-extension-garden";
const ORCHARD = "@example/etherpk-extension-orchard";

/** A directory listing garden 1.2.0 and 1.1.0, and orchard 2.0.0. */
function exampleDirectory() {
    return buildDirectory([
        exampleEntry({ releases: [exampleRelease("1.2.0"), exampleRelease("1.1.0")] }),
        exampleEntry({
            id: "orchard",
            displayName: "Orchard",
            package: ORCHARD,
            repository: "https://github.com/example/etherpk-extension-orchard",
            releases: [exampleRelease("2.0.0", { integrity: exampleIntegrity("orchard 2.0.0") })],
        }),
    ]);
}

/** The registry's abbreviated record of a package that has these versions, each { version: integrity }. */
function packument(name, versions) {
    return {
        name,
        versions: Object.fromEntries(
            Object.entries(versions).map(([version, integrity]) => [
                version,
                { name, version, dist: { integrity, tarball: `${REGISTRY}/${name}/-/${version}.tgz` } },
            ]),
        ),
    };
}

/** The records of both packages as npm would have them for the example directory. */
function publishedRecords() {
    return {
        [GARDEN]: packument(GARDEN, {
            "1.0.0": exampleIntegrity("garden 1.0.0"),
            "1.1.0": exampleIntegrity("garden 1.1.0"),
            "1.2.0": exampleIntegrity("garden 1.2.0"),
        }),
        [ORCHARD]: packument(ORCHARD, { "2.0.0": exampleIntegrity("orchard 2.0.0") }),
    };
}

/**
 * A fetch that answers from `answers`, a map from package name to a packument, a Response or an
 * Error to throw. It records every request it is given.
 */
function fakeRegistry(answers) {
    const requests = [];
    const fetch = async (url, init = {}) => {
        requests.push({ url, accept: init.headers?.accept });
        const name = decodeURIComponent(url.slice(`${REGISTRY}/`.length));
        const answer = answers[name];
        if (answer instanceof Error) throw answer;
        if (answer instanceof Response) return answer;
        if (answer === undefined) return new Response("Not found", { status: 404 });
        return Response.json(answer);
    };
    return { fetch, requests };
}

async function check(answers) {
    const registry = fakeRegistry(answers);
    const result = await checkListedReleases({ directory: exampleDirectory(), registry: REGISTRY, fetch: registry.fetch });
    return { ...result, requests: registry.requests };
}

describe("checkListedReleases", () => {
    test("passes when the registry has every listed release with its integrity", async () => {
        const result = await check(publishedRecords());
        assert.deepEqual(result.problems, []);
        assert.equal(result.extensions, 2);
        assert.equal(result.releases, 3);
    });

    test("asks for each package's abbreviated record once, at the registry it is given", async () => {
        const { requests } = await check(publishedRecords());
        assert.deepEqual(
            requests.map((request) => request.url),
            [`${REGISTRY}/@example%2fetherpk-extension-garden`, `${REGISTRY}/@example%2fetherpk-extension-orchard`],
        );
        for (const request of requests) assert.match(request.accept, /^application\/vnd\.npm\.install-v1\+json/);
    });

    test("reports a listed version the registry does not have", async () => {
        const records = publishedRecords();
        delete records[GARDEN].versions["1.2.0"];
        const result = await check(records);
        assert.deepEqual(result.problems, [`${REGISTRY} has no version 1.2.0 of ${GARDEN}`]);
    });

    test("reports a listed integrity that differs from the registry's", async () => {
        const records = publishedRecords();
        records[ORCHARD].versions["2.0.0"].dist.integrity = exampleIntegrity("orchard 2.0.0, packed again");
        const result = await check(records);
        assert.deepEqual(result.problems, [
            `The registry lists ${ORCHARD}@2.0.0 with the integrity ${exampleIntegrity("orchard 2.0.0, packed again")}, but the listed integrity is ${exampleIntegrity("orchard 2.0.0")}`,
        ]);
    });

    test("reports a registry error for one package and still checks the others", async () => {
        const records = publishedRecords();
        records[GARDEN] = new Response("Service unavailable", { status: 503 });
        delete records[ORCHARD].versions["2.0.0"];
        const result = await check(records);
        assert.deepEqual(result.problems, [
            `${REGISTRY}/@example%2fetherpk-extension-garden answered 503 when asked for the record of ${GARDEN}`,
            `${REGISTRY} has no version 2.0.0 of ${ORCHARD}`,
        ]);
    });

    test("reports a package the registry does not know", async () => {
        const records = publishedRecords();
        delete records[ORCHARD];
        const result = await check(records);
        assert.deepEqual(result.problems, [`${REGISTRY}/@example%2fetherpk-extension-orchard answered 404 when asked for the record of ${ORCHARD}`]);
    });

    test("reports a request that fails, with its cause", async () => {
        const records = publishedRecords();
        records[GARDEN] = new TypeError("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND registry.example.com") });
        const result = await check(records);
        assert.deepEqual(result.problems, [
            `Could not fetch the record of ${GARDEN} from ${REGISTRY}/@example%2fetherpk-extension-garden: getaddrinfo ENOTFOUND registry.example.com`,
        ]);
    });

    test("reports an answer that is not JSON", async () => {
        const records = publishedRecords();
        records[ORCHARD] = new Response("<html>Sign in</html>", { status: 200 });
        const result = await check(records);
        assert.deepEqual(result.problems, [`${REGISTRY}/@example%2fetherpk-extension-orchard did not answer with JSON`]);
    });

    test("lists every problem, not only the first", async () => {
        const records = publishedRecords();
        delete records[GARDEN].versions["1.2.0"];
        records[GARDEN].versions["1.1.0"].dist.integrity = exampleIntegrity("garden 1.1.0, packed again");
        delete records[ORCHARD];
        const result = await check(records);
        assert.equal(result.problems.length, 3, result.problems.join("\n"));
    });

    test("refuses a directory with no list of extensions", async () => {
        const { fetch } = fakeRegistry({});
        await assert.rejects(checkListedReleases({ directory: { version: 1 }, registry: REGISTRY, fetch }), /^Error: directory\.json has no "extensions" list/);
    });
});
