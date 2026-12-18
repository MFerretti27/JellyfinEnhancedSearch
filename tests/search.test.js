"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { MODES, MEDIA_TYPES, resolveFilters, resolveSelections, resolveSelectionGroups, resolveMatchedEntities, resolveMatchedMetadata, resolveMatchedMetadataEntities, groupMatchedMedia, MatchedMediaGroups, matchedResultsStatus, mapConcurrent, SectionPages, MovieSearch, AndMovieSearch, searchMatchedEntities, createRequest, splitValues, validateSettings, loadSettings, selectionBehavior, initialSelection, groupMedia, mediaCardShape, cardYearText } = require("../web/jellyfinenhancedsearch.js");

const movie = id => ({ Id: String(id), Name: `Movie ${id}`, Type: "Movie" });
const page = (items, total = items.length) => ({ Items: items, TotalRecordCount: total });

test("matched results status uses clear singular and plural labels", () => {
    assert.equal(matchedResultsStatus(1, 1, "Writer", "Dan"),
        'Showing 1 media item for 1 writer matching "Dan".');
    assert.equal(matchedResultsStatus(5, 2, "Actor", "Sam"),
        'Showing 5 media items for 2 actors matching "Sam".');
    assert.equal(matchedResultsStatus(1, 2, "Genre", "Action"),
        'Showing 1 media item for 2 genres matching "Action".');
});

test("media sections group by type in stable order and preserve item order", () => {
    const items = ["Episode", "Book", "Movie", "MusicAlbum", "Series", "Movie", "Photo", "AudioBook"]
        .map((Type, index) => ({ Id: String(index), Type }));
    const groups = groupMedia(items);
    assert.deepEqual(groups.map(group => group.label),
        ["Movies", "TV Shows", "Books", "Albums", "Episodes", "Audiobooks", "Photos"]);
    assert.deepEqual(groups[0].items, [items[2], items[5]]);
    assert.equal(groups.flatMap(group => group.items).length, items.length);
    assert.deepEqual(groupMedia([]), []);
    assert.deepEqual(groupMedia([{ Type: "NewMediaType", Id: "new" }]),
        [{ type: "NewMediaType", label: "NewMediaType", items: [{ Type: "NewMediaType", Id: "new" }] }]);
    assert.throws(() => groupMedia([{}]), /without a type/);
});

test("matched entities sort by total media count and group under each media type", () => {
    const groups = groupMatchedMedia([
        { id: "small", name: "Josh Hutcherson", items: [movie(1), movie(2)] },
        { id: "large", name: "Josh Brolin", items: [
            movie(3), { Id: "show-1", Type: "Series" }, { Id: "show-2", Type: "Series" }
        ] },
        { id: "empty", name: "No Results", items: [] }
    ]);
    assert.deepEqual(groups.map(group => group.label), ["Movies", "TV Shows"]);
    assert.deepEqual(groups[0].matches.map(match => [match.name, match.count]),
        [["Josh Brolin", 1], ["Josh Hutcherson", 2]]);
    assert.deepEqual(groups[0].matches[0].items, [movie(3)]);
    assert.deepEqual(groups[1].matches.map(match => match.name), ["Josh Brolin"]);
    assert.equal(groups[1].matches[0].count, 2);
});

test("incremental matched groups preserve ranking, counts, and section limits across pages", () => {
    for (const rankByCount of [true, false]) {
        const groups = new MatchedMediaGroups(rankByCount);
        const accumulated = new Map();
        const first = { id: "first", name: "Zed", imageTag: "portrait" };
        const second = { id: "second", name: "Amy" };
        const pages = [
            [first, [movie(1), { Id: "show", Type: "Series" }]],
            [second, Array.from({ length: 105 }, (_, index) => movie(index + 2))],
            [first, Array.from({ length: 106 }, (_, index) => movie(index + 200))],
            [first, [{ Id: "song", Type: "Audio" }]]
        ];
        for (const [entity, items] of pages) {
            if (!accumulated.has(entity.id)) accumulated.set(entity.id, { ...entity, items: [] });
            accumulated.get(entity.id).items.push(...items);
            const changed = groups.add(entity, items);
            if (entity === first && items[0].Type === "Audio") {
                assert.deepEqual([...changed].map(group => group.type).sort(),
                    rankByCount ? ["Audio", "Movie", "Series"] : ["Audio"]);
            }
            for (const expected of groupMatchedMedia([...accumulated.values()], rankByCount)) {
                const actual = groups.groups.get(expected.type);
                assert.equal(actual.total, expected.matches.reduce((sum, match) => sum + match.count, 0));
                for (const limit of [1, 100, 200, 500]) {
                    const expectedEntries = expected.matches.flatMap(match =>
                        match.items.map(item => [match.id, match.count, item.Id])).slice(0, limit);
                    const actualEntries = groups.visible(actual, limit).flatMap(({ match, items }) =>
                        items.map(item => [match.id, match.count, item.Id]));
                    assert.deepEqual(actualEntries, expectedEntries);
                }
            }
        }
        assert.equal(groups.groups.get("Series").matches[0].imageTag, "portrait");
    }
});

test("concurrent searches preserve result order and respect the worker limit", async () => {
    let active = 0;
    let peak = 0;
    const results = await mapConcurrent([1, 2, 3, 4, 5], 2, async value => {
        active++;
        peak = Math.max(peak, active);
        await new Promise(resolve => setTimeout(resolve, 5));
        active--;
        return value * 2;
    });
    assert.deepEqual(results, [2, 4, 6, 8, 10]);
    assert.equal(peak, 2);
    await assert.rejects(mapConcurrent([1], 0, async value => value), /positive integer/);
});

test("matched Genre and Tag subsections are alphabetically ordered without counts", async () => {
    const genres = await resolveMatchedMetadata(async path => {
        assert.equal(path, "Items/Filters2");
        return { Genres: [
            { Name: "Anime", Id: "anime" },
            { Name: "Action", Id: "action" },
            { Name: "Adventure", Id: "adventure" }
        ] };
    }, "Genre", "A");
    const groups = groupMatchedMedia([
        { id: genres[0], name: genres[0], items: [movie(1)] },
        { id: genres[1], name: genres[1], items: [movie(2), movie(3)] },
        { id: genres[2], name: genres[2], items: [movie(4)] }
    ], false);
    assert.deepEqual(groups[0].matches.map(match => match.name), ["Action", "Adventure", "Anime"]);

    const tags = await resolveMatchedMetadata(async (path, params) => {
        assert.equal(path, "Items/Filters2");
        assert.equal(params.IncludeItemTypes, undefined);
        return { Tags: ["Space Opera", "Space", "Dystopia"] };
    }, "Tag", "Space");
    assert.deepEqual(tags, ["Space Opera", "Space"]);
    const tagGroups = groupMatchedMedia(tags.map((name, index) => ({
        id: name, name, items: [movie(index)]
    })), false);
    assert.deepEqual(tagGroups[0].matches.map(match => match.name), ["Space", "Space Opera"]);
});

