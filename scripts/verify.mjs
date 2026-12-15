/**
 * The release check: proves that a listed release is the package on npm and that it was built from
 * its tagged source.
 *
 * 1. The registry's record of the package lists the entry's integrity for the version.
 * 2. The tarball the registry serves hashes to that integrity.
 * 3. The package's package.json names the entry's package, version, id and minClientVersion, and runs
 *    the extension in frames, on an EtherPK new enough to.
 * 4. The source at the release's tag, installed with lifecycle scripts off, built and packed with
 *    `npm pack`, gives the same files, byte for byte, as the published tarball.
 *
 * The fourth step is what makes review worth doing: the reviewer reads source, and the check shows
 * the published bundle came from that source.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { compareVersions, integrityOf, releaseKey } from "./lib.mjs";
import { DEFAULT_REGISTRY, fetchOrFail, fetchPackument, registryProblem } from "./registry.mjs";

/** Environment for every command the check runs, added to the caller's environment. */
const COMMAND_ENV = {
    // A missing or private repository fails at once instead of waiting for a password.
    GIT_TERMINAL_PROMPT: "0",
    // npm's update notice, funding notice and audit each make network requests the check does not need.
    npm_config_update_notifier: "false",
    npm_config_fund: "false",
    npm_config_audit: "false",
    // Corepack would otherwise ask before downloading the pnpm version a package names.
    COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
};

/** How many lines of a failed command's output to show. Build logs can be long. */
const FAILED_OUTPUT_LINES = 40;

/**
 * Runs a command and returns its standard output. Output is captured rather than shown, and the
 * last lines of it are put in the error when the command fails.
 */
export function runCommand(command, args, { cwd } = {}) {
    const result = spawnSync(command, args, {
        cwd,
        env: { ...process.env, ...COMMAND_ENV },
        encoding: "utf8",
        maxBuffer: 256 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
    });
    if (result.error) {
        if (result.error.code === "ENOENT") throw new Error(`${command} is not installed, or is not on the PATH`);
        throw result.error;
    }
    if (result.status !== 0) {
        const output = `${result.stdout}\n${result.stderr}`.trim().split("\n").slice(-FAILED_OUTPUT_LINES).join("\n");
        const how = result.status === null ? `was stopped by ${result.signal}` : `failed with exit code ${result.status}`;
        throw new Error(`\`${[command, ...args].join(" ")}\` ${how}${output ? `:\n${indent(output)}` : ""}`);
    }
    return result.stdout;
}

function indent(text) {
    return text
        .split("\n")
        .map((line) => `    ${line}`)
        .join("\n");
}

/** Unpacks a gzipped tarball into a new folder with the system `tar`. */
export function unpackTarball(tarball, destination, run = runCommand) {
    mkdirSync(destination, { recursive: true });
    run("tar", ["-xzf", tarball, "-C", destination]);
}

/**
 * The first EtherPK in which an extension runs in frames. Every listed release runs in frames, so it
 * names this version or a newer one as its minClientVersion: an older EtherPK cannot read its manifest.
 */
export const FIRST_CLIENT_WITH_FRAMES = "1.18.0";

/**
 * Checks the published package.json against the entry and the release. Returns every mismatch.
 */
export function checkManifest(packageJson, entry, release) {
    const problems = [];
    const show = (value) => (value === undefined ? "nothing" : JSON.stringify(value));
    if (packageJson?.name !== entry.package) {
        problems.push(`The published package.json has the name ${show(packageJson?.name)}, but the entry's package is ${show(entry.package)}`);
    }
    if (packageJson?.version !== release.version) {
        problems.push(`The published package.json has the version ${show(packageJson?.version)}, but the release is ${show(release.version)}`);
    }
    const manifest = packageJson?.etherpk;
    if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) {
        problems.push("The published package.json has no etherpk manifest");
        return problems;
    }
    if (manifest.id !== entry.id) {
        problems.push(`The published package.json has etherpk.id ${show(manifest.id)}, but the entry's id is ${show(entry.id)}`);
    }
    if (manifest.minClientVersion !== release.minClientVersion) {
        problems.push(
            `The published package.json has etherpk.minClientVersion ${show(manifest.minClientVersion)}, but the release lists ${show(release.minClientVersion)}`,
        );
    }
    if (manifest.isolation !== "frames") {
        problems.push(`The published package.json has etherpk.isolation ${show(manifest.isolation)}, but a listed extension must run in frames: "isolation": "frames"`);
    } else if (typeof manifest.minClientVersion === "string" && /^\d+\.\d+\.\d+$/.test(manifest.minClientVersion) && compareVersions(manifest.minClientVersion, FIRST_CLIENT_WITH_FRAMES) < 0) {
        problems.push(
            `The published package.json has etherpk.minClientVersion ${show(manifest.minClientVersion)}, but an extension that runs in frames needs EtherPK ${FIRST_CLIENT_WITH_FRAMES} or later`,
        );
    }
    return problems;
}

