/**
 * The release check's reading of a published package.json (`checkManifest`): every listed release
 * runs in frames, on an EtherPK new enough to.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkManifest, FIRST_CLIENT_WITH_FRAMES } from "../scripts/verify.mjs";

const entry = { id: "garden", package: "@example/etherpk-extension-garden" };
const release = { version: "1.0.0", minClientVersion: FIRST_CLIENT_WITH_FRAMES };

function packageJson(etherpk) {
    return { name: entry.package, version: "1.0.0", etherpk: { id: "garden", minClientVersion: FIRST_CLIENT_WITH_FRAMES, isolation: "frames", ...etherpk } };
}

test("a release that runs in frames, on an EtherPK new enough, passes", () => {
    assert.deepEqual(checkManifest(packageJson({}), entry, release), []);
});

test("a release that runs in the page, or names no isolation, fails", () => {
    for (const isolation of [undefined, "page", "shadow"]) {
        const problems = checkManifest(packageJson({ isolation }), entry, release);
        assert.equal(problems.length, 1);
        assert.match(problems[0], /a listed extension must run in frames: "isolation": "frames"$/);
    }
});

test("a release in frames that names an EtherPK too old to run frames fails", () => {
    const problems = checkManifest(packageJson({ minClientVersion: "0.14.0" }), entry, { ...release, minClientVersion: "0.14.0" });
    assert.deepEqual(problems, [`The published package.json has etherpk.minClientVersion "0.14.0", but an extension that runs in frames needs EtherPK ${FIRST_CLIENT_WITH_FRAMES} or later`]);
});