test("matched entity lookup returns named, deduplicated entities and mode-specific filters", async () => {
    const cases = [
        ["Actor", "Persons", "Actor,GuestStar", { PersonIds: "entity-1", PersonTypes: "Actor,GuestStar" }],
        ["Director", "Persons", "Director", { PersonIds: "entity-1", PersonTypes: "Director" }],
        ["Writer", "Persons", "Writer", { PersonIds: "entity-1", PersonTypes: "Writer" }],
        ["Studio", "Studios", undefined, { StudioIds: "entity-1" }],
        ["Album", "Items", undefined, { AlbumIds: "entity-1" }]
    ];
    for (const [mode, expectedPath, personTypes, expectedFilter] of cases) {
        const entities = await resolveMatchedEntities(async (path, params) => {
            assert.equal(path, expectedPath);
            assert.equal(params.SearchTerm, "josh");
            if (personTypes) assert.equal(params.PersonTypes, personTypes);
            if (mode === "Album") assert.equal(params.IncludeItemTypes, "MusicAlbum");
            return page([{ Id: "entity-1", Name: "Josh Brolin" }, { Id: "entity-1", Name: "Duplicate" }]);
        }, mode, " josh ", "library");
        assert.deepEqual(entities, [{
            id: "entity-1", name: "Josh Brolin", filters: [expectedFilter]
        }]);
    }
});

test("person lookups retain primary image tags for subsection portraits", async () => {
    for (const mode of ["Actor", "Director", "Writer"]) {
        const entities = await resolveMatchedEntities(async (path, params) => {
            assert.equal(path, "Persons");
            assert.equal(params.EnableImages, true);
            return page([{
                Id: "person-1",
                Name: "Sam Example",
                ImageTags: { Primary: "portrait-tag" }
            }]);
        }, mode, "Sam");
        assert.equal(entities[0].imageTag, "portrait-tag");
        const groups = groupMatchedMedia([{
            ...entities[0], items: [movie(1)]
        }]);
        assert.equal(groups[0].matches[0].imageTag, "portrait-tag");
    }
});

test("native media cards choose Jellyfin image shapes and expose the year separately", () => {
    assert.equal(mediaCardShape({ PrimaryImageAspectRatio: 3 }), "banner");
    assert.equal(mediaCardShape({ PrimaryImageAspectRatio: 1.78 }), "backdrop");
    assert.equal(mediaCardShape({ PrimaryImageAspectRatio: 1 }), "square");
    assert.equal(mediaCardShape({ PrimaryImageAspectRatio: 0.67 }), "portrait");
    assert.equal(mediaCardShape({}), "portrait");
    assert.equal(cardYearText({ ProductionYear: 1979 }), "1979");
    assert.equal(cardYearText({}), "");
});

test("media searches request the primary image aspect ratio for native card sizing", async () => {
    const search = new MovieSearch(async (_path, params) => {
        assert.equal(params.Fields, "PrimaryImageAspectRatio");
        return page([movie(1)]);
    }, [{ SearchTerm: "movie" }]);
    assert.deepEqual(await search.next(), [movie(1)]);
});

test("server settings preserve order, support hidden/all-hidden filters and reject malformed settings", () => {
    const settings = { VisibleFilters: ["Director", "Tag", "Title"] };
    const modes = validateSettings(settings);
    assert.deepEqual(modes, ["Director", "Tag", "Title"]);
    modes.pop();
    assert.equal(settings.VisibleFilters.length, 3);
    assert.deepEqual(validateSettings({ VisibleFilters: [] }), []);
    for (const invalid of [null, {}, { VisibleFilters: ["Title", "Title"] }, { VisibleFilters: ["Bad"] }]) {
        assert.throws(() => validateSettings(invalid), /unsupported filter settings/);
    }
});

test("settings use authenticated endpoint; only a missing companion plugin uses explicit default notice", async () => {
    assert.deepEqual(await loadSettings(async (path, params) => {
        assert.equal(path, "JellyfinEnhancedSearch/Settings");
        assert.deepEqual(params, {});
        return { VisibleFilters: ["Actor", "Genre"] };
    }), { modes: ["Actor", "Genre"], enabled: true, allowMultiple: false, matchMode: "OR", defaultSelection: "Title", showMediaTypeFilter: true, defaultMediaType: "All", notice: "" });
    const missing = await loadSettings(async () => { throw Object.assign(new Error("missing"), { status: 404 }); });
    assert.deepEqual(missing.modes, MODES);
    assert.equal(missing.allowMultiple, false);
    assert.equal(missing.enabled, true);
    assert.equal(missing.defaultMediaType, "All");
    assert.match(missing.notice, /HTTP 404/);
    for (const status of [401, 403, 500]) {
        await assert.rejects(loadSettings(async () => { throw Object.assign(new Error(`HTTP ${status}`), { status }); }),
            new RegExp(`HTTP ${status}`));
    }
    await assert.rejects(loadSettings(async () => ({})), /unsupported/);
});

test("selection behavior defaults to single selection and validates explicit options", () => {
    assert.deepEqual(selectionBehavior({}), { enabled: true, allowMultiple: false, matchMode: "OR", defaultSelection: "Title", showMediaTypeFilter: true, defaultMediaType: "All" });
    assert.deepEqual(selectionBehavior({ AllowMultipleSelection: true }),
        { enabled: true, allowMultiple: true, matchMode: "OR", defaultSelection: "Title", showMediaTypeFilter: true, defaultMediaType: "All" });
    assert.deepEqual(selectionBehavior({ AllowMultipleSelection: false, MatchMode: "AND" }),
        { enabled: true, allowMultiple: false, matchMode: "AND", defaultSelection: "Title", showMediaTypeFilter: true, defaultMediaType: "All" });
    assert.equal(selectionBehavior({ ShowMediaTypeFilter: false }).showMediaTypeFilter, false);
    for (const mediaType of MEDIA_TYPES.keys()) {
        assert.equal(selectionBehavior({ DefaultMediaType: mediaType }).defaultMediaType, mediaType);
    }
    assert.equal(selectionBehavior({ Enabled: false }).enabled, false);
    assert.throws(() => selectionBehavior({ Enabled: "false" }), /unsupported/);
    assert.throws(() => selectionBehavior({ AllowMultipleSelection: "yes" }), /unsupported/);
    assert.throws(() => selectionBehavior({ MatchMode: "XOR" }), /unsupported/);
    assert.throws(() => selectionBehavior({ ShowMediaTypeFilter: "yes" }), /unsupported/);
    assert.throws(() => selectionBehavior({ ShowMediaTypeFilter: null }), /unsupported/);
    for (const value of [null, "movies", "", 0]) {
        assert.throws(() => selectionBehavior({ DefaultMediaType: value }), /unsupported/);
    }
});

