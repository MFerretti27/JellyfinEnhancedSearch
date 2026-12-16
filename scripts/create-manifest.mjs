import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const GUID = '8e50e629-69b9-4cd0-9917-6716e0d78ca5';

export function parseTag(tag) {
    const match = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(tag);
    if (!match || match[0] !== tag || match.slice(1).some(value => Number(value) > 65534)) {
        throw new Error('Use a vMAJOR.MINOR.PATCH tag with numeric components from 0 to 65534.');
    }
    return match.slice(1).map(Number);
}

function compareTags(first, second) {
    const left = parseTag(first);
    const right = parseTag(second);
    for (let index = 0; index < 3; index++) {
        if (left[index] !== right[index]) return left[index] - right[index];
    }
    return 0;
}

export function nextTag(tags, requested = '') {
    const valid = tags.filter(tag => /^v\d+\.\d+\.\d+$/.test(tag));
    valid.forEach(parseTag);
    const latest = valid.sort(compareTags).at(-1);
    if (requested.trim()) {
        const tag = requested.trim().startsWith('v') ? requested.trim() : `v${requested.trim()}`;
        parseTag(tag);
        if (latest && compareTags(tag, latest) <= 0) {
            throw new Error(`Choose a version newer than ${latest}.`);
        }
        return tag;
    }
    if (!latest) return 'v1.1.0';
    const parts = parseTag(latest);
    for (let index = 2; index >= 0; index--) {
        if (parts[index] < 65534) {
            parts[index]++;
            return `v${parts.join('.')}`;
        }
        parts[index] = 0;
    }
    throw new Error('No higher supported release version is available.');
}

export function createManifest({ repository, tag, archiveName, archiveBytes, projectXml, history = [], now = new Date() }) {
    const version = parseTag(tag).join('.');
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(repository)) throw new Error('Use a GitHub owner/repository.');
    if (archiveName !== `JellyfinEnhancedSearch_${version}.zip` || !archiveBytes.length) throw new Error('Archive must match the release version and be nonempty.');
    const controller = /<PackageReference\s+Include="Jellyfin.Controller"\s+Version="(\d+\.\d+\.\d+)"/.exec(projectXml)?.[1];
    const model = /<PackageReference\s+Include="Jellyfin.Model"\s+Version="(\d+\.\d+\.\d+)"/.exec(projectXml)?.[1];
    if (!controller || controller !== model) throw new Error('Jellyfin dependency versions must be pinned and match.');
    const base = `https://github.com/${repository}/releases`;
    const historicalBases = repository.toLowerCase() === 'mferretti27/jellyfinenhancedsearch'
        ? [base, 'https://github.com/MFerretti27/JellyDiscover/releases']
        : [base];
    const previous = history.map(({ tag: oldTag, manifest }) => {
        const oldVersion = parseTag(oldTag).join('.');
        const plugin = Array.isArray(manifest) && manifest.find(entry => entry.guid === GUID);
        const entry = plugin?.versions?.find(item => item.version === `${oldVersion}.0`);
        if (compareTags(oldTag, tag) >= 0 || !entry ||
            !historicalBases.some(oldBase => [`JellyDiscover_${oldVersion}.zip`, `JellyfinEnhancedSearch_${oldVersion}.zip`]
                .some(name => entry.sourceUrl === `${oldBase}/download/${oldTag}/${name}`)) ||
            !/^[a-f0-9]{32}$/i.test(entry.checksum) || !entry.targetAbi ||
            !Number.isFinite(Date.parse(entry.timestamp))) {
            throw new Error(`Invalid published manifest history for ${oldTag}.`);
        }
        return { ...entry, sourceUrl: entry.sourceUrl.replace('https://github.com/MFerretti27/JellyDiscover/releases/', `${base}/`) };
    });
    if (new Set(history.map(entry => entry.tag)).size !== history.length) throw new Error('Duplicate release history.');
    const versions = [{
        version: `${version}.0`,
        changelog: `Jellyfin Enhanced Search ${version}. [Release notes and installation instructions](${base}/tag/${tag}).`,
        targetAbi: `${controller}.0`,
        sourceUrl: `${base}/download/${tag}/${archiveName}`,
        checksum: createHash('md5').update(archiveBytes).digest('hex'),
        timestamp: now.toISOString()
    }, ...previous];
    versions.sort((left, right) => compareTags(`v${right.version.slice(0, -2)}`, `v${left.version.slice(0, -2)}`));
    return [{
        guid: GUID,
        name: 'Jellyfin Enhanced Search',
        overview: 'Enhanced media search by title, genre, tag, actor and director.',
        description: `Adds configurable search filters and grouped results to Jellyfin Web. The plugin automatically injects the web client. Report issues or recommend improvements on <a href="https://github.com/${repository}/issues">GitHub</a>. Other recommended plugins: <a href="https://github.com/MFerretti27/StudioHubs">StudioHubs</a>, <a href="https://github.com/MFerretti27/DailySpotlight">DailySpotlight</a>, and <a href="https://github.com/MFerretti27/HomeFusion">HomeFusion</a>.`,
        owner: repository.split('/')[0],
        category: 'General',
        versions
    }];
}

export function publishedHistory(repository, runGh = args => execFileSync('gh', args, { encoding: 'utf8' })) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(repository)) throw new Error('Use a GitHub owner/repository.');
    const pages = JSON.parse(runGh(['api', '--paginate', '--slurp', `repos/${repository}/releases?per_page=100`]));
    return pages.flat().filter(release => !release.draft && !release.prerelease).map(release => ({
        tag: release.tag_name,
        manifest: JSON.parse(runGh(['release', 'download', release.tag_name, '--repo', repository,
            '--pattern', 'manifest.json', '--output', '-']))
    }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const [repository, tag, archive, output, historyFlag] = process.argv.slice(2);
    if (!repository || !tag || !archive || !output || (historyFlag && historyFlag !== '--published-history')) {
        throw new Error('Usage: node scripts/create-manifest.mjs OWNER/REPO vX.Y.Z ARCHIVE OUTPUT [--published-history]');
    }
    const manifest = createManifest({
        repository, tag, archiveName: basename(archive), archiveBytes: readFileSync(archive),
        projectXml: readFileSync(new URL('../server/JellyfinEnhancedSearch/JellyfinEnhancedSearch.csproj', import.meta.url), 'utf8'),
        history: historyFlag ? publishedHistory(repository) : []
    });
    writeFileSync(output, `${JSON.stringify(manifest, null, 2)}\n`);
}
