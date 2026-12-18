"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const path = require("node:path");
const vm = require("node:vm");
const { resolveFilters, MovieSearch, AndMovieSearch } = require("../web/jellyfinenhancedsearch.js");

test("fixture serves relationship-filtered media", async t => {
    const child = spawn(process.execPath, [path.join(__dirname, "fixtures/server.js")], {
        stdio: ["ignore", "pipe", "inherit"]
    });
    t.after(async () => {
        if (child.exitCode === null && child.signalCode === null) {
            child.kill();
            await once(child, "exit");
        }
    });
    const [chunk] = await Promise.race([
        once(child.stdout, "data"),
        once(child, "exit").then(() => { throw new Error("Fixture exited before starting"); })
    ]);
    const base = chunk.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    assert.ok(base, "fixture should announce its address");

    async function get(pathname, params = {}) {
        const url = new URL(`/jellyfin/${pathname}`, base);
        url.searchParams.set("UserId", "fixture-user");
        for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
        return fetch(url, { headers: { "X-Emby-Token": "fixture-token" } });
    }
    async function request(pathname, params) {
        const response = await get(pathname, params);
        assert.equal(response.status, 200);
        return response.json();
    }
    const ids = result => result.Items.map(item => item.Id).sort();

    await t.test("dashboard saves a 204 response through Jellyfin-style ajax and reloads settings", async () => {
        const html = await (await fetch(`${base}/settings`)).text();
        const start = html.indexOf("async function request(method, body, signal)");
        const end = html.indexOf("function announceOrder(row)", start);
        assert.ok(start >= 0 && end > start);
        const calls = [];
        const client = {
            getCurrentUserId: () => "fixture-user",
            accessToken: () => "fixture-token",
            getUrl: pathname => `${base}/jellyfin/${pathname}`,
            ajax: async options => {
                calls.push(options);
                const response = await fetch(options.url, {
                    method: options.type, body: options.data, signal: options.signal,
                    headers: { ...options.headers, "Content-Type": options.contentType, "X-Emby-Token": "fixture-token" }
                });
                if (!response.ok) throw response;
                return options.dataType === "json" ? response.json() : response.text();
            }
        };
        const requestSettings = vm.runInNewContext(`(${html.slice(start, end).trim()})`, { window: { ApiClient: client } });
        const signal = new AbortController().signal;
        const settings = { Enabled: true, VisibleFilters: ["Actor", "Title"], AllowMultipleSelection: false, MatchMode: "OR", DefaultSelection: "Actor", DefaultMediaType: "Movies" };
        await requestSettings("PUT", settings, signal);
        assert.equal(calls[0].dataType, "text");
        assert.notEqual(calls[0].headers.Accept, "application/json");
        assert.deepEqual(await requestSettings("GET", undefined, signal), settings);
        assert.equal(calls[1].dataType, "json");
        client.ajax = async () => { throw new Error("permission denied"); };
        await assert.rejects(requestSettings("PUT", settings, signal), /permission denied/);
    });

    await t.test("artist and album lists use OR within a filter and AND across filters", async () => {
        assert.deepEqual(ids(await request("Items", { ArtistIds: "artist-1" })), ["album-1", "track-1"]);
        assert.deepEqual(ids(await request("Items", { ArtistIds: "artist-1,artist-2" })),
            ["album-1", "album-2", "track-1", "track-2"]);
        assert.deepEqual(ids(await request("Items", { AlbumIds: "album-1" })), ["track-1"]);
        assert.deepEqual(ids(await request("Items", { AlbumIds: "album-1,album-2" })), ["track-1", "track-2"]);
        assert.deepEqual(ids(await request("Items", { ArtistIds: "artist-1,artist-2", AlbumIds: "album-2" })), ["track-2"]);
        assert.deepEqual(ids(await request("Items", { ArtistIds: "missing" })), []);
        const page = await request("Items", { ArtistIds: "artist-1,artist-2", Limit: "1", StartIndex: "1" });
        assert.equal(page.TotalRecordCount, 4);
        assert.equal(page.Items.length, 1);
    });

    await t.test("ParentId selects one parent and rejects invalid values", async () => {
        assert.deepEqual(ids(await request("Items", { ParentId: "collection-1" })), ["alien", "blade"]);
        assert.deepEqual(ids(await request("Items", { ParentId: "collection-2" })), ["blade"]);
        assert.deepEqual(ids(await request("Items", { ParentId: "missing" })), []);
        assert.deepEqual(ids(await request("Items", { ParentId: "album-1", AlbumIds: "album-1" })), ["track-1"]);
        for (const value of ["", " ", "collection-1,collection-2", "collection-1,"]) {
            assert.equal((await get("Items", { ParentId: value })).status, 400);
        }
        assert.equal((await get("Items?ParentId=collection-1&ParentId=collection-2")).status, 400);
    });

    await t.test("client searches return only related results", async () => {
        for (const [mode, term, expected] of [
            ["Artist", "Bowie", ["album-1", "track-1"]],
            ["Album", "Heroes", ["track-1"]],
            ["Writer", "Dan", ["alien"]],
            ["Collection", "Collection", ["alien", "blade"]]
        ]) {
            const filters = await resolveFilters(request, mode, term);
            assert.ok(filters.length);
            const search = new MovieSearch(request, filters);
            const found = [];
            while (search.hasMore) found.push(...await search.next());
            assert.deepEqual(found.map(item => item.Id).sort(), expected);
        }
    });

    await t.test("media type selection scopes grouped and ungrouped fixture searches", async () => {
        const typeList = async (filters, category) => {
            const search = new MovieSearch(request, filters, undefined, category);
            const found = [];
            while (search.hasMore) found.push(...await search.next());
            return [...new Set(found.map(item => item.Type))].sort();
        };
        assert.deepEqual(await typeList([{ SearchTerm: "Mixed" }], "TV shows"),
            ["Episode", "Season", "Series"]);
        assert.deepEqual(await typeList([{ Genres: "Mixed" }], "Music"),
            ["Audio", "MusicAlbum", "MusicArtist", "MusicVideo"]);
        assert.deepEqual(await typeList([{ Tags: "Mixed" }], "Other"),
            ["BoxSet", "LiveTvChannel", "Photo", "PhotoAlbum", "Playlist", "Video"]);
        assert.deepEqual(await typeList([{ SearchTerm: "Mixed" }], "Books"), ["Book"]);
        assert.deepEqual(await typeList([{ SearchTerm: "Mixed" }], "Audiobooks"), ["AudioBook"]);
        assert.deepEqual(await typeList([{ SearchTerm: "Mixed" }], "Movies"), []);
    });

    await t.test("Writer combines with title in AND searches", async () => {
        const writer = await resolveFilters(request, "Writer", "Dan");
        const search = new AndMovieSearch(request, [[{ SearchTerm: "Alien" }], writer]);
        const found = [];
        while (search.hasMore) found.push(...await search.next());
        assert.deepEqual(found.map(item => item.Id), ["alien"]);
    });

    await t.test("collection search intersects library scope with collection membership", async () => {
        for (const [library, expected] of [["library-1", ["alien"]], ["library-2", ["blade"]], ["missing", []]]) {
            const filters = await resolveFilters(request, "Collection", "Space Collection", library);
            const search = new MovieSearch(request, filters, library);
            const found = [];
            while (search.hasMore) found.push(...await search.next());
            assert.deepEqual(found.map(item => item.Id), expected);
        }
    });
});