test("media type selection scopes searches and Other includes uncategorized types", async () => {
    const types = ["Movie", "Series", "Season", "Episode", "MusicArtist", "MusicAlbum",
        "Audio", "MusicVideo", "Book", "AudioBook", "Photo", "Video", "Playlist", "NewType"];
    const items = types.map((Type, index) => ({ ...movie(index), Type }));
    for (const [category, expectedTypes] of MEDIA_TYPES) {
        let received;
        const search = new MovieSearch(async (_path, params) => {
            received = params;
            return page(items);
        }, [{ SearchTerm: "movie" }], "library", category);
        const found = await search.next();
        const expected = category === "All" ? types : category === "Other"
            ? ["Photo", "Video", "Playlist", "NewType"] : expectedTypes;
        assert.deepEqual(found.map(item => item.Type).sort(), [...expected].sort());
        assert.equal(received.ParentId, "library");
        if (category !== "All" && category !== "Other") {
            assert.equal(received.IncludeItemTypes, expectedTypes.join(","));
        } else {
            assert.equal(received.IncludeItemTypes, undefined);
        }
        if (category === "Other") assert.ok(received.ExcludeItemTypes.split(",").includes("Movie"));
    }
    assert.throws(() => new MovieSearch(() => {}, [], undefined, "invalid"), /Unknown media type/);
});

test("media type applies to both AND searches and matched entities", async () => {
    const items = [{ ...movie(1), Type: "Movie" }, { ...movie(2), Type: "Episode" }];
    const calls = [];
    const request = async (_path, params) => {
        calls.push(params);
        return page(items);
    };
    const search = new AndMovieSearch(request, [[{ SearchTerm: "a" }], [{ Tags: "a" }]], undefined, "TV shows");
    assert.deepEqual((await search.next()).map(item => item.Type), ["Episode"]);
    assert.ok(calls.every(params => params.IncludeItemTypes === "Series,Season,Episode"));
    const published = [];
    await searchMatchedEntities(request, [{ id: "x", filters: [{ Tags: "a" }] }],
        undefined, (_entity, results) => published.push(...results), () => true, "Movies");
    assert.deepEqual(published.map(item => item.Type), ["Movie"]);
});

test("Studio, Collection, Artist, Album and Language resolve to filtered media", async () => {
    const studio = await resolveFilters(async (path, params) => {
        assert.equal(path, "Studios");
        assert.equal(params.SearchTerm, "umb");
        return page([{ Id: "studio-1", Name: "Columbia Pictures" }]);
    }, "Studio", "umb");
    assert.deepEqual(studio, [{ StudioIds: "studio-1" }]);

    const collection = await resolveFilters(async (path, params) => {
        assert.equal(path, "Items");
        assert.equal(params.IncludeItemTypes, "BoxSet");
        return page([{ Id: "collection-1", Name: "Marvel Collection" }]);
    }, "Collection", "marvel");
    assert.deepEqual(collection, [{ ParentId: "collection-1" }]);

    const artist = await resolveFilters(async (path, params) => {
        assert.equal(path, "Artists");
        assert.equal(params.SearchTerm, "bow");
        return page([{ Id: "artist-1", Name: "David Bowie" }]);
    }, "Artist", "bow");
    assert.deepEqual(artist, [{ ArtistIds: "artist-1" }]);

    const album = await resolveFilters(async (path, params) => {
        assert.equal(path, "Items");
        assert.equal(params.IncludeItemTypes, "MusicAlbum");
        return page([{ Id: "album-1", Name: "Heroes" }]);
    }, "Album", "hero");
    assert.deepEqual(album, [{ AlbumIds: "album-1" }]);

    const language = await resolveFilters(async (path, params) => {
        assert.equal(path, "Items");
        assert.equal(params.Fields, "MediaStreams");
        assert.equal(params.SearchTerm, undefined);
        return page([{ Id: "media-1", MediaStreams: [{ Language: "English" }] }]);
    }, "Language", "eng");
    assert.deepEqual(language, [{ Ids: "media-1" }]);

    assert.deepEqual(await resolveFilters(async () => page([]), "Language", "eng"), []);
});

test("Language accepts ISO codes and full English names", async () => {
    for (const term of ["eng", "en", "english", "English"]) {
        const filters = await resolveFilters(async () => page([
            { Id: "english-1", MediaStreams: [{ Language: "eng" }] },
            { Id: "english-2", MediaStreams: [{ Language: "English" }] },
            { Id: "bengali", MediaStreams: [{ Language: "ben" }] },
            { Id: "french", MediaStreams: [{ Language: "French" }] }
        ]), "Language", term);
        assert.deepEqual(filters, [{ Ids: "english-1,english-2" }]);
    }
    assert.deepEqual(await resolveFilters(async () => page([
        { Id: "english", MediaStreams: [{ Language: "English" }] },
        { Id: "code", MediaStreams: [{ Language: "eng" }] }
    ]), "Language", "engl"), [{ Ids: "english" }]);
});

test("Collection creates one filter per distinct matching collection", async () => {
    const filters = await resolveFilters(async () => page([
        { Id: "collection-1", Name: "Marvel One" },
        { Id: "collection-2", Name: "Marvel Two" },
        { Id: "collection-1", Name: "Marvel One" }
    ]), "Collection", "marvel");
    assert.deepEqual(filters, [{ ParentId: "collection-1" }, { ParentId: "collection-2" }]);
    await assert.rejects(resolveFilters(async () => page([
        { Id: "collection-1,collection-2", Name: "Marvel" }
    ]), "Collection", "marvel"), /unsupported collection metadata/);
});

test("Collection media filters intersect collection membership with the selected library", async () => {
    const calls = [];
    const filters = await resolveFilters(async (path, params) => {
        calls.push({ path, params });
        assert.equal(path, "Items");
        if (params.IncludeItemTypes === "BoxSet") {
            assert.equal(params.ParentId, undefined);
            return page([
                { Id: "collection-1", Name: "Marvel One" },
                { Id: "collection-2", Name: "Marvel Two" }
            ]);
        }
        if (params.ParentId === "library") {
            return page([{ Id: "inside-1" }, { Id: "inside-2" }]);
        }
        if (params.ParentId === "collection-1") {
            return page([{ Id: "inside-1" }, { Id: "outside" }]);
        }
        if (params.ParentId === "collection-2") {
            return page([{ Id: "inside-2" }, { Id: "outside" }]);
        }
        assert.fail(`Unexpected ParentId: ${params.ParentId}`);
    }, "Collection", "marvel", "library");

    assert.deepEqual(filters, [{ CollectionItemIds: "inside-1,inside-2" }]);
    assert.ok(calls.slice(1).every(call => call.params.Recursive === true));
    assert.ok(calls.slice(1).every(call => call.params.CollapseBoxSetItems === false));
    const searchCalls = [];
    const search = new MovieSearch(async (path, params) => {
        searchCalls.push({ path, params });
        return page([movie("inside-1"), movie("outside")]);
    }, filters, "library");
    assert.deepEqual(await search.next(), [movie("inside-1")]);
    assert.equal(searchCalls[0].path, "Items");
    assert.equal(searchCalls[0].params.ParentId, undefined);
    assert.equal(searchCalls[0].params.Ids, "inside-1,inside-2");
    assert.equal(searchCalls[0].params.CollectionItemIds, undefined);
});