/**
 * The other files of a release a module imports: each specifier that starts with `./`, `../` or `/`,
 * in a static import, an `export … from`, or a dynamic `import()`. Read from the text, so a string
 * that happens to read like one is found too, and named in the problem for the reviewer to judge.
 */
export function importsOfOtherFiles(code) {
    const found = [];
    const pattern = /(?:\bfrom|\bimport)\s*\(?\s*(["'`])(\.{0,2}\/[^"'`\n]*)\1/g;
    for (const match of code.matchAll(pattern)) found.push(match[2]);
    return found;
}

/**
 * Checks a release's main module, unpacked under `packageDir`. EtherPK hands an extension in frames
 * its main module alone and runs it from a `blob:` address, where a relative import has nothing to
 * resolve against: a bundler's split files load in a test page and fail only in EtherPK.
 */
export function checkMainModule(packageDir, manifest) {
    const main = manifest?.main;
    const show = JSON.stringify;
    const path = typeof main === "string" ? resolve(packageDir, main) : null;
    const inside = path === null ? "" : relative(packageDir, path);
    if (path === null || inside === "" || inside.startsWith("..") || isAbsolute(inside)) {
        return [`The published package.json has etherpk.main ${show(main)}, which is not a file inside the package`];
    }
    if (!existsSync(path) || !statSync(path).isFile()) return [`The published package has no file at etherpk.main, ${main}`];
    return importsOfOtherFiles(readFileSync(path, "utf8")).map(
        (specifier) => `The main module ${inside.split(sep).join("/")} imports another file of the release, ${show(specifier)}. EtherPK runs an extension in frames from its main module alone: build it as one file`,
    );
}

/**
 * Rebuilds a release from its source and returns the path of the tarball `npm pack` made.
 *
 * The check fetches only the one commit, into an empty repository, because `git clone --branch`
 * takes a tag or a branch but not a commit id, and `source` may be any of the three.
 *
 * Dependencies are installed with lifecycle scripts off, so no dependency runs anything while it
 * installs. The package's own `build` script then runs, and `npm pack` runs the package's own
 * `prepack` script if it has one, as it did when the Publisher packed the release.
 */
export function rebuildFromSource({ repository, source, workDir, log = () => {}, run = runCommand }) {
    const sourceDir = join(workDir, "source");
    mkdirSync(sourceDir);

    log(`Fetching ${source} from ${repository}`);
    run("git", ["init", "--quiet"], { cwd: sourceDir });
    // "--" ends the options, so the repository and source are never read as options.
    run("git", ["fetch", "--quiet", "--depth", "1", "--", repository, source], { cwd: sourceDir });
    run("git", ["checkout", "--quiet", "--detach", "FETCH_HEAD"], { cwd: sourceDir });

    const packageJsonPath = join(sourceDir, "package.json");
    if (!existsSync(packageJsonPath)) throw new Error(`The source at ${source} has no package.json at the root of the repository`);
    const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf8"));

    let manager;
    if (existsSync(join(sourceDir, "pnpm-lock.yaml"))) {
        manager = "pnpm";
        log("Installing dependencies with pnpm, with lifecycle scripts off");
        run("pnpm", ["install", "--frozen-lockfile", "--ignore-scripts"], { cwd: sourceDir });
    } else if (existsSync(join(sourceDir, "package-lock.json"))) {
        manager = "npm";
        log("Installing dependencies with npm, with lifecycle scripts off");
        run("npm", ["ci", "--ignore-scripts"], { cwd: sourceDir });
    } else {
        throw new Error(
            `The source at ${source} has no lockfile. A release needs a committed pnpm-lock.yaml or package-lock.json, so the rebuild installs the same dependencies the release was built with`,
        );
    }

    if (typeof packageJson.scripts?.build === "string") {
        log(`Running the build script with ${manager}`);
        run(manager, ["run", "build"], { cwd: sourceDir });
    }

    const packDir = join(workDir, "rebuilt-tarball");
    mkdirSync(packDir);
    log("Packing with npm pack");
    run("npm", ["pack", "--pack-destination", packDir], { cwd: sourceDir });
    const tarballs = readdirSync(packDir).filter((name) => name.endsWith(".tgz"));
    if (tarballs.length !== 1) throw new Error(`npm pack made ${tarballs.length} tarballs, not one`);
    return join(packDir, tarballs[0]);
}

/**
 * Every file under a folder, as a Map from its path (with "/" separators) to its size and whether it
 * is a regular file. Symbolic links are listed, not followed.
 */
function listFiles(root) {
    const files = new Map();
    const walk = (folder) => {
        for (const dirent of readdirSync(folder, { withFileTypes: true })) {
            const path = join(folder, dirent.name);
            if (dirent.isDirectory()) {
                walk(path);
                continue;
            }
            const name = relative(root, path).split(sep).join("/");
            files.set(name, { path, regular: dirent.isFile(), size: dirent.isFile() ? statSync(path).size : 0 });
        }
    };
    walk(root);
    return files;
}

/**
 * Compares the unpacked published package with the unpacked rebuild. Both must hold the same paths,
 * every one a regular file, with the same bytes. Returns the number of files in the published
 * package and one line for each difference.
 */
export function compareTrees(publishedRoot, rebuiltRoot) {
    const published = listFiles(publishedRoot);
    const rebuilt = listFiles(rebuiltRoot);
    const paths = [...new Set([...published.keys(), ...rebuilt.keys()])].sort();
    const differences = [];
    for (const path of paths) {
        const a = published.get(path);
        const b = rebuilt.get(path);
        if (b === undefined) {
            differences.push(`${path} is only in the published package (${a.size} bytes)`);
        } else if (a === undefined) {
            differences.push(`${path} is only in the rebuild (${b.size} bytes)`);
        } else if (!a.regular || !b.regular) {
            differences.push(`${path} is not a regular file in the ${a.regular ? "rebuild" : "published package"}`);
        } else if (a.size !== b.size || !readFileSync(a.path).equals(readFileSync(b.path))) {
            differences.push(`${path} differs (published ${a.size} bytes, rebuilt ${b.size} bytes)`);
        }
    }
    return { files: published.size, differences };
}

/**
 * Runs the whole release check for one release of a valid entry. Returns
 * `{ ok, problems, files, key }`: `problems` lists everything that failed, and `files` is the number
 * of files compared.
 *
 * `registry` is the npm registry to ask, and `fetch` and `log` can be replaced in tests. With
 * `keepWorkDir`, the downloaded, rebuilt and unpacked files are kept for inspection.
 */
export async function verifyRelease({
    entry,
    release,
    registry = DEFAULT_REGISTRY,
    fetch: fetchImpl = globalThis.fetch,
    log = () => {},
    keepWorkDir = false,
}) {
    const problems = [];
    const result = (files = 0) => ({ ok: problems.length === 0, problems, files, key: releaseKey(release.integrity) });
    const workDir = mkdtempSync(join(tmpdir(), "etherpk-verify-"));
    const name = `${entry.package}@${release.version}`;

    try {
        // The registry's record of the package, which must list the version with its integrity.
        log(`Fetching the registry's record of ${entry.package}`);
        const packument = await fetchPackument({ registry, packageName: entry.package, fetch: fetchImpl });
        const registryMismatch = registryProblem({ packument, registry, packageName: entry.package, release });
        if (registryMismatch !== undefined) {
            problems.push(registryMismatch);
            return result();
        }
        const published = packument.versions[release.version];

        // The published tarball, which must hash to the listed integrity.
        const tarballUrl = published.dist?.tarball;
        if (typeof tarballUrl !== "string") {
            problems.push(`The registry gives no tarball address for ${name}`);
            return result();
        }
        log(`Downloading ${tarballUrl}`);
        const tarball = Buffer.from(await (await fetchOrFail(fetchImpl, tarballUrl, `the tarball of ${name}`)).arrayBuffer());
        const downloadedIntegrity = integrityOf(tarball);
        if (downloadedIntegrity !== release.integrity) {
            problems.push(`The tarball at ${tarballUrl} hashes to ${downloadedIntegrity}, but the entry lists ${release.integrity}`);
            return result();
        }
        const tarballPath = join(workDir, "published.tgz");
        writeFileSync(tarballPath, tarball);

        // The package's own package.json, checked before the slower rebuild.
        log("Checking the published package.json");
        const manifestDir = join(workDir, "published-manifest");
        unpackTarball(tarballPath, manifestDir);
        const packageJsonPath = join(manifestDir, "package", "package.json");
        if (!existsSync(packageJsonPath)) {
            problems.push("The published tarball has no package/package.json");
            return result();
        }
        const publishedPackageJson = JSON.parse(readFileSync(packageJsonPath, "utf8"));
        problems.push(...checkManifest(publishedPackageJson, entry, release));
        problems.push(...checkMainModule(join(manifestDir, "package"), publishedPackageJson.etherpk));

        // The rebuild from source.
        const rebuiltTarball = rebuildFromSource({ repository: entry.repository, source: release.source, workDir, log });

        // The build ran the package's own code, which could write anywhere in the work folder. So
        // the published files are unpacked again only now, from the bytes held in memory whose hash
        // was checked, into a folder that did not exist while the build ran.
        log("Comparing the published package with the rebuild");
        const comparedTarball = join(workDir, "published-compared.tgz");
        writeFileSync(comparedTarball, tarball);
        const publishedDir = join(workDir, "published");
        const rebuiltDir = join(workDir, "rebuilt");
        unpackTarball(comparedTarball, publishedDir);
        unpackTarball(rebuiltTarball, rebuiltDir);
        const comparison = compareTrees(publishedDir, rebuiltDir);
        problems.push(...comparison.differences);
        return result(comparison.files);
    } catch (error) {
        problems.push(error.message);
        return result();
    } finally {
        if (keepWorkDir) log(`Kept the working files in ${workDir}`);
        else rmSync(workDir, { recursive: true, force: true });
    }
}
