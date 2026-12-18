"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createHash } = require("node:crypto");

const tooling = import("../scripts/create-manifest.mjs");
const projectXml = readFileSync("server/JellyfinEnhancedSearch/JellyfinEnhancedSearch.csproj", "utf8");
const options = {
    repository: "MFerretti27/JellyfinEnhancedSearch", tag: "v1.1.0",
    archiveName: "JellyfinEnhancedSearch_1.1.0.zip", archiveBytes: Buffer.from("test archive"),
    projectXml, now: new Date("2026-12-08T00:00:00Z")
};

test("release versions are validated and manual releases auto-increment", async () => {
    const { parseTag, nextTag } = await tooling;
    assert.deepEqual(parseTag("v1.2.3"), [1, 2, 3]);
    for (const tag of ["v01.2.3", "1.2.3", "v1.2.3-beta", "v65535.0.0", "v1.2.3\n"]) {
        assert.throws(() => parseTag(tag), /tag/);
    }
    assert.equal(nextTag([]), "v1.1.0");
    assert.equal(nextTag(["v1.1.9", "v1.1.10"]), "v1.1.11");
    assert.equal(nextTag(["v1.1.10"], "2.0.0"), "v2.0.0");
    assert.equal(nextTag(["v1.1.65534"]), "v1.2.0");
    assert.throws(() => nextTag(["v1.1.0"], "1.0.0"), /newer/);
    assert.throws(() => nextTag(["v65534.65534.65534"]), /higher/);
});

test("manifest contains matching GUID, version, ABI, download URL and archive checksum", async () => {
    const { createManifest } = await tooling;
    const [plugin] = createManifest(options);
    assert.equal(plugin.guid, "8e50e629-69b9-4cd0-9917-6716e0d78ca5");
    assert.equal(plugin.name, "Jellyfin Enhanced Search");
    assert.match(plugin.description, /automatically injects/);
    assert.match(plugin.description, /Report issues or recommend improvements at https:\/\/github\.com\/MFerretti27\/JellyfinEnhancedSearch\/issues\./);
    assert.doesNotMatch(plugin.description, /<a\b/);
    assert.equal(plugin.imageUrl, "https://raw.githubusercontent.com/MFerretti27/JellyfinEnhancedSearch/main/assets/jellyfinenhancedsearch.svg");
    assert.deepEqual(plugin.versions[0], {
        version: "1.1.0.0",
        changelog: "Jellyfin Enhanced Search 1.1.0. [Release notes and installation instructions](https://github.com/MFerretti27/JellyfinEnhancedSearch/releases/tag/v1.1.0).",
        targetAbi: "12.4.0.0",
        sourceUrl: "https://github.com/MFerretti27/JellyfinEnhancedSearch/releases/download/v1.1.0/JellyfinEnhancedSearch_1.1.0.zip",
        checksum: createHash("md5").update(options.archiveBytes).digest("hex"),
        timestamp: options.now.toISOString()
    });
    for (const override of [{ repository: "../invalid" }, { archiveName: "wrong.zip" },
        { archiveBytes: Buffer.alloc(0) }, { projectXml: projectXml.replace('Include="Jellyfin.Model" Version="12.4.0"', 'Include="Jellyfin.Model" Version="12.3.0"') }]) {
        assert.throws(() => createManifest({ ...options, ...override }));
    }
});

test("repository manifest preserves validated published version history", async () => {
    const { createManifest } = await tooling;
    const previous = createManifest(options);
    const history = [{ tag: options.tag, manifest: previous }];
    const updated = { ...options, tag: "v1.2.0", archiveName: "JellyfinEnhancedSearch_1.2.0.zip", history };
    const [plugin] = createManifest(updated);
    assert.deepEqual(plugin.versions.map(item => item.version), ["1.2.0.0", "1.1.0.0"]);
    assert.deepEqual(plugin.versions[1], previous[0].versions[0]);
    const legacy = structuredClone(previous);
    legacy[0].versions[0].sourceUrl = `https://github.com/${options.repository}/releases/download/v1.1.0/JellyDiscover_1.1.0.zip`;
    assert.deepEqual(createManifest({ ...updated, history: [{ tag: options.tag, manifest: legacy }] })[0].versions[1], legacy[0].versions[0]);
    legacy[0].versions[0].sourceUrl = "https://github.com/MFerretti27/JellyDiscover/releases/download/v1.1.0/JellyDiscover_1.1.0.zip";
    assert.equal(createManifest({ ...updated, history: [{ tag: options.tag, manifest: legacy }] })[0].versions[1].sourceUrl,
        `https://github.com/${options.repository}/releases/download/v1.1.0/JellyDiscover_1.1.0.zip`);
    assert.throws(() => createManifest({ ...updated, repository: "someone/other", history: [{ tag: options.tag, manifest: legacy }] }), /Invalid/);
    legacy[0].versions[0].sourceUrl = `https://github.com/${options.repository}/releases/download/v1.1.0/unexpected.zip`;
    assert.throws(() => createManifest({ ...updated, history: [{ tag: options.tag, manifest: legacy }] }), /Invalid/);
    assert.throws(() => createManifest({ ...options, history }), /Invalid/);
    assert.throws(() => createManifest({ ...updated, history: [...history, ...history] }), /Duplicate/);
    assert.throws(() => createManifest({ ...updated, history: [{ tag: options.tag, manifest: [] }] }), /Invalid/);
});

test("published history ignores draft and preview releases and reads release manifests", async () => {
    const { publishedHistory, createManifest } = await tooling;
    const calls = [];
    const history = publishedHistory(options.repository, args => {
        calls.push(args);
        return args[0] === "api" ? JSON.stringify([[
            { tag_name: "v1.1.0", draft: false, prerelease: false },
            { tag_name: "v1.2.0", draft: true, prerelease: false },
            { tag_name: "v2.0.0-preview", draft: false, prerelease: true }
        ]]) : JSON.stringify(createManifest(options));
    });
    assert.equal(history.length, 1);
    assert.equal(calls.length, 2);
    assert.ok(calls[0].includes("--paginate"));
    assert.throws(() => publishedHistory("../bad", () => assert.fail()), /repository/);
});