test("Collection skips library lookup when no collection matches", async () => {
    for (const collections of [[], [
        { Id: "other-1", Name: "Other One" }, { Id: "other-2", Name: "Other Two" }
    ]]) {
        const starts = [];
        const filters = await resolveFilters(async (path, params) => {
            assert.equal(path, "Items");
            assert.equal(params.IncludeItemTypes, "BoxSet");
            starts.push(params.StartIndex);
            return page(collections.slice(params.StartIndex, params.StartIndex + 1), collections.length);
        }, "Collection", "missing", "library");
        assert.deepEqual(filters, []);
        assert.deepEqual(starts, collections.length ? [0, 1] : [0]);
        const search = new MovieSearch(() => assert.fail("must not fetch"), filters, "library");
        assert.deepEqual(await search.next(), []);
    }
});

test("Collection intersects all paginated collection and library results", async () => {
    const calls = [];
    const filters = await resolveFilters(async (_path, params) => {
        calls.push([params.IncludeItemTypes || params.ParentId, params.StartIndex]);
        if (params.IncludeItemTypes === "BoxSet") {
            return params.StartIndex === 0
                ? page([{ Id: "c1", Name: "Space One" }], 2)
                : page([{ Id: "c2", Name: "Space Two" }], 2);
        }
        const pages = {
            library: [[{ Id: "inside-1" }], [{ Id: "inside-2" }]],
            c1: [[{ Id: "outside" }], [{ Id: "inside-1" }]],
            c2: [[{ Id: "inside-1" }], [{ Id: "inside-2" }]]
        };
        assert.ok(pages[params.ParentId]);
        return page(pages[params.ParentId][params.StartIndex], 2);
    }, "Collection", "space", "library");
    assert.deepEqual(filters, [{ CollectionItemIds: "inside-1,inside-2" }]);
    assert.deepEqual(calls, [
        ["BoxSet", 0], ["BoxSet", 1], ["library", 0], ["library", 1],
        ["c1", 0], ["c1", 1], ["c2", 0], ["c2", 1]
    ]);
});

test("Collection returns no filters when its members are outside the library", async () => {
    const filters = await resolveFilters(async (_path, params) => {
        if (params.IncludeItemTypes === "BoxSet") return page([{ Id: "c1", Name: "Space" }]);
        return page([{ Id: params.ParentId === "library" ? "inside" : "outside" }]);
    }, "Collection", "space", "library");
    assert.deepEqual(filters, []);
    const search = new MovieSearch(() => assert.fail("must not fetch"), filters, "library");
    assert.deepEqual(await search.next(), []);
});

test("Collection fails if membership paging stalls", async () => {
    await assert.rejects(resolveFilters(async (_path, params) => {
        if (params.IncludeItemTypes === "BoxSet") return page([{ Id: "c1", Name: "Space" }]);
        return page([], 1);
    }, "Collection", "space", "library"), /pagination stopped/);
});

test("Language scans every page without constraining media names to the language term", async () => {
    const calls = [];
    const filters = await resolveFilters(async (path, params) => {
        calls.push({ path, params });
        assert.equal(path, "Items");
        assert.equal(params.SearchTerm, undefined);
        assert.equal(params.Fields, "MediaStreams");
        if (params.StartIndex === 0) {
            return page([{ Id: "foreign-title", Name: "Unrelated Title", MediaStreams: [{ Language: "English" }] }], 2);
        }
        return page([{ Id: "second-page", Name: "Also Unrelated", MediaStreams: [{ Language: "eng" }] }], 2);
    }, "Language", "english", "library");
    assert.deepEqual(filters, [{ Ids: "foreign-title,second-page" }]);
    assert.deepEqual(calls.map(call => call.params.StartIndex), [0, 1]);
    assert.ok(calls.every(call => call.params.ParentId === "library"));
});

test("Genre and Tag prefer Filters endpoint and fall back to paginated Items", async () => {
    for (const [mode, key] of [["Genre", "Genres"], ["Tag", "Tags"]]) {
        const fromFilters = await resolveFilters(async (path, params) => {
            assert.equal(path, "Items/Filters2");
            assert.equal(params.Recursive, true);
            assert.equal(params.IncludeItemTypes, undefined);
            return { [key]: key === "Genres"
                ? [{ Name: "Action", Id: "genre-1" }, { Name: "Action & Adventure", Id: "genre-2" }]
                : ["Action", "Action & Adventure"] };
        }, mode, "Action", undefined);
        assert.deepEqual(fromFilters, [{ [key]: "Action|Action & Adventure" }]);

        const fallback = await resolveFilters(async (path, params) => {
            if (path === "Items/Filters2" || path === "Items/Filters") {
                throw Object.assign(new Error("missing"), { status: 404 });
            }
            assert.equal(path, "Items");
            return page([{ Id: "1", ...(params.Fields === key ? { [key]: ["Action", "Drama"] } : {}) }], 1);
        }, mode, "Action", undefined);
        assert.deepEqual(fallback, [{ [key]: "Action" }]);
    }
});

test("Genre and Tag only scan items when the requested metadata array is absent", async () => {
    for (const [mode, key] of [["Genre", "Genres"], ["Tag", "Tags"]]) {
        for (const values of [[], ["Drama"]]) {
            const calls = [];
            const matches = await resolveMatchedMetadata(async path => {
                calls.push(path);
                return { [key]: values };
            }, mode, "missing");
            assert.deepEqual(matches, []);
            assert.deepEqual(calls, ["Items/Filters2"]);
        }
        const calls = [];
        const matches = await resolveMatchedMetadata(async (path, params) => {
            calls.push(path);
            if (path === "Items/Filters2") return {};
            assert.equal(path, "Items");
            return page([{ Id: "1", ...(params.Fields === key ? { [key]: ["Action"] } : {}) }], 1);
        }, mode, "action");
        assert.deepEqual(matches, ["Action"]);
        assert.deepEqual(calls, ["Items/Filters2", "Items"]);
    }
});

test("matched Genre and Tag subsections reject delimiter-containing values", async () => {
    for (const [mode, key] of [["Genre", "Genres"], ["Tag", "Tags"]]) {
        const request = async () => ({ [key]: ["Crime|Drama"] });
        await assert.rejects(resolveMatchedMetadataEntities(request, mode, "crime"), /cannot be represented/);
        assert.deepEqual(await resolveMatchedMetadataEntities(async () => ({ [key]: ["Crime"] }), mode, "crime"),
            [{ id: "Crime", name: "Crime", filters: [{ [key]: "Crime" }] }]);
    }
});

