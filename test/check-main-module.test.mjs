/**
 * The release check's reading of a release's main module (`checkMainModule`): EtherPK hands an
 * extension in frames its main module alone, so the module is one file that imports no other.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkMainModule, importsOfOtherFiles } from "../scripts/verify.mjs";

test("a module that imports nothing, or only names a word like import in its text, imports no file", () => {
    assert.deepEqual(importsOfOtherFiles(`export function activate(context) { context.notify("Import done") }`), []);
    assert.deepEqual(importsOfOtherFiles(`const important = 1; export const imports = []`), []);
});

test("each way a module can import another file is found", () => {
    const code = [
        `import { a } from "./chunk-a.js";`,
        `import'./side-effect.js';`,
        `export * from "../shared.js"`,
        `const later = () => import("./later.js")`,
        "const tick = await import(`/root.js`)",
    ].join("\n");
    assert.deepEqual(importsOfOtherFiles(code), ["./chunk-a.js", "./side-effect.js", "../shared.js", "./later.js", "/root.js"]);
});

test("a bare package name or a full address is not another file of the release", () => {
    // Neither loads in a frame either, but each fails with the browser's own message at once; the
    // check is for a bundler's split files, which pass every other test and fail only in EtherPK.
    assert.deepEqual(importsOfOtherFiles(`import x from "lodash"; import("https://example.com/x.js")`), []);
});

function packageWith(main, files) {
    const root = mkdtempSync(join(tmpdir(), "main-module-"));
    for (const [name, text] of Object.entries(files)) {
        mkdirSync(join(root, "package", name, ".."), { recursive: true });
        writeFileSync(join(root, "package", name), text);
    }
    return { root, manifest: { main } };
}

test("a release whose main module is one file passes", () => {
    const { root, manifest } = packageWith("./dist/main.js", { "dist/main.js": "export function activate() {}" });
    try {
        assert.deepEqual(checkMainModule(join(root, "package"), manifest), []);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("a release whose main module imports another file fails, naming the file", () => {
    const { root, manifest } = packageWith("dist/main.js", { "dist/main.js": `import "./chunk-1.js"; export function activate() {}`, "dist/chunk-1.js": "" });
    try {
        assert.deepEqual(checkMainModule(join(root, "package"), manifest), [
            `The main module dist/main.js imports another file of the release, "./chunk-1.js". EtherPK runs an extension in frames from its main module alone: build it as one file`,
        ]);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("a release with no file where its main module should be fails", () => {
    const { root, manifest } = packageWith("./dist/main.js", { "dist/other.js": "" });
    try {
        assert.deepEqual(checkMainModule(join(root, "package"), manifest), ["The published package has no file at etherpk.main, ./dist/main.js"]);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("a main module outside the package fails", () => {
    const { root } = packageWith("x", { "dist/main.js": "" });
    try {
        assert.deepEqual(checkMainModule(join(root, "package"), { main: "../../outside.js" }), ['The published package.json has etherpk.main "../../outside.js", which is not a file inside the package']);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
