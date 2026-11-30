/**
 * Reading the npm registry: a package's record, and whether it lists a release with the release's
 * integrity. The release check (verify.mjs) and the registry check (check-registry.mjs) both use it.
 *
 * Requests go through `fetch`, Node's own unless a test gives another, so the scripts still need no
 * dependencies.
 */
import { packumentUrl } from "./lib.mjs";

export const DEFAULT_REGISTRY = "https://registry.npmjs.org";

/** npm's abbreviated record is enough: it has each version's dist.integrity and dist.tarball. */
const PACKUMENT_ACCEPT = "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8";

/** Fetches a URL, and throws an Error that names it and `what` when the request fails or is refused. */
export async function fetchOrFail(fetchImpl, url, what, headers = {}) {
    let response;
    try {
        response = await fetchImpl(url, { headers });
    } catch (error) {
        throw new Error(`Could not fetch ${what} from ${url}: ${error.cause?.message ?? error.message}`);
    }
    if (!response.ok) throw new Error(`${url} answered ${response.status} when asked for ${what}`);
    return response;
}

/** The registry's record of a package (its "packument"). Throws when the registry can't give it. */
export async function fetchPackument({ registry, packageName, fetch: fetchImpl }) {
    const url = packumentUrl(registry, packageName);
    const response = await fetchOrFail(fetchImpl, url, `the record of ${packageName}`, { accept: PACKUMENT_ACCEPT });
    try {
        return await response.json();
    } catch {
        throw new Error(`${url} did not answer with JSON`);
    }
}

/**
 * Compares a release with the registry's record of its package. Returns the problem, or undefined
 * when the registry lists the release's version with the release's integrity.
 */
export function registryProblem({ packument, registry, packageName, release }) {
    const published = packument?.versions?.[release.version];
    if (published === undefined) return `${registry} has no version ${release.version} of ${packageName}`;
    if (published.dist?.integrity !== release.integrity) {
        return `The registry lists ${packageName}@${release.version} with the integrity ${published.dist?.integrity ?? "(none)"}, but the listed integrity is ${release.integrity}`;
    }
    return undefined;
}

/**
 * The registry check: every release a directory lists is on the registry with its listed integrity.
 * `directory` is the value of directory.json. Each package's record is fetched once.
 *
 * Returns `{ problems, extensions, releases }`. `problems` lists every release the registry doesn't
 * have or has with another integrity, and every package whose record couldn't be read, in the
 * directory's order. A failure for one package doesn't stop the others being checked.
 */
export async function checkListedReleases({ directory, registry = DEFAULT_REGISTRY, fetch: fetchImpl = globalThis.fetch }) {
    const extensions = directory?.extensions;
    if (!Array.isArray(extensions)) throw new Error('directory.json has no "extensions" list');
    extensions.forEach((extension, index) => {
        if (typeof extension?.package !== "string" || !Array.isArray(extension.releases)) {
            throw new Error(`directory.json: extensions[${index}] has no "package" or no "releases" list`);
        }
    });

    const problemsByExtension = await Promise.all(
        extensions.map(async ({ package: packageName, releases }) => {
            let packument;
            try {
                packument = await fetchPackument({ registry, packageName, fetch: fetchImpl });
            } catch (error) {
                return [error.message];
            }
            return releases.map((release) => registryProblem({ packument, registry, packageName, release })).filter((problem) => problem !== undefined);
        }),
    );
    return {
        problems: problemsByExtension.flat(),
        extensions: extensions.length,
        releases: extensions.reduce((total, extension) => total + extension.releases.length, 0),
    };
}