test("Genre and Tag discovery includes video and audio metadata", async () => {
    for (const [mode, key] of [["Genre", "Genres"], ["Tag", "Tags"]]) {
        const filters = await resolveFilters(async (path, params) => {
            assert.equal(path, "Items/Filters2");
            assert.equal(params.IncludeItemTypes, undefined);
            return { [key]: ["Romance", "Rock"] };
        }, mode, "ro");
        assert.deepEqual(filters, [{ [key]: "Romance|Rock" }]);
    }
});

test("Genre and Tag support Jellyfin's legacy filters endpoint", async () => {
    for (const [mode, key] of [["Genre", "Genres"], ["Tag", "Tags"]]) {
        const filters = await resolveFilters(async path => {
            if (path === "Items/Filters2") {
                throw Object.assign(new Error("not available"), { status: 404 });
            }
            assert.equal(path, "Items/Filters");
            return { [key]: ["Action", "Drama"] };
        }, mode, "action");
        assert.deepEqual(filters, [{ [key]: "Action" }]);
    }
});

test("Genre and Tag scan paginated media metadata and return exact filters", async () => {
    for (const [mode, key] of [["Genre", "Genres"], ["Tag", "Tags"]]) {
        const request = async (path, params) => {
            if (path === "Items/Filters2" || path === "Items/Filters") {
                throw Object.assign(new Error("missing"), { status: 404 });
            }
            assert.equal(path, "Items");
            assert.equal(params.Recursive, true);
            assert.equal(params.Fields, key);
            if (params.StartIndex === 0) {
                return page([
                    { Id: "1", [key]: ["Action", "Drama"] },
                    { Id: "2", [key]: ["Action & Adventure"] }
                ], 3);
            }
            return page([{ Id: "3", [key]: ["Animation"] }], 3);
        };
        const filters = await resolveFilters(request, mode, "Action", undefined);
        assert.deepEqual(filters, [{ [key]: "Action|Action & Adventure" }]);

        const none = await resolveFilters(async () => page([], 0), mode, "missing", undefined);
        assert.deepEqual(none, []);
    }
});

test("default selection supports all filters and falls back only when hidden", () => {
    for (const mode of MODES) {
        assert.equal(selectionBehavior({ DefaultSelection: mode }).defaultSelection, mode);
        assert.equal(initialSelection(MODES, mode), mode);
    }
    assert.equal(initialSelection(["Director", "Tag"], "Title"), "Director");
    assert.equal(initialSelection([], "Title"), undefined);
    assert.throws(() => selectionBehavior({ DefaultSelection: "Invalid" }), /unsupported/);
});

test("Songs are represented as list rows with artist album and duration", () => {
    const source = require("node:fs").readFileSync("web/jellyfinenhancedsearch.js", "utf8");
    assert.match(source, /jd-song-list/);
    assert.match(source, /jd-song-duration/);
    assert.match(source, /RunTimeTicks/);
    assert.match(source, /card-hoverable/);
    assert.match(source, /cardOverlayButton-hover/);
    assert.match(source, /cardText-secondary/);
    assert.doesNotMatch(source, /jd-poster|jd-title/);
});

test("search activity indicator follows busy state and respects reduced motion", () => {
    const source = require("node:fs").readFileSync("web/jellyfinenhancedsearch.js", "utf8");
    assert.match(source, /\.jd-results\[aria-busy="true"\] \.jd-search-status::before/);
    assert.match(source, /animation: jd-spin \.8s linear infinite/);
    assert.match(source, /prefers-reduced-motion: reduce/);
    assert.match(source, /jd-search-status::before \{ animation: none; \}/);
    assert.match(source, /Boolean\(input\.value\.trim\(\) && selectedModes\.size\)/);
});

test("media cards include Jellyfin-native play, watched and favorite controls", () => {
    const source = require("node:fs").readFileSync("web/jellyfinenhancedsearch.js", "utf8");
    assert.match(source, /playButton\.dataset\.action = "resume"/);
    assert.match(source, /setAttribute\("is", "emby-playstatebutton"\)/);
    assert.match(source, /setAttribute\("is", "emby-ratingbutton"\)/);
    assert.match(source, /<button is="emby-playstatebutton"><\/button><button is="emby-ratingbutton"><\/button>/);
    assert.doesNotMatch(source, /document\.createElement\("button", \{/);
    assert.match(source, /dataset\.played = String\(Boolean\(userData\.Played\)\)/);
    assert.match(source, /dataset\.isfavorite = String\(Boolean\(userData\.IsFavorite\)\)/);
    assert.match(source, /cardOverlayFab-primary/);
});

test("media sections use Jellyfin's action container for the native item menu", () => {
    const source = require("node:fs").readFileSync("web/jellyfinenhancedsearch.js", "utf8");
    assert.match(source, /<div is="emby-itemscontainer" data-multiselect="false"/);
    assert.match(source, /moreButton\.dataset\.action = "menu"/);
    assert.match(source, /card\.dataset\.isfolder = String\(movie\.IsFolder === true\)/);
    assert.match(source, /card\.dataset\.mediatype = movie\.MediaType \|\| ""/);
    assert.match(source, /content\.notifyRefreshNeeded = inForeground/);
});

test("section pages display at most 100 more items per request", () => {
    for (const count of [0, 99, 100, 101, 200, 201, 255]) {
        const all = Array.from({ length: count }, (_, index) => movie(index));
        const pages = new SectionPages();
        const shown = pages.add(all);
        assert.equal(shown.length, Math.min(100, count));
        assert.equal(pages.hasMore, count > 100);
        while (pages.hasMore) {
            const batch = pages.more();
            assert.ok(batch.length > 0 && batch.length <= 100);
            shown.push(...batch);
        }
        assert.deepEqual(shown, all);
    }
});

test("section pages are independent and handle incremental results", () => {
    const movies = new SectionPages();
    const songs = new SectionPages();
    const all = Array.from({ length: 205 }, (_, index) => movie(index));
    assert.equal(movies.add(all.slice(0, 60)).length, 60);
    assert.equal(movies.add(all.slice(60, 120)).length, 40);
    assert.equal(songs.add(all.slice(0, 101)).length, 100);
    assert.equal(movies.more().length, 20);
    assert.equal(songs.hasMore, true);
    assert.equal(movies.add(all.slice(120)).length, 80);
    assert.equal(movies.hasMore, true);
    assert.equal(movies.more().length, 5);
    assert.equal(movies.hasMore, false);
    assert.equal(songs.more().length, 1);
    assert.equal(songs.hasMore, false);
});

test("AND intersects complete field results across pages and buffers excess matches", async () => {
    const all = Array.from({ length: 145 }, (_, index) => movie(index));
    const accepted = all.filter((_, index) => index >= 10 && index < 135);
    const request = async (_path, params) => {
        assert.equal(params.ParentId, "library");
        const values = params.SearchTerm ? all : accepted;
        return page(values.slice(params.StartIndex, params.StartIndex + params.Limit), values.length);
    };
    const search = new AndMovieSearch(request, [[{ SearchTerm: "Movie" }], [{ Tags: "matched" }]], "library");
    const results = [...await search.next(), ...await search.next(), ...await search.next()];
    assert.deepEqual(results.map(item => item.Id), accepted.map(item => item.Id));
    assert.equal(results.length, 125);
    assert.equal(search.hasMore, false);
});

test("AND preserves OR groups within a field and intersects all fields", async () => {
    const request = async (_path, params) => {
        const values = params.SearchTerm ? [movie(1), movie(2), movie(3)]
            : params.Tags === "a" ? [movie(1)] : params.Tags === "b" ? [movie(2)]
                : [movie(2), movie(3)];
        return page(values);
    };
    const search = new AndMovieSearch(request, [
        [{ SearchTerm: "Movie" }], [{ Tags: "a" }, { Tags: "b" }], [{ Genres: "genre" }]
    ]);
    assert.deepEqual(await search.next(), [movie(2)]);
});

test("AND handles an empty field without querying all movies", async () => {
    const search = new AndMovieSearch(() => assert.fail("must not fetch"), [[{ SearchTerm: "movie" }], []]);
    assert.deepEqual(await search.next(), []);
    assert.equal(search.hasMore, false);
    const groups = await resolveSelectionGroups(async () => page([]), ["Title", "Actor"], "movie");
    assert.deepEqual(groups, [[{ SearchTerm: "movie" }], []]);
});

test("AND verifies separate actor and director roles and propagates failures", async () => {
    const request = async (_path, params) => page([
        { ...movie(1), People: [{ Id: "person", Type: params.PersonTypes }] },
        { ...movie(2), People: [{ Id: "person", Type: "Actor" }] }
    ]);
    const search = new AndMovieSearch(request, [
        [{ PersonIds: "person", PersonTypes: "Actor" }],
        [{ PersonIds: "person", PersonTypes: "Director" }]
    ]);
    assert.deepEqual((await search.next()).map(item => item.Id), ["1"]);
    const failure = new AndMovieSearch(async () => { throw new Error("HTTP 500"); },
        [[{ Tags: "a" }], [{ Genres: "b" }]]);
    await assert.rejects(failure.next(), /HTTP 500/);
});

test("configured display order also controls OR query order", async () => {
    const filters = await resolveSelections(async (path, params) => {
        assert.equal(path, "Items/Filters2");
        return { Tags: ["Space"] };
    }, ["Title", "Tag"], "Space", undefined, ["Tag", "Title"]);
    assert.deepEqual(filters, [{ Tags: "Space" }, { SearchTerm: "Space" }]);
});

test("combined fields use separate OR queries and deduplicate overlapping matches across pages", async () => {
    const titleMatches = Array.from({ length: 65 }, (_, index) => movie(index));
    const actorMatches = [...titleMatches.slice(60), movie(65), movie(66)]
        .map(item => ({ ...item, People: [{ Id: "actor", Type: "Actor" }] }));
    const request = async (path, params) => {
        if (path === "Persons") {
            assert.equal(params.SearchTerm, "shared");
            assert.equal(params.ParentId, "library");
            return page([{ Id: "actor", Name: "Space Actor" }]);
        }
        assert.equal(path, "Items");
        assert.equal(params.ParentId, "library");
        assert.equal(params.IncludeItemTypes, undefined);
        assert.ok(params.ExcludeItemTypes.includes("Folder"));
        assert.ok(!(params.SearchTerm && params.PersonIds), "OR must not become AND");
        const matches = params.SearchTerm ? titleMatches : actorMatches;
        return page(matches.slice(params.StartIndex, params.StartIndex + params.Limit), matches.length);
    };
    const filters = await resolveSelections(request, ["Actor", "Title", "Title"], "shared", "library");
    assert.deepEqual(filters, [
        { SearchTerm: "shared" }, { PersonIds: "actor", PersonTypes: "Actor,GuestStar" }
    ]);
    const search = new MovieSearch(request, filters, "library");
    const first = await search.next();
    const second = await search.next();
    assert.equal(first.length, 60);
    assert.equal(second.length, 7);
    assert.equal(new Set([...first, ...second].map(item => item.Id)).size, 67);
    assert.equal(search.hasMore, false);
});

test("all selected fields resolve separately while Genre and Tag share a metadata lookup", async () => {
    let metadataCalls = 0;
    const filters = await resolveSelections(async (path, params) => {
        if (path === "Items/Filters2") {
            metadataCalls++;
            return { Genres: [{ Name: "Space opera", Id: "genre-1" }], Tags: ["Space"] };
        }
        if (path === "Studios") return page([{ Id: "studio-1", Name: "Space Studio" }]);
        if (path === "Artists") return page([{ Id: "artist-1", Name: "Space Artist" }]);
        if (path === "Items") {
            if (params.IncludeItemTypes === "BoxSet") return page([{ Id: "collection-1", Name: "Space Collection" }]);
            if (params.IncludeItemTypes === "MusicAlbum") return page([{ Id: "album-1", Name: "Space Album" }]);
            return page([{ Id: "media-1", MediaStreams: [{ Language: "Space English" }] }]);
        }
        if (path === "Persons") return page([{
            Id: params.PersonTypes === "Director" ? "director" : "actor",
            Name: params.PersonTypes === "Director" ? "Space Director" : "Space Actor"
        }]);
        throw new Error(`Unexpected lookup: ${path}`);
    }, ["Actor", "Director", "Genre", "Tag", "Studio", "Collection", "Artist", "Album", "Language", "Title"], "Space");
    assert.equal(metadataCalls, 1);
    assert.ok(filters.some(filter => filter.SearchTerm === "Space"));
    assert.ok(filters.some(filter => filter.PersonIds === "actor"));
    assert.ok(filters.some(filter => filter.PersonIds === "director"));
    assert.ok(filters.some(filter => filter.Genres === "Space opera"));
    assert.ok(filters.some(filter => filter.Tags === "Space"));
    assert.ok(filters.some(filter => filter.StudioIds === "studio-1"));
    assert.ok(filters.some(filter => filter.ParentId === "collection-1"));
    assert.ok(filters.some(filter => filter.ArtistIds === "artist-1"));
    assert.ok(filters.some(filter => filter.AlbumIds === "album-1"));
    assert.ok(filters.some(filter => filter.Ids === "media-1"));
});

test("a field without matches does not suppress other selected fields", async () => {
    const filters = await resolveSelections(async () => page([]), ["Title", "Actor"], "Alien");
    assert.deepEqual(filters, [{ SearchTerm: "Alien" }]);
});

test("empty or invalid selections fail explicitly without making requests", async () => {
    const request = () => assert.fail("must not fetch");
    await assert.rejects(resolveSelections(request, [], "Alien"), /Select at least one/);
    await assert.rejects(resolveSelections(request, ["Title", "invalid"], "Alien"), /Unknown/);
});

test("all five modes are available and Title uses movie search rather than metadata filters", async () => {
    assert.deepEqual(MODES, ["Title", "Genre", "Tag", "Actor", "Director", "Writer", "Studio", "Collection", "Artist", "Album", "Language"]);
    const filters = await resolveFilters(() => assert.fail("unexpected lookup"), "Title", " Alien ");
    assert.deepEqual(filters, [{ SearchTerm: "Alien" }]);
    const calls = [];
    const search = new MovieSearch(async (path, params) => {
        calls.push({ path, params });
        return page([movie(1)]);
    }, filters, "library");
    assert.deepEqual(await search.next(), [movie(1)]);
    assert.equal(calls[0].path, "Items");
    assert.equal(calls[0].params.IncludeItemTypes, undefined);
    assert.ok(calls[0].params.ExcludeItemTypes.includes("Folder"));
    assert.equal(calls[0].params.Recursive, true);
    assert.equal(calls[0].params.ParentId, "library");
    assert.equal(calls[0].params.SearchTerm, "Alien");
});

for (const [mode, key] of [["Genre", "Genres"], ["Tag", "Tags"]]) {
    test(`${mode} scans media metadata case-insensitively and uses OR filters`, async () => {
        const request = async (path, params) => {
            if (path === "Items/Filters2" || path === "Items/Filters") {
                throw Object.assign(new Error("not available"), { status: 404 });
            }
            assert.equal(path, "Items");
            assert.equal(params.Fields, key);
            assert.equal(params.ParentId, "library");
            return page([{ Id: "1", [key]: ["Science Fiction", "science documentary", "Comedy", "Science Fiction"] }], 1);
        };
        assert.deepEqual(await resolveFilters(request, mode, " SCIENCE ", "library"),
            [{ [key]: "Science Fiction|science documentary" }]);
        assert.deepEqual(await resolveFilters(async () => page([], 0), mode, "unmatched", "library"), []);
    });
}

for (const [mode, role] of [["Actor", "Actor,GuestStar"], ["Director", "Director"], ["Writer", "Writer"]]) {
    test(`${mode} looks up every person page and restricts the credit role again on movies`, async () => {
        const calls = [];
        const request = async (path, params) => {
            calls.push({ path, params });
            return params.StartIndex === 0
                ? page([{ Id: "a", Name: "Smith A" }, { Id: "b", Name: "Smith B" }], 3)
                : page([{ Id: "c", Name: "Smith C" }], 3);
        };
        const filters = await resolveFilters(request, mode, "smith", "library");
        assert.deepEqual(filters, [{ PersonIds: "a,b,c", PersonTypes: role }]);
        assert.deepEqual(calls.map(call => call.params.StartIndex), [0, 2]);
        for (const call of calls) {
            assert.equal(call.path, "Persons");
            assert.equal(call.params.SearchTerm, "smith");
            assert.equal(call.params.PersonTypes, role);
            assert.equal(call.params.ParentId, "library");
        }
    });
}

test("no matching metadata or people never becomes an unfiltered movie query", async () => {
    const filters = await resolveFilters(async () => page([]), "Actor", "unknown");
    const search = new MovieSearch(() => assert.fail("must not fetch all movies"), filters);
    assert.deepEqual(await search.next(), []);
    assert.equal(search.hasMore, false);
});

test("pagination supports draining more than 60 media items completely", async () => {    const all = Array.from({ length: 125 }, (_, index) => movie(index));
    const starts = [];
    const search = new MovieSearch(async (_path, params) => {
        starts.push(params.StartIndex);
        return page(all.slice(params.StartIndex, params.StartIndex + params.Limit), all.length);
    }, [{ SearchTerm: "Movie" }]);
    assert.equal((await search.next()).length, 60);
    assert.equal(search.hasMore, true);
    assert.equal((await search.next()).length, 60);
    assert.equal((await search.next()).length, 5);
    assert.equal(search.hasMore, false);
    assert.deepEqual(starts, [0, 60, 120]);
});

test("matched searches publish pages before subsequent pages finish", async () => {
    const all = Array.from({ length: 125 }, (_, index) => movie(index));
    let release;
    let secondPageStarted;
    const waiting = new Promise(resolve => { release = resolve; });
    const secondPage = new Promise(resolve => { secondPageStarted = resolve; });
    const published = [];
    const entity = { id: "one", filters: [{ Tags: "one" }] };
    const task = searchMatchedEntities(async (_path, params) => {
        if (params.StartIndex === 60) {
            secondPageStarted();
            await waiting;
        }
        return page(all.slice(params.StartIndex, params.StartIndex + params.Limit), all.length);
    }, [entity], undefined, (match, items) => published.push([match.id, items.length]), () => true);
    await secondPage;
    assert.deepEqual(published, [["one", 60]]);
    release();
    await task;
    assert.deepEqual(published, [["one", 60], ["one", 60], ["one", 5]]);
});

test("matched searches do not publish stale or late results after cancellation or failure", async () => {
    for (const fail of [false, true]) {
        let release;
        let slowStarted;
        const waiting = new Promise(resolve => { release = resolve; });
        const started = new Promise(resolve => { slowStarted = resolve; });
        const published = [];
        let current = true;
        const task = searchMatchedEntities(async (_path, params) => {
            if (params.Tags === "slow") {
                slowStarted();
                await waiting;
                return page([movie(1)]);
            }
            await started;
            throw new Error("search failed");
        }, [{ id: "slow", filters: [{ Tags: "slow" }] },
            ...(fail ? [{ id: "bad", filters: [{ Tags: "bad" }] }] : [])],
        undefined, (entity, items) => published.push([entity, items]), () => current);
        await started;
        if (fail) await assert.rejects(task, /search failed/);
        else current = false;
        release();
        if (!fail) await task;
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(published, []);
    }
});

test("metadata groups are deduplicated, including duplicate-only pages", async () => {
    const all = Array.from({ length: 65 }, (_, index) => movie(index));
    const search = new MovieSearch(async (_path, params) =>
        page(all.slice(params.StartIndex, params.StartIndex + params.Limit), all.length),
    [{ Tags: "one" }, { Tags: "two" }]);
    assert.equal((await search.next()).length, 60);
    assert.equal((await search.next()).length, 5);
    assert.equal(search.hasMore, false);
    assert.equal(search.seen.size, 65);
});

test("actor/director movie credits are verified even when the server ignores PersonTypes", async () => {
    const all = [
        { ...movie(1), People: [{ Id: "RID-LEY", Type: "Actor" }] },
        { ...movie(2), People: [{ Id: "ridley", Type: "Director" }] },
        { ...movie(3), People: [{ Id: "someone", Type: "Director" }, { Id: "ridley", Type: "Actor" }] }
    ];
    const search = new MovieSearch(async (_path, params) => {
        assert.equal(params.Fields, "People,PrimaryImageAspectRatio");
        return page(all.slice(params.StartIndex, params.StartIndex + 1), all.length);
    }, [{ PersonIds: "RID-LEY", PersonTypes: "Director" }]);
    assert.deepEqual(await search.next(), [all[1]]);
    assert.equal(search.hasMore, false);
});

test("Actor includes GuestStar, rejects unrelated credits and fails on unavailable People", async () => {
    const search = new MovieSearch(async () => page([
        { ...movie(1), People: [{ Id: "actor", Type: "GuestStar" }] },
        { ...movie(2), People: [{ Id: "actor", Type: "Director" }] }
    ]), [{ PersonIds: "actor", PersonTypes: "Actor,GuestStar" }]);
    assert.deepEqual((await search.next()).map(item => item.Id), ["1"]);
    const missingCredits = new MovieSearch(async () => page([movie(1)]),
        [{ PersonIds: "actor", PersonTypes: "Actor" }]);
    await assert.rejects(missingCredits.next(), /role verification/);
});

test("Writer search verifies writer credits and rejects other roles", async () => {
    const search = new MovieSearch(async () => page([
        { ...movie(1), People: [{ Id: "person", Type: "Writer" }] },
        { ...movie(2), People: [{ Id: "person", Type: "Actor" }] }
    ]), [{ PersonIds: "person", PersonTypes: "Writer" }]);
    assert.deepEqual((await search.next()).map(item => item.Id), ["1"]);
});

test("large person/filter lists are URL-sized and do not drop values", () => {
    const values = Array.from({ length: 150 }, (_, index) => `person-${index}-${"x".repeat(30)}`);
    const groups = splitValues(values, ",");
    assert.ok(groups.length > 1);
    assert.ok(groups.every(group => encodeURIComponent(group).length <= 1500));
    assert.deepEqual(groups.flatMap(group => group.split(",")), values);
    assert.throws(() => splitValues(["has|pipe"], "|"), /cannot be represented/);
});

test("API requests use signed-in user/token and preserve server base paths", async () => {
    const client = {
        getCurrentUserId: () => "restricted-user",
        accessToken: () => "test-token",
        getUrl: (path, params) => `https://example.test/jellyfin/${path}?${new URLSearchParams(params)}`
    };
    const signal = new AbortController().signal;
    const request = createRequest(client, async (url, options) => {
        assert.ok(url.startsWith("https://example.test/jellyfin/Items?"));
        const params = new URL(url).searchParams;
        assert.equal(params.get("UserId"), "restricted-user");
        assert.equal(params.get("SearchTerm"), "A & B / C");
        assert.equal(options.headers["Accept"], "application/json");
        assert.equal(options.headers["X-Emby-Token"], "test-token");
        assert.equal(options.signal, signal);
        assert.equal(options.credentials, "same-origin");
        return { ok: true, json: async () => page([]) };
    }, signal);
    await request("Items", { UserId: "different-user", SearchTerm: "A & B / C" });
});

test("signed-out or unsupported clients fail explicitly", () => {
    assert.throws(() => createRequest({}, () => {}, new AbortController().signal), /signed-in web API client/);
    assert.throws(() => createRequest({
        getCurrentUserId: () => "", accessToken: () => "", getUrl: () => ""
    }, () => {}, new AbortController().signal), /Sign in/);
});

test("HTTP errors are not turned into empty successful results", async () => {
    const client = { getCurrentUserId: () => "u", accessToken: () => "t", getUrl: () => "/Items" };
    const request = createRequest(client, async () => ({ ok: false, status: 403 }), new AbortController().signal);
    await assert.rejects(request("Items", {}), /HTTP 403/);
});

test("cancellation prevents fetch and rejects responses that arrived after cancellation", async () => {
    const client = { getCurrentUserId: () => "u", accessToken: () => "t", getUrl: () => "/Items" };
    const controller = new AbortController();
    const request = createRequest(client, async () => {
        controller.abort();
        return { ok: true, json: async () => page([]) };
    }, controller.signal);
    await assert.rejects(request("Items", {}), { name: "AbortError" });
    const cancelled = createRequest(client, () => assert.fail("must not fetch"), controller.signal);
    await assert.rejects(cancelled("Items", {}), { name: "AbortError" });
});

test("session changes before or during a request prevent results from being returned", async () => {
    let userId = "first";
    const client = { getCurrentUserId: () => userId, accessToken: () => "t", getUrl: () => "/Items" };
    const request = createRequest(client, async () => {
        userId = "second";
        return { ok: true, json: async () => page([movie(1)]) };
    }, new AbortController().signal);
    await assert.rejects(request("Items", {}), /session changed/);
    await assert.rejects(request("Items", {}), /session changed/);
});

test("malformed API responses, missing IDs/types and stalled pages fail explicitly", async () => {
    await assert.rejects(resolveFilters(async () => ({}), "Genre", "sci"), /unsupported search response/);
    await assert.rejects(resolveFilters(async () => page([{}]), "Actor", "smith"), /without an ID/);
    await assert.rejects(resolveFilters(async () => page([], 5), "Director", "smith"), /pagination stopped/);
    for (const response of [{}, page([{ ...movie(1), Id: "" }]), page([{ ...movie(1), Type: "" }]), page([], 5)]) {
        const search = new MovieSearch(async () => response, [{ SearchTerm: "movie" }]);
        await assert.rejects(search.next(), /unsupported|pagination stopped/);
    }
    await assert.rejects(resolveFilters(() => {}, "invalid", "term"), /Unknown/);
    await assert.rejects(resolveFilters(() => {}, "Title", "  "), /Enter a search term/);
});

test("all media types participate in Title, metadata, OR and AND searches", async () => {
    const items = ["Movie", "Series", "Season", "Episode", "Audio", "MusicAlbum", "MusicArtist",
        "MusicVideo", "Video", "Book", "AudioBook", "Photo", "PhotoAlbum", "BoxSet", "Playlist", "LiveTvChannel"]
        .map((Type, index) => ({ Id: String(index), Name: `Shared ${Type}`, Type }));
    for (const filters of [[{ SearchTerm: "Shared" }], [{ Tags: "Shared" }], [{ Genres: "Shared" }],
        [{ SearchTerm: "Shared" }, { Tags: "Shared" }]]) {
        const search = new MovieSearch(async (path, params) => {
            assert.equal(path, "Items");
            assert.equal(params.IncludeItemTypes, undefined);
            assert.equal(params.Recursive, true);
            return page(items);
        }, filters);
        assert.deepEqual(await search.next(), items);
    }
    const intersection = new AndMovieSearch(async (_path, params) =>
        page(params.SearchTerm ? items : items.filter(item => item.Type !== "Movie")),
    [[{ SearchTerm: "Shared" }], [{ Tags: "Shared" }]]);
    assert.deepEqual(await intersection.next(), items.filter(item => item.Type !== "Movie"));
    const credits = items.map(item => ({ ...item, People: [{ Id: "actor", Type: "Actor" }] }));
    const actors = new MovieSearch(async () => page(credits), [{ PersonIds: "actor", PersonTypes: "Actor" }]);
    assert.deepEqual(await actors.next(), credits);
    const directors = new MovieSearch(async () => page(credits), [{ PersonIds: "actor", PersonTypes: "Director" }]);
    assert.deepEqual(await directors.next(), []);
});
