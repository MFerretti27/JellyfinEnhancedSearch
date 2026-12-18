(function () {
    "use strict";

    const MODES = ["Title", "Genre", "Tag", "Actor", "Director", "Writer", "Studio", "Collection", "Artist", "Album", "Language"];
    const MEDIA_TYPES = new Map([
        ["All", []], ["Movies", ["Movie"]], ["TV shows", ["Series", "Season", "Episode"]],
        ["Music", ["MusicArtist", "MusicAlbum", "Audio", "MusicVideo"]],
        ["Books", ["Book"]], ["Audiobooks", ["AudioBook"]], ["Other", []]
    ]);
    const CATEGORIZED_TYPES = [...MEDIA_TYPES.values()].flat();
    const PAGE_SIZE = 60;
    const SECTION_PAGE_SIZE = 100;
    const MAX_CONCURRENT_SEARCHES = 4;
    const MEDIA_SECTIONS = new Map([
        ["Movie", "Movies"], ["Series", "TV Shows"], ["Book", "Books"],
        ["MusicAlbum", "Albums"], ["Episode", "Episodes"], ["Season", "Seasons"],
        ["Audio", "Songs"], ["AudioBook", "Audiobooks"], ["MusicArtist", "Artists"],
        ["MusicVideo", "Music Videos"], ["Video", "Videos"], ["Photo", "Photos"],
        ["PhotoAlbum", "Photo Albums"], ["BoxSet", "Collections"], ["Playlist", "Playlists"],
        ["LiveTvChannel", "Live TV Channels"], ["LiveTvProgram", "Live TV Programs"]
    ]);

    function compareMediaTypes(first, second) {
        const types = [...MEDIA_SECTIONS.keys()];
        const rank = type => types.includes(type) ? types.indexOf(type) : types.length;
        return rank(first) - rank(second) || first.localeCompare(second);
    }

    function groupMedia(items) {
        const groups = new Map();
        for (const item of items) {
            if (!item || typeof item.Type !== "string" || !item.Type) {
                throw new Error("Jellyfin returned media without a type.");
            }
            if (!groups.has(item.Type)) groups.set(item.Type, []);
            groups.get(item.Type).push(item);
        }
        return [...groups].sort(([first], [second]) => compareMediaTypes(first, second))
            .map(([type, items]) => ({ type, label: MEDIA_SECTIONS.get(type) || type, items }));
    }

    function groupMatchedMedia(matches, rankByCount = true) {
        const groups = new Map();
        const orderedMatches = matches
            .filter(match => match.items.length)
            .sort((first, second) => rankByCount
                ? second.items.length - first.items.length || first.name.localeCompare(second.name)
                : first.name.localeCompare(second.name));
        for (const match of orderedMatches) {
            for (const media of groupMedia(match.items)) {
                if (!groups.has(media.type)) groups.set(media.type, { ...media, matches: [] });
                groups.get(media.type).matches.push({
                    id: match.id,
                    name: match.name,
                    count: media.items.length,
                    items: media.items,
                    ...(match.imageTag ? { imageTag: match.imageTag } : {})
                });
            }
        }
        return [...groups.values()].sort((first, second) => compareMediaTypes(first.type, second.type));
    }

    class MatchedMediaGroups {
        constructor(rankByCount = true) {
            this.rankByCount = rankByCount;
            this.entities = new Map();
            this.groups = new Map();
        }

        add(entity, items) {
            let state = this.entities.get(entity.id);
            if (!state) {
                state = { total: 0, order: this.entities.size, matches: new Map() };
                this.entities.set(entity.id, state);
            }
            const changed = new Set();
            for (const media of groupMedia(items)) {
                let group = this.groups.get(media.type);
                if (!group) {
                    group = { type: media.type, label: media.label, matches: [], total: 0 };
                    this.groups.set(media.type, group);
                }
                let match = state.matches.get(media.type);
                if (!match) {
                    match = { id: entity.id, name: entity.name, imageTag: entity.imageTag, items: [], count: 0, state };
                    state.matches.set(media.type, match);
                }
                match.items.push(...media.items);
                match.count += media.items.length;
                group.total += media.items.length;
                changed.add(group);
            }
            state.total += items.length;
            if (this.rankByCount) {
                for (const type of state.matches.keys()) changed.add(this.groups.get(type));
            }
            for (const group of changed) {
                const match = state.matches.get(group.type);
                const previous = group.matches.indexOf(match);
                if (previous !== -1) group.matches.splice(previous, 1);
                const compare = other => (this.rankByCount ? other.state.total - state.total : 0)
                    || match.name.localeCompare(other.name) || state.order - other.state.order;
                let low = 0;
                let high = group.matches.length;
                while (low < high) {
                    const middle = (low + high) >>> 1;
                    if (compare(group.matches[middle]) > 0) low = middle + 1;
                    else high = middle;
                }
                group.matches.splice(low, 0, match);
            }
            return changed;
        }

        visible(group, limit) {
            const visible = [];
            for (const match of group.matches) {
                if (limit <= 0) break;
                const items = match.items.slice(0, limit);
                visible.push({ match, items });
                limit -= items.length;
            }
            return visible;
        }
    }

    function matchedResultsStatus(displayed, matchedCount, mode, term) {
        return `Showing ${displayed} media item${displayed === 1 ? "" : "s"} for ${matchedCount} ${mode.toLowerCase()}${matchedCount === 1 ? "" : "s"} matching "${term}".`;
    }

    class SectionPages {
        constructor() {
            this.items = [];
            this.shown = 0;
            this.limit = SECTION_PAGE_SIZE;
        }

        add(items) {
            for (const item of items) this.items.push(item);
            return this.takeAvailable();
        }

        more() {
            this.limit += SECTION_PAGE_SIZE;
            return this.takeAvailable();
        }

        takeAvailable() {
            const end = Math.min(this.items.length, this.limit);
            const next = this.items.slice(this.shown, end);
            this.shown = end;
            return next;
        }

        get hasMore() {
            return this.items.length > this.shown;
        }
    }

    function validatePage(data) {
        if (!data || !Array.isArray(data.Items) ||
            !Number.isInteger(data.TotalRecordCount) || data.TotalRecordCount < 0) {
            throw new Error("Jellyfin returned an unsupported search response.");
        }
        return data;
    }

    async function mapConcurrent(items, concurrency, mapper) {
        if (!Number.isInteger(concurrency) || concurrency < 1) {
            throw new Error("Search concurrency must be a positive integer.");
        }
        if (typeof mapper !== "function") throw new Error("Search worker must be a function.");
        const results = new Array(items.length);
        let nextIndex = 0;
        let failed = false;
        const workerCount = Math.min(concurrency, items.length);
        await Promise.all(Array.from({ length: workerCount }, async () => {
            while (!failed && nextIndex < items.length) {
                const index = nextIndex++;
                try {
                    results[index] = await mapper(items[index], index);
                } catch (error) {
                    failed = true;
                    throw error;
                }
            }
        }));
        return results;
    }

    function splitValues(values, delimiter) {
        const groups = [];
        let group = [];
        for (const value of new Set(values)) {
            if (typeof value !== "string" || !value || value.includes(delimiter)) {
                throw new Error("A metadata value cannot be represented by Jellyfin's search API.");
            }
            if (group.length && encodeURIComponent([...group, value].join(delimiter)).length > 1500) {
                groups.push(group.join(delimiter));
                group = [];
            }
            group.push(value);
        }
        if (group.length) groups.push(group.join(delimiter));
        return groups;
    }

    function createRequest(client, fetcher, signal) {
        if (!client || typeof client.getCurrentUserId !== "function" ||
            typeof client.accessToken !== "function" || typeof client.getUrl !== "function") {
            throw new Error("Jellyfin Enhanced Search needs Jellyfin's signed-in web API client.");
        }
        const userId = client.getCurrentUserId();
        const token = client.accessToken();
        if (!userId || !token) {
            throw new Error("Sign in to Jellyfin before searching.");
        }
        return async (path, params) => {
            signal.throwIfAborted();
            if (client.getCurrentUserId() !== userId || client.accessToken() !== token) {
                throw new Error("Your Jellyfin session changed. Please search again.");
            }
            const url = typeof client.getUrl === "function"
                ? client.getUrl(path, { ...params, UserId: userId })
                : `${window.location.origin}/${path}?${new URLSearchParams({ ...params, UserId: userId })}`;
            let response;
            if (typeof client.ajax === "function") {
                response = await client.ajax({ type: "GET", url, dataType: "json", headers: { "Accept": "application/json" }, signal });
            } else {
                response = await fetcher(url, {
                    headers: { "Accept": "application/json", "X-Emby-Token": token },
                    signal,
                    credentials: "same-origin"
                });
            }
            if (response && response.status === 401) {
                throw new Error("Jellyfin authentication expired or the token is not authorized. Sign in again and reopen Search.");
            }
            if (response && typeof response.status === "number" && !response.ok) {
                const error = new Error(`Jellyfin search failed (HTTP ${response.status}).`);
                error.status = response.status;
                throw error;
            }
            const result = typeof response?.json === "function" ? await response.json() : response;
            signal.throwIfAborted();
            if (client.getCurrentUserId() !== userId || client.accessToken() !== token) {
                throw new Error("Your Jellyfin session changed. Please search again.");
            }
            return result;
        };
    }

    const LANGUAGE_ALIASES = new Map([
        ["eng", ["eng", "en", "english"]], ["en", ["eng", "en", "english"]], ["english", ["eng", "en", "english"]],
        ["spa", ["spa", "es", "spanish"]], ["es", ["spa", "es", "spanish"]], ["spanish", ["spa", "es", "spanish"]],
        ["fre", ["fre", "fra", "fr", "french"]], ["fra", ["fre", "fra", "fr", "french"]], ["fr", ["fre", "fra", "fr", "french"]], ["french", ["fre", "fra", "fr", "french"]],
        ["deu", ["deu", "ger", "de", "german"]], ["ger", ["deu", "ger", "de", "german"]], ["de", ["deu", "ger", "de", "german"]], ["german", ["deu", "ger", "de", "german"]],
        ["ita", ["ita", "it", "italian"]], ["it", ["ita", "it", "italian"]], ["italian", ["ita", "it", "italian"]],
        ["por", ["por", "pt", "portuguese"]], ["pt", ["por", "pt", "portuguese"]], ["portuguese", ["por", "pt", "portuguese"]],
        ["jpn", ["jpn", "ja", "japanese"]], ["ja", ["jpn", "ja", "japanese"]], ["japanese", ["jpn", "ja", "japanese"]],
        ["kor", ["kor", "ko", "korean"]], ["ko", ["kor", "ko", "korean"]], ["korean", ["kor", "ko", "korean"]],
        ["chi", ["chi", "zho", "zh", "chinese"]], ["zho", ["chi", "zho", "zh", "chinese"]], ["zh", ["chi", "zho", "zh", "chinese"]], ["chinese", ["chi", "zho", "zh", "chinese"]],
        ["rus", ["rus", "ru", "russian"]], ["ru", ["rus", "ru", "russian"]], ["russian", ["rus", "ru", "russian"]],
        ["ara", ["ara", "ar", "arabic"]], ["ar", ["ara", "ar", "arabic"]], ["arabic", ["ara", "ar", "arabic"]]
    ]);

    async function resolveMatchedEntities(request, mode, term, parentId) {
        if (!["Album", "Actor", "Director", "Writer", "Studio"].includes(mode)) {
            throw new Error("This filter does not support matched-entity sections.");
        }
        if (!term.trim()) throw new Error("Enter a search term.");
        const scope = parentId ? { ParentId: parentId } : {};
        const personTypes = mode === "Actor" ? "Actor,GuestStar" : mode;
        const path = mode === "Studio" ? "Studios" : mode === "Album" ? "Items" : "Persons";
        const params = mode === "Studio"
            ? { ...scope, SearchTerm: term.trim(), EnableImages: false }
            : mode === "Album"
                ? { ...scope, IncludeItemTypes: "MusicAlbum", SearchTerm: term.trim(), Recursive: true, EnableImages: false }
                : { ...scope, SearchTerm: term.trim(), PersonTypes: personTypes, EnableImages: true };
        const filterName = mode === "Studio" ? "StudioIds" : mode === "Album" ? "AlbumIds" : "PersonIds";
        const matches = [];
        const seen = new Set();
        let startIndex = 0;
        while (true) {
            const data = validatePage(await request(path, { ...params, StartIndex: startIndex, Limit: 100 }));
            for (const entity of data.Items) {
                if (!entity || typeof entity.Id !== "string" || !entity.Id) {
                    throw new Error(`Jellyfin returned a ${mode.toLowerCase()} without an ID.`);
                }
                if (typeof entity.Name !== "string" || !entity.Name) {
                    throw new Error(`Jellyfin returned unsupported ${mode.toLowerCase()} metadata.`);
                }
                if (seen.has(entity.Id)) continue;
                seen.add(entity.Id);
                matches.push({
                    id: entity.Id,
                    name: entity.Name,
                    ...((mode === "Actor" || mode === "Director" || mode === "Writer") &&
                        typeof entity.ImageTags?.Primary === "string"
                        ? { imageTag: entity.ImageTags.Primary }
                        : {}),
                    filters: [filterName === "PersonIds"
                        ? { PersonIds: entity.Id, PersonTypes: personTypes }
                        : { [filterName]: entity.Id }]
                });
            }
            startIndex += data.Items.length;
            if (startIndex >= data.TotalRecordCount) break;
            if (!data.Items.length) throw new Error(`Jellyfin ${mode.toLowerCase()} pagination stopped before completion.`);
        }
        return matches;
    }

    async function resolveMatchedMetadata(request, mode, term, parentId) {
        if (!["Genre", "Tag"].includes(mode)) throw new Error("This filter does not support matched-metadata sections.");
        if (!term.trim()) throw new Error("Enter a search term.");
        const scope = parentId ? { ParentId: parentId } : {};
        const key = mode === "Genre" ? "Genres" : "Tags";
        const needle = term.trim().toLocaleLowerCase();
        const matches = new Set();

        const filterParams = {
            ...scope,
            Recursive: true
        };
        let filters;
        try {
            filters = await request("Items/Filters2", filterParams);
        } catch (error) {
            if (![400, 404].includes(error.status)) throw error;
        }
        if (!filters) {
            try {
                filters = await request("Items/Filters", filterParams);
            } catch (error) {
                if (![400, 404].includes(error.status)) throw error;
            }
        }
        if (filters && Array.isArray(filters[key])) {
            for (const value of filters[key]) {
                const name = typeof value === "string" ? value : value?.Name;
                if (typeof name === "string" && name.toLocaleLowerCase().includes(needle)) matches.add(name);
            }
        }

        if (!filters || !Array.isArray(filters[key])) {
            let startIndex = 0;
            while (true) {
                const data = validatePage(await request("Items", {
                    ...scope,
                    Recursive: true,
                    Fields: key,
                    StartIndex: startIndex,
                    Limit: 500,
                    EnableImages: false,
                    EnableTotalRecordCount: true
                }));
                for (const item of data.Items) {
                    if (!item || !Array.isArray(item[key])) continue;
                    for (const value of item[key]) {
                        if (typeof value === "string" && value.toLocaleLowerCase().includes(needle)) matches.add(value);
                    }
                }
                startIndex += data.Items.length;
                if (startIndex >= data.TotalRecordCount) break;
                if (!data.Items.length) throw new Error(`Jellyfin ${mode.toLowerCase()} pagination stopped before completion.`);
            }
        }

        return [...matches];
    }

    async function resolveMatchedMetadataEntities(request, mode, term, parentId) {
        const key = mode === "Genre" ? "Genres" : "Tags";
        return (await resolveMatchedMetadata(request, mode, term, parentId)).map(name => ({
            id: name,
            name,
            filters: [{ [key]: splitValues([name], "|")[0] }]
        }));
    }

    async function resolveFilters(request, mode, term, parentId) {
        if (!MODES.includes(mode)) throw new Error("Unknown media search filter.");
        if (!term.trim()) throw new Error("Enter a search term.");
        const scope = parentId ? { ParentId: parentId } : {};
        if (mode === "Title") return [{ SearchTerm: term.trim() }];
        if (mode === "Genre" || mode === "Tag") {
            const key = mode === "Genre" ? "Genres" : "Tags";
            const matches = await resolveMatchedMetadata(request, mode, term, parentId);
            return splitValues(matches, "|").map(value => ({ [key]: value }));
        }
        if (mode === "Studio") {
            const needle = term.trim().toLocaleLowerCase();
            const ids = [];
            let startIndex = 0;
            while (true) {
                const data = validatePage(await request("Studios", {
                    ...scope, SearchTerm: term.trim(), StartIndex: startIndex,
                    Limit: 100, EnableImages: false
                }));
                for (const studio of data.Items) {
                    if (!studio || typeof studio.Id !== "string" || !studio.Id || typeof studio.Name !== "string") {
                        throw new Error("Jellyfin returned unsupported studio metadata.");
                    }
                    if (studio.Name.toLocaleLowerCase().includes(needle)) ids.push(studio.Id);
                }
                startIndex += data.Items.length;
                if (startIndex >= data.TotalRecordCount) break;
                if (!data.Items.length) throw new Error("Jellyfin studio pagination stopped before completion.");
            }
            return splitValues(ids, ",").map(value => ({ StudioIds: value }));
        }
        if (mode === "Collection") {
            const needle = term.trim().toLocaleLowerCase();
            const ids = [];
            let startIndex = 0;
            while (true) {
                const data = validatePage(await request("Items", {
                    IncludeItemTypes: "BoxSet", SearchTerm: term.trim(),
                    StartIndex: startIndex, Limit: 100, Recursive: true,
                    Fields: "BasicSyncInfo", EnableImages: false
                }));
                for (const collection of data.Items) {
                    if (!collection || typeof collection.Id !== "string" || !collection.Id || collection.Id.includes(",") || typeof collection.Name !== "string") {
                        throw new Error("Jellyfin returned unsupported collection metadata.");
                    }
                    if (collection.Name.toLocaleLowerCase().includes(needle)) ids.push(collection.Id);
                }
                startIndex += data.Items.length;
                if (startIndex >= data.TotalRecordCount) break;
                if (!data.Items.length) throw new Error("Jellyfin collection pagination stopped before completion.");
            }
            const collectionIds = [...new Set(ids)];
            if (!collectionIds.length) return [];
            if (!parentId) return collectionIds.map(value => ({ ParentId: value }));

            const getItemIds = async itemParentId => {
                const itemIds = new Set();
                let itemStartIndex = 0;
                while (true) {
                    const data = validatePage(await request("Items", {
                        ParentId: itemParentId, Recursive: true, StartIndex: itemStartIndex,
                        Limit: 100, EnableImages: false, EnableTotalRecordCount: true,
                        CollapseBoxSetItems: false
                    }));
                    for (const item of data.Items) {
                        if (!item || typeof item.Id !== "string" || !item.Id) {
                            throw new Error("Jellyfin returned unsupported item metadata.");
                        }
                        itemIds.add(item.Id);
                    }
                    itemStartIndex += data.Items.length;
                    if (itemStartIndex >= data.TotalRecordCount) break;
                    if (!data.Items.length) throw new Error("Jellyfin item pagination stopped before completion.");
                }
                return itemIds;
            };
            const libraryItemIds = await getItemIds(parentId);
            const matchingItemIds = new Set();
            for (const collectionId of collectionIds) {
                for (const itemId of await getItemIds(collectionId)) {
                    if (libraryItemIds.has(itemId)) matchingItemIds.add(itemId);
                }
            }
            return splitValues([...matchingItemIds], ",").map(value => ({ CollectionItemIds: value }));
        }
        if (mode === "Artist") {
            const ids = [];
            let startIndex = 0;
            while (true) {
                const data = validatePage(await request("Artists", {
                    ...scope, SearchTerm: term.trim(), StartIndex: startIndex,
                    Limit: 100, EnableImages: false
                }));
                for (const artist of data.Items) {
                    if (!artist || typeof artist.Id !== "string" || !artist.Id) {
                        throw new Error("Jellyfin returned an artist without an ID.");
                    }
                    ids.push(artist.Id);
                }
                startIndex += data.Items.length;
                if (startIndex >= data.TotalRecordCount) break;
                if (!data.Items.length) throw new Error("Jellyfin artist pagination stopped before completion.");
            }
            return splitValues(ids, ",").map(value => ({ ArtistIds: value }));
        }
        if (mode === "Album") {
            const matches = await resolveMatchedEntities(request, mode, term, parentId);
            return splitValues(matches.map(match => match.id), ",").map(value => ({ AlbumIds: value }));
        }
        if (mode === "Language") {
            const needle = term.trim().toLocaleLowerCase();
            const ids = [];
            let startIndex = 0;
            while (true) {
                const data = validatePage(await request("Items", {
                    ...scope, StartIndex: startIndex, Limit: 100,
                    Recursive: true, Fields: "MediaStreams"
                }));
                for (const item of data.Items) {
                    if (!item || typeof item.Id !== "string" || !item.Id) {
                        throw new Error("Jellyfin returned unsupported language metadata.");
                    }
                    const languages = new Set();
                    for (const stream of item.MediaStreams || []) {
                        if (stream && typeof stream.Language === "string" && stream.Language) languages.add(stream.Language);
                    }
                    const aliases = LANGUAGE_ALIASES.get(needle);
                    if ([...languages].some(language => {
                        const normalized = language.trim().toLocaleLowerCase();
                        return aliases ? aliases.includes(normalized) :
                            normalized === needle || (needle.length > 3 && normalized.length > 3 && normalized.includes(needle));
                    })) ids.push(item.Id);
                }
                startIndex += data.Items.length;
                if (startIndex >= data.TotalRecordCount) break;
                if (!data.Items.length) throw new Error("Jellyfin language pagination stopped before completion.");
            }
            return splitValues(ids, ",").map(value => ({ Ids: value }));
        }
        const personTypes = mode === "Actor" ? "Actor,GuestStar" : mode;
        // Verify the requested credit role because people can have multiple roles.
        const matches = await resolveMatchedEntities(request, mode, term, parentId);
        return splitValues(matches.map(match => match.id), ",").map(value => ({ PersonIds: value, PersonTypes: personTypes }));
    }

    function validateSettings(settings) {
        const modes = settings && settings.VisibleFilters;
        if (!Array.isArray(modes) || modes.some(mode => !MODES.includes(mode)) ||
            new Set(modes).size !== modes.length) {
            throw new Error("Jellyfin Enhanced Search returned unsupported filter settings.");
        }
        return [...modes];
    }

    function selectionBehavior(settings) {
        const enabled = settings.Enabled ?? true;
        const allowMultiple = settings.AllowMultipleSelection ?? false;
        const matchMode = settings.MatchMode ?? "OR";
        const defaultSelection = settings.DefaultSelection ?? "Title";
        const showMediaTypeFilter = settings.ShowMediaTypeFilter === undefined ? true : settings.ShowMediaTypeFilter;
        const defaultMediaType = settings.DefaultMediaType === undefined ? "All" : settings.DefaultMediaType;
        if (typeof enabled !== "boolean" || typeof allowMultiple !== "boolean" || !["OR", "AND"].includes(matchMode) ||
            !MODES.includes(defaultSelection) || typeof showMediaTypeFilter !== "boolean" || !MEDIA_TYPES.has(defaultMediaType)) {
            throw new Error("Jellyfin Enhanced Search returned unsupported selection behavior.");
        }
        return { enabled, allowMultiple, matchMode, defaultSelection, showMediaTypeFilter, defaultMediaType };
    }

    function initialSelection(modes, defaultSelection) {
        return modes.includes(defaultSelection) ? defaultSelection : modes[0];
    }

    async function loadSettings(request) {
        try {
            const settings = await request("JellyfinEnhancedSearch/Settings", {});
            const modes = validateSettings(settings);
            return { modes, ...selectionBehavior(settings), notice: "" };
        } catch (error) {
            if (error.status !== 404) throw error;
            return {
                modes: [...MODES],
                enabled: true,
                allowMultiple: false,
                matchMode: "OR",
                defaultSelection: "Title",
                showMediaTypeFilter: true,
                defaultMediaType: "All",
                notice: "Server settings plugin is not installed (HTTP 404). Using default buttons."
            };
        }
    }

    async function resolveSelectionGroups(request, modes, term, parentId, order = MODES) {
        if (!modes.length) throw new Error("Select at least one media search filter.");
        if (modes.some(mode => !MODES.includes(mode))) throw new Error("Unknown media search filter.");
        const metadata = new Map();
        const sharedRequest = (path, params) => {
            if (path === "Items/Filters" || path === "Items/Filters2") {
                if (!metadata.has(path)) metadata.set(path, request(path, params));
                return metadata.get(path);
            }
            return request(path, params);
        };
        const orderedModes = order.filter(mode => modes.includes(mode));
        return mapConcurrent(orderedModes, MAX_CONCURRENT_SEARCHES,
            mode => resolveFilters(sharedRequest, mode, term, parentId));
    }

    async function resolveSelections(request, modes, term, parentId, order = MODES) {
        return (await resolveSelectionGroups(request, modes, term, parentId, order)).flat();
    }

    class MovieSearch {
        constructor(request, filters, parentId, mediaType = "All") {
            if (!MEDIA_TYPES.has(mediaType)) throw new Error("Unknown media type.");
            this.request = request;
            this.filters = filters;
            this.parentId = parentId;
            this.mediaType = mediaType;
            this.groupIndex = 0;
            this.startIndex = 0;
            this.seen = new Set();
        }

        get hasMore() {
            return this.groupIndex < this.filters.length;
        }

        async next() {
            const movies = [];
            while (this.hasMore && movies.length < PAGE_SIZE) {
                const filter = this.filters[this.groupIndex];
                const { CollectionItemIds, ...requestFilter } = filter;
                const collectionIds = CollectionItemIds && new Set(CollectionItemIds.split(","));
                const data = validatePage(await this.request("Items", {
                    // Jellyfin may treat ParentId as a direct parent when Ids is supplied.
                    ...(this.parentId && !CollectionItemIds ? { ParentId: this.parentId } : {}),
                    ...requestFilter,
                    ...(CollectionItemIds ? { Ids: CollectionItemIds } : {}),
                    Fields: filter.PersonIds ? "People,PrimaryImageAspectRatio" : "PrimaryImageAspectRatio",
                    ...(this.mediaType !== "All" && this.mediaType !== "Other"
                        ? { IncludeItemTypes: MEDIA_TYPES.get(this.mediaType).join(",") } : {}),
                    ExcludeItemTypes: ["Folder", "CollectionFolder", "UserRootFolder", "UserView", "Person", "Genre", "MusicGenre", "Studio",
                        ...(this.mediaType === "Other" ? CATEGORIZED_TYPES : [])].join(","),
                    Recursive: true,
                    SortBy: "SortName", SortOrder: "Ascending",
                    StartIndex: this.startIndex, Limit: PAGE_SIZE - movies.length,
                    EnableTotalRecordCount: true, EnableImages: true,
                    ImageTypeLimit: 1, EnableImageTypes: "Primary"
                }));
                for (const movie of data.Items) {
                    if (!movie || typeof movie.Type !== "string" || !movie.Type || typeof movie.Id !== "string" ||
                        !movie.Id || typeof movie.Name !== "string") {
                        throw new Error("Jellyfin returned an unsupported media result.");
                    }
                    if (this.mediaType === "Other" ? CATEGORIZED_TYPES.includes(movie.Type) :
                        this.mediaType !== "All" && !MEDIA_TYPES.get(this.mediaType).includes(movie.Type)) continue;
                    if (collectionIds && !collectionIds.has(movie.Id)) continue;
                    if (filter.PersonIds) {
                        if (!Array.isArray(movie.People)) {
                            throw new Error("Jellyfin did not return media credits for role verification.");
                        }
                        const ids = new Set(filter.PersonIds.split(",").map(id => id.replaceAll("-", "").toLowerCase()));
                        const roles = filter.PersonTypes.split(",");
                        // Some server versions ignore PersonTypes when filtering by PersonIds.
                        if (!movie.People.some(person => typeof person.Id === "string" &&
                            ids.has(person.Id.replaceAll("-", "").toLowerCase()) && roles.includes(person.Type))) {
                            continue;
                        }
                    }
                    if (!this.seen.has(movie.Id)) {
                        this.seen.add(movie.Id);
                        movies.push(movie);
                    }
                }
                this.startIndex += data.Items.length;
                if (this.startIndex >= data.TotalRecordCount) {
                    this.groupIndex++;
                    this.startIndex = 0;
                } else if (!data.Items.length) {
                    throw new Error("Jellyfin media pagination stopped before completion.");
                }
            }
            return movies;
        }
    }

    class AndMovieSearch {
        constructor(request, groups, parentId, mediaType = "All") {
            this.searches = groups.map(filters => new MovieSearch(request, filters, parentId, mediaType));
            this.done = !groups.length || groups.some(filters => !filters.length);
            this.matches = undefined;
        }

        get hasMore() {
            return !this.done;
        }

        async next() {
            if (this.done) return [];
            // Each field can have several OR groups. Intersect their complete, role-verified
            // media sets instead of combining parameters (which mispairs actors/directors).
            if (!this.matches) {
                let intersection;
                for (const search of this.searches.slice(1)) {
                    const ids = new Set();
                    while (search.hasMore) {
                        for (const movie of await search.next()) ids.add(movie.Id);
                    }
                    intersection = intersection === undefined
                        ? ids : new Set([...intersection].filter(id => ids.has(id)));
                    if (!intersection.size) {
                        this.done = true;
                        return [];
                    }
                }
                this.matches = intersection;
            }
            const first = this.searches[0];
            const movies = [];
            // Keep a buffer because a source page can contain more than the remaining
            // result slots after nonmatching movies have been skipped.
            while (movies.length < PAGE_SIZE) {
                if (!this.buffer?.length) {
                    if (!first.hasMore) break;
                    this.buffer = (await first.next()).filter(movie => !this.matches || this.matches.has(movie.Id));
                }
                movies.push(...this.buffer.splice(0, PAGE_SIZE - movies.length));
            }
            this.done = !first.hasMore && !this.buffer?.length;
            return movies;
        }
    }

    async function searchMatchedEntities(request, entities, parentId, onPage, isCurrent, mediaType = "All") {
        let failed = false;
        try {
            await mapConcurrent(entities, MAX_CONCURRENT_SEARCHES, async entity => {
                const search = new MovieSearch(request, entity.filters, parentId, mediaType);
                while (!failed && isCurrent() && search.hasMore) {
                    const items = await search.next();
                    if (failed || !isCurrent()) return;
                    if (items.length) onPage(entity, items);
                }
            });
        } catch (error) {
            failed = true;
            throw error;
        }
    }

    function mediaCardShape(item) {
        const ratio = item.PrimaryImageAspectRatio;
        if (Number.isFinite(ratio)) {
            if (ratio >= 3) return "banner";
            if (ratio >= 1.33) return "backdrop";
            if (ratio > 0.8) return "square";
        }
        return "portrait";
    }

    function cardYearText(item) {
        return item.ProductionYear === undefined || item.ProductionYear === null
            ? ""
            : String(item.ProductionYear);
    }

    const core = { MODES, MEDIA_TYPES, resolveFilters, resolveSelections, resolveSelectionGroups, resolveMatchedEntities, resolveMatchedMetadata, resolveMatchedMetadataEntities, groupMatchedMedia, MatchedMediaGroups, matchedResultsStatus, mapConcurrent, SectionPages, MovieSearch, AndMovieSearch, searchMatchedEntities, createRequest, splitValues, validateSettings, loadSettings, selectionBehavior, initialSelection, groupMedia, mediaCardShape, cardYearText };
    if (typeof module === "object" && module.exports) {
        module.exports = core;
        return;
    }

    if (window.JellyfinEnhancedSearch || window.JellyDiscover) return;

    const style = document.createElement("style");
    style.textContent = `
        .jd-native { display: none !important; }
        .jd-controls { max-width: 60em; margin: .9em auto 0; }
        .jd-control-row { display: flex; flex-direction: column; justify-content: center; align-items: center; gap: .5em; }
        .jd-buttons { display: flex; flex: 0 1 auto; min-width: 0; flex-wrap: wrap; justify-content: center; gap: .5em; }
        .jd-media-type-wrap { display: inline-grid; position: relative; font: inherit; }
        .jd-media-type-wrap[hidden] { display: none; }
        .jd-media-type-width { visibility: hidden; white-space: pre; padding: .5em 1.5em .5em .5em; }
        .jd-media-type-wrap::after { content: ""; position: absolute; right: .5em; top: 50%;
            border: .3em solid transparent; border-top-color: currentColor; transform: translateY(-20%); pointer-events: none; }
        .jd-media-type { position: absolute; inset: 0; width: 100%; color: inherit; background: transparent;
            border: 0; appearance: none; padding: .5em 1.5em .5em .5em; font: inherit; cursor: pointer; }
        .jd-media-type option { color: #eee; background: #303030; }
        .jd-media-type:focus-visible { outline: 3px solid #00a4dc; outline-offset: 3px; }
        .jd-filter { border: 1px solid currentColor; border-radius: 1.5em; padding: .5em 1em;
            color: inherit; background: transparent; cursor: pointer; font: inherit; }
        .jd-filter[aria-pressed="true"] { background: #006f91; color: white; border-color: #006f91; }
        .jd-filter:focus-visible { outline: 3px solid #00a4dc; outline-offset: 3px; }
        .jd-results a:focus-visible { outline: 3px solid #00a4dc !important; outline-offset: 3px; }
        .jd-help { font-size: .9em; margin: .8em 0; text-align: center; }
        .jd-results { padding-top: 1em; padding-bottom: 5em; }
        .jd-results[aria-busy="true"] .jd-search-status::before {
            content: ""; display: inline-block; width: .9em; height: .9em; margin-right: .55em;
            border: .15em solid currentColor; border-right-color: transparent; border-radius: 50%;
            vertical-align: -.15em; animation: jd-spin .8s linear infinite;
        }
        @keyframes jd-spin { to { transform: rotate(360deg); } }
        @media (prefers-reduced-motion: reduce) {
            .jd-results[aria-busy="true"] .jd-search-status::before { animation: none; }
        }
        .jd-media-section { margin-top: 1.5em; }
        .jd-section-title { text-align: left; margin: 0 0 .8em; }
        .jd-match-group { width: 100%; }
        .jd-match-title { margin: 0 0 .65em; font-size: 1.15em; }
        .jd-load-more { text-align: center; margin: 1em 0; width: 100%; }
        .jd-person-portrait { cursor: default; }
        .jd-song-list { display: flex; flex-direction: column; border: 1px solid #333; border-radius: 8px; overflow: hidden; background: rgba(255,255,255,.025); }
        .jd-song-row { display: grid; grid-template-columns: minmax(0,1fr) minmax(180px,.35fr) 48px; align-items: center; min-height: 56px; padding: 8px 14px; border-bottom: 1px solid #2b2b2b; text-decoration: none; color: inherit; }
        .jd-song-row:last-child { border-bottom: 0; }
        .jd-song-row:hover { background: rgba(255,255,255,.05); }
        .jd-song-title { font-weight: 600; }
        .jd-song-artist { color: #aaa; font-size: .9em; margin-top: 3px; }
        .jd-song-album { color: #bbb; font-size: .92em; }
        .jd-song-duration { text-align: right; color: #bbb; font-size: .9em; }
        @media (max-width: 600px) { .jd-song-row { grid-template-columns: minmax(0,1fr) 48px; } .jd-song-album { display: none; } }
    `;
    document.head.append(style);

    function element(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function currentScope() {
        const route = new URL(window.location.href);
        const hashQuery = route.hash.indexOf("?");
        const params = hashQuery < 0 ? route.searchParams : new URLSearchParams(route.hash.slice(hashQuery + 1));
        return params.get("parentId") || undefined;
    }

    let active;
    let disabled = false;

    function mount(page, input, fields) {
        const controls = element("div", "jd-controls");
        const buttons = element("div", "jd-buttons");
        buttons.setAttribute("role", "group");
        buttons.setAttribute("aria-label", "Search media by");
        const controlRow = element("div", "jd-control-row");
        const mediaTypeWrap = element("span", "jd-media-type-wrap");
        const mediaTypeWidth = element("span", "jd-media-type-width", "All");
        mediaTypeWidth.setAttribute("aria-hidden", "true");
        const mediaTypeSelect = element("select", "jd-media-type");
        mediaTypeSelect.setAttribute("aria-label", "Media type");
        for (const name of MEDIA_TYPES.keys()) {
            const option = element("option", "", name);
            option.value = name;
            mediaTypeSelect.append(option);
        }
        mediaTypeWrap.hidden = true;
        mediaTypeWrap.append(mediaTypeWidth, mediaTypeSelect);
        controlRow.append(mediaTypeWrap, buttons);
        const settingsNotice = element("p", "jd-help");
        const retrySettings = element("button", "jd-filter", "Retry loading settings");
        retrySettings.type = "button";
        retrySettings.hidden = true;
        controls.append(controlRow, settingsNotice, retrySettings);
        fields.append(controls);

        const results = element("section", "jd-results padded-left padded-right");
        results.setAttribute("aria-label", "Jellyfin Enhanced Search media results");
        const status = element("p", "jd-help jd-search-status");
        status.setAttribute("role", "status");
        status.setAttribute("aria-live", "polite");
        const groups = element("div", "jd-groups");
        const sections = new Map();
        results.append(status, groups);
        fields.after(results);

        let visibleModes = [];
        let enabled = false;
        let allowMultiple = false;
        const idleMessage = () => allowMultiple ? "Select one or more filters." : "Choose one filter to search media.";
        let matchMode = "OR";
        let settingsReady = false;
        const settingsController = new AbortController();
        const selectedModes = new Set();
        const modeLabel = () => visibleModes.filter(mode => selectedModes.has(mode)).join(matchMode === "AND" ? " and " : " or ").toLowerCase();
        let timer;
        let controller;
        let search;
        let generation = 0;
        let displayed = 0;
        let updateStatus;
        let lastValue = input.value;
        let lastScope = currentScope();
        const hidden = new Set();

        function hideNative() {
            if (!settingsReady || !enabled || !visibleModes.length) return;
            for (const child of fields.parentElement.children) {
                if (child !== fields && child !== results && !hidden.has(child)) {
                    child.classList.add("jd-native");
                    hidden.add(child);
                }
            }
        }

        function showMovie(movie, client) {
            const params = new URLSearchParams({ id: movie.Id, serverId: client.serverId() });
            const shape = mediaCardShape(movie);
            const card = element("div", `card ${shape}Card card-hoverable${["MusicAlbum", "MusicArtist"].includes(movie.Type) ? "" : " card-withuserdata"}`);
            card.dataset.id = movie.Id;
            card.dataset.type = movie.Type;
            card.dataset.serverid = client.serverId();
            card.dataset.mediatype = movie.MediaType || "";
            card.dataset.isfolder = String(movie.IsFolder === true);
            card.dataset.positionticks = String(movie.UserData?.PlaybackPositionTicks || 0);
            const box = element("div", "cardBox");
            const scalable = element("div", "cardScalable");
            const padder = element("div", `cardPadder cardPadder-${shape}`);
            const image = element("a", "cardImageContainer cardContent itemAction");
            const detailsUrl = `#/details?${params}`;
            image.href = detailsUrl;
            image.dataset.action = "link";
            image.setAttribute("aria-label", movie.Name);
            image.setAttribute("role", "img");
            if (movie.ImageTags && movie.ImageTags.Primary) {
                image.classList.add("coveredImage");
                image.style.backgroundImage = `url("${client.getUrl(`Items/${encodeURIComponent(movie.Id)}/Images/Primary`, {
                    MaxWidth: 300, Quality: 90, Tag: movie.ImageTags.Primary
                })}")`;
            } else {
                image.classList.add("defaultCardBackground", "defaultCardBackground1");
                image.append(element("div", "cardText cardDefaultText", movie.Name));
            }

            const hoverMenu = element("div", "cardOverlayContainer itemAction");
            hoverMenu.dataset.action = "link";
            const hoverLink = element("a", "cardImageContainer");
            hoverLink.href = detailsUrl;
            hoverLink.setAttribute("aria-label", movie.Name);
            const buttonClass = "cardOverlayButton cardOverlayButton-hover itemAction paper-icon-button-light";
            const playButton = element("button", `${buttonClass} cardOverlayFab-primary`);
            playButton.type = "button";
            playButton.setAttribute("is", "paper-icon-button-light");
            playButton.dataset.action = "resume";
            playButton.title = "Play";
            playButton.setAttribute("aria-label", `Play ${movie.Name}`);
            playButton.append(element("span", "material-icons cardOverlayButtonIcon cardOverlayButtonIcon-hover play_arrow"));

            const userData = movie.UserData || {};
            const buttonWrapper = element("div");
            buttonWrapper.innerHTML = '<button is="emby-playstatebutton"></button><button is="emby-ratingbutton"></button>';
            const playedButton = buttonWrapper.firstElementChild;
            const favoriteButton = buttonWrapper.lastElementChild;
            playedButton.className = buttonClass;
            playedButton.type = "button";
            playedButton.setAttribute("is", "emby-playstatebutton");
            playedButton.dataset.action = "none";
            playedButton.dataset.id = movie.Id;
            playedButton.dataset.serverid = client.serverId();
            playedButton.dataset.itemtype = movie.Type;
            playedButton.dataset.played = String(Boolean(userData.Played));
            playedButton.title = userData.Played ? "Mark as unwatched" : "Mark as watched";
            playedButton.setAttribute("aria-label", `${playedButton.title}: ${movie.Name}`);
            playedButton.append(element("span", "material-icons cardOverlayButtonIcon cardOverlayButtonIcon-hover check"));

            favoriteButton.className = buttonClass;
            favoriteButton.type = "button";
            favoriteButton.setAttribute("is", "emby-ratingbutton");
            favoriteButton.dataset.action = "none";
            favoriteButton.dataset.id = movie.Id;
            favoriteButton.dataset.serverid = client.serverId();
            favoriteButton.dataset.isfavorite = String(Boolean(userData.IsFavorite));
            favoriteButton.title = userData.IsFavorite ? "Remove from favorites" : "Add to favorites";
            favoriteButton.setAttribute("aria-label", `${favoriteButton.title}: ${movie.Name}`);
            favoriteButton.append(element("span", "material-icons cardOverlayButtonIcon cardOverlayButtonIcon-hover favorite"));

            const moreButton = element("button", "cardOverlayButton cardOverlayButton-hover itemAction paper-icon-button-light");
            moreButton.type = "button";
            moreButton.setAttribute("is", "paper-icon-button-light");
            moreButton.dataset.action = "menu";
            moreButton.title = "More";
            moreButton.setAttribute("aria-label", `More options for ${movie.Name}`);
            moreButton.append(element("span", "material-icons cardOverlayButtonIcon cardOverlayButtonIcon-hover more_vert"));
            const hoverButtons = element("div", "cardOverlayButton-br flex");
            hoverButtons.append(playedButton, favoriteButton, moreButton);
            hoverMenu.append(hoverLink, playButton, hoverButtons);
            scalable.append(padder, image, hoverMenu);
            const footer = element("div", "cardFooter cardFooter-transparent");
            const title = element("div", "cardText cardTextCentered");
            const titleLink = element("a", "itemAction textActionButton", movie.Name);
            titleLink.href = detailsUrl;
            titleLink.dataset.action = "link";
            title.append(titleLink);
            footer.append(title);
            const year = cardYearText(movie);
            if (year) footer.append(element("div", "cardText cardTextCentered cardText-secondary", year));
            box.append(scalable, footer);
            card.append(box);
            return card;
        }

        function showPersonPortrait(person, client) {
            const card = element("div", "card portraitCard card-hoverable jd-person-portrait");
            const box = element("div", "cardBox");
            const scalable = element("div", "cardScalable");
            const padder = element("div", "cardPadder cardPadder-portrait");
            const image = element("div", "cardImageContainer cardContent");
            image.setAttribute("role", "img");
            image.setAttribute("aria-label", `${person.name} portrait`);
            if (person.imageTag) {
                image.classList.add("coveredImage");
                image.style.backgroundImage = `url("${client.getUrl(`Items/${encodeURIComponent(person.id)}/Images/Primary`, {
                    MaxWidth: 300, Quality: 90, Tag: person.imageTag
                })}")`;
            } else {
                image.classList.add("defaultCardBackground", "defaultCardBackground1");
                image.append(element("div", "cardText cardDefaultText", person.name));
            }
            scalable.append(padder, image);
            box.append(scalable);
            card.append(box);
            return card;
        }

        function clearResults() {
            groups.replaceChildren();
            sections.clear();
            updateStatus = undefined;
        }

        function formatSongDuration(ticks) {
            if (!Number.isFinite(ticks) || ticks <= 0) return "";
            const seconds = Math.round(ticks / 10000000);
            const hours = Math.floor(seconds / 3600);
            const minutes = Math.floor((seconds % 3600) / 60);
            const remaining = seconds % 60;
            return hours
                ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remaining).padStart(2, "0")}`
                : `${minutes}:${String(remaining).padStart(2, "0")}`;
        }

        function showSong(song, client) {
            const params = new URLSearchParams({ id: song.Id, serverId: client.serverId() });
            const row = element("a", "jd-song-row");
            row.href = `#/details?${params}`;
            const titleBlock = element("div");
            titleBlock.append(element("div", "jd-song-title", song.Name));
            const artist = song.AlbumArtist || (Array.isArray(song.Artists) ? song.Artists.join(", ") : "") || song.Artist || "";
            titleBlock.append(element("div", "jd-song-artist", artist));
            const album = element("div", "jd-song-album", song.Album || "");
            const duration = element("div", "jd-song-duration", formatSongDuration(song.RunTimeTicks));
            row.append(titleBlock, album, duration);
            return row;
        }

        function sectionFor(group) {
            let section = sections.get(group.type);
            if (!section) {
                const container = element("section", "jd-media-section");
                container.dataset.mediaType = group.type;
                container.setAttribute("aria-label", group.label);
                const heading = element("h2", "jd-section-title", group.label);
                let content;
                if (group.type === "Audio") {
                    content = element("div", "jd-song-list");
                } else {
                    // Jellyfin registers shortcut handlers on this customized built-in element.
                    const wrapper = element("div");
                    wrapper.innerHTML = '<div is="emby-itemscontainer" data-multiselect="false" class="itemsContainer vertical-wrap padded-left padded-right"></div>';
                    content = wrapper.firstElementChild;
                    content.notifyRefreshNeeded = inForeground => {
                        if (inForeground === true && content.isConnected) schedule(true);
                    };
                }
                const moreContainer = element("div", "jd-load-more");
                const moreButton = element("button", "jd-filter", "Load more");
                moreButton.type = "button";
                moreButton.setAttribute("aria-label", `Load more ${group.label}`);
                moreContainer.hidden = true;
                moreContainer.append(moreButton);
                container.append(heading, content, moreContainer);
                const next = [...groups.children].find(child =>
                    compareMediaTypes(group.type, child.dataset.mediaType) < 0);
                groups.insertBefore(container, next || null);
                section = { content, moreContainer, pages: new SectionPages(), subgroups: new Map() };
                moreButton.addEventListener("click", () => {
                    if (section.renderMatched) {
                        section.pages.limit += SECTION_PAGE_SIZE;
                        section.renderMatched();
                    } else {
                        renderEntries(section, section.pages.more(), group.type, section.client);
                    }
                    section.moreContainer.hidden = section.matchedGroup
                        ? section.pages.shown >= section.matchedGroup.total : !section.pages.hasMore;
                    if (updateStatus) updateStatus();
                });
                sections.set(group.type, section);
            }
            return section;
        }

        function renderEntries(section, entries, type, client) {
            for (const entry of entries) {
                let target = section.content;
                if (entry.match) {
                    target = section.subgroups.get(entry.match.id);
                    if (!target) {
                        const subgroup = element("div", "jd-match-group");
                        subgroup.append(element("h3", "jd-match-title", entry.showCount
                            ? `${entry.match.name} (${entry.match.count})` : entry.match.name));
                        target = type === "Audio"
                            ? element("div", "jd-song-list")
                            : element("div", "itemsContainer vertical-wrap padded-left padded-right");
                        if (entry.showPersonPortraits && type !== "Audio") {
                            target.append(showPersonPortrait(entry.match, client));
                        }
                        subgroup.append(target);
                        section.content.append(subgroup);
                        section.subgroups.set(entry.match.id, target);
                    }
                }
                target.append(type === "Audio" ? showSong(entry.item, client) : showMovie(entry.item, client));
            }
            displayed += entries.length;
        }

        function enqueue(section, entries, type, client) {
            section.client = client;
            renderEntries(section, section.pages.add(entries), type, client);
            section.moreContainer.hidden = !section.pages.hasMore;
        }

        function appendMedia(items, client) {
            for (const group of groupMedia(items)) {
                enqueue(sectionFor(group), group.items.map(item => ({ item })), group.type, client);
            }
        }

        function syncMatchedMedia(groupsToUpdate, matchedGroups, client, showCount, showPersonPortraits) {
            for (const group of groupsToUpdate) {
                const section = sectionFor(group);
                section.matchedGroup = group;
                section.renderMatched = () => syncMatchedMedia([group], matchedGroups, client, showCount, showPersonPortraits);
                const previousShown = section.pages.shown;
                const visible = matchedGroups.visible(group, section.pages.limit);
                section.pages.shown = Math.min(group.total, section.pages.limit);
                displayed += section.pages.shown - previousShown;
                const visibleGroups = new Map(visible.map(({ match, items }) => [match.id, { match, items }]));
                for (const [id, subgroup] of section.subgroups) {
                    if (!visibleGroups.has(id)) {
                        subgroup.container.remove();
                        section.subgroups.delete(id);
                    }
                }
                let position = 0;
                for (const [id, { match, items }] of visibleGroups) {
                    let subgroup = section.subgroups.get(id);
                    if (!subgroup) {
                        const container = element("div", "jd-match-group");
                        const heading = element("h3", "jd-match-title");
                        const target = group.type === "Audio" ? element("div", "jd-song-list")
                            : element("div", "itemsContainer vertical-wrap padded-left padded-right");
                        if (showPersonPortraits && group.type !== "Audio") {
                            target.append(showPersonPortrait(match, client));
                        }
                        container.append(heading, target);
                        subgroup = { container, heading, target, cards: new Map(), visibleCount: 0 };
                        section.subgroups.set(id, subgroup);
                    }
                    const title = showCount ? `${match.name} (${match.count})` : match.name;
                    if (subgroup.heading.textContent !== title) subgroup.heading.textContent = title;
                    for (let index = items.length; index < subgroup.visibleCount; index++) {
                        const itemId = match.items[index].Id;
                        subgroup.cards.get(itemId).remove();
                        subgroup.cards.delete(itemId);
                    }
                    for (let index = subgroup.visibleCount; index < items.length; index++) {
                        const item = items[index];
                        const card = group.type === "Audio" ? showSong(item, client) : showMovie(item, client);
                        subgroup.cards.set(item.Id, card);
                        subgroup.target.append(card);
                    }
                    subgroup.visibleCount = items.length;
                    const current = section.content.children[position++];
                    if (current !== subgroup.container) section.content.insertBefore(subgroup.container, current || null);
                }
                section.moreContainer.hidden = section.pages.shown >= group.total;
            }
        }

        async function loadMatchedAll(id, client, request, mode, term, parentId) {
            results.setAttribute("aria-busy", "true");
            status.textContent = "Searching media...";
            clearResults();
            try {
                const hasNamedSubsections = ["Genre", "Tag", "Studio"].includes(mode);
                const entities = mode === "Genre" || mode === "Tag"
                    ? await resolveMatchedMetadataEntities(request, mode, term, parentId)
                    : await resolveMatchedEntities(request, mode, term, parentId);
                const matches = new MatchedMediaGroups(!hasNamedSubsections);
                let complete = false;
                updateStatus = () => {
                    const matchedCount = matches.entities.size;
                    if (!complete) {
                        status.textContent = displayed
                            ? `Searching media... ${displayed} media item${displayed === 1 ? "" : "s"} shown so far.`
                            : "Searching media...";
                        return;
                    }
                    status.textContent = displayed
                        ? matchedResultsStatus(displayed, matchedCount, mode, term)
                        : `No media found for ${modeLabel()} "${term}".`;
                };
                await searchMatchedEntities(request, entities, parentId, (entity, items) => {
                    const changed = matches.add(entity, items);
                    syncMatchedMedia(changed, matches, client, !hasNamedSubsections,
                        mode === "Actor" || mode === "Director" || mode === "Writer");
                    updateStatus();
                }, () => id === generation, mediaTypeSelect.value);
                if (id !== generation) return;
                complete = true;
                updateStatus();
            } catch (error) {
                if (id !== generation || error.name === "AbortError") return;
                updateStatus = undefined;
                status.textContent = `Jellyfin Enhanced Search: ${error.message} Change the search or choose a filter to retry.`;
                console.error("[Jellyfin Enhanced Search] Media search failed.", error);
            } finally {
                if (id === generation) results.setAttribute("aria-busy", "false");
            }
        }

        async function loadAll(id, client) {
            results.setAttribute("aria-busy", "true");
            status.textContent = "Searching media...";
            clearResults();
            const term = input.value.trim();
            let complete = false;
            updateStatus = () => {
                if (!complete) {
                    status.textContent = displayed
                        ? `Searching media... ${displayed} media item${displayed === 1 ? "" : "s"} shown so far.`
                        : "Searching media...";
                    return;
                }
                status.textContent = displayed
                    ? `${displayed} media item${displayed === 1 ? "" : "s"} shown for ${modeLabel()} "${term}".`
                    : `No media found for ${modeLabel()} "${term}".`;
            };
            try {
                while (search.hasMore) {
                    const movies = await search.next();
                    if (id !== generation) return;
                    appendMedia(movies, client);
                    updateStatus();
                }
                if (id !== generation) return;
                complete = true;
                updateStatus();
            } catch (error) {
                if (id !== generation || error.name === "AbortError") return;
                updateStatus = undefined;
                status.textContent = `Jellyfin Enhanced Search: ${error.message} Change the search or choose a filter to retry.`;
                console.error("[Jellyfin Enhanced Search] Media search failed.", error);
            } finally {
                if (id === generation) results.setAttribute("aria-busy", "false");
            }
        }

        async function run(id) {
            controller = new AbortController();
            const term = input.value.trim();
            if (!settingsReady || !visibleModes.length) {
                status.textContent = settingsReady ? "" : "Load server settings before searching.";
                results.setAttribute("aria-busy", "false");
                return;
            }
            if (!selectedModes.size) {
                status.textContent = term ? "" : idleMessage();
                results.setAttribute("aria-busy", "false");
                return;
            }
            if (!term) {
                status.textContent = idleMessage();
                results.setAttribute("aria-busy", "false");
                return;
            }
            try {
                const client = window.ApiClient;
                if (!client || typeof client.serverId !== "function") {
                    throw new Error("This web client does not expose Jellyfin's API client.");
                }
                const request = createRequest(client, window.fetch.bind(window), controller.signal);
                const selectedMode = [...selectedModes][0];
                if (selectedModes.size === 1 && ["Album", "Actor", "Director", "Writer", "Studio", "Genre", "Tag"].includes(selectedMode)) {
                    await loadMatchedAll(id, client, request, selectedMode, term, currentScope());
                    return;
                }
                const groups = await resolveSelectionGroups(request, [...selectedModes], term, currentScope(), visibleModes);
                if (id !== generation) return;
                search = matchMode === "AND" && groups.length > 1
                    ? new AndMovieSearch(request, groups, currentScope(), mediaTypeSelect.value)
                    : new MovieSearch(request, groups.flat(), currentScope(), mediaTypeSelect.value);
                await loadAll(id, client);
            } catch (error) {
                if (id !== generation || error.name === "AbortError") return;
                results.setAttribute("aria-busy", "false");
                status.textContent = `Jellyfin Enhanced Search: ${error.message} Change the search or choose a filter to retry.`;
                console.error("[Jellyfin Enhanced Search] Search setup failed.", error);
            }
        }

        function schedule(immediate = false) {
            if (!settingsReady || !enabled || !visibleModes.length) return;
            clearTimeout(timer);
            if (controller) controller.abort();
            generation++;
            const id = generation;
            search = undefined;
            displayed = 0;
            clearResults();
            const searching = Boolean(input.value.trim() && selectedModes.size);
            results.setAttribute("aria-busy", String(searching));
            status.textContent = searching ? "Searching media..." : input.value.trim() ? "" : idleMessage();
            timer = setTimeout(() => run(id), immediate ? 0 : 350);
        }

        async function initializeSettings() {
            retrySettings.hidden = true;
            settingsNotice.textContent = "Loading server settings...";
            try {
                const request = createRequest(window.ApiClient, window.fetch.bind(window), settingsController.signal);
                const settings = await loadSettings(request);
                if (settingsController.signal.aborted) return;
                enabled = settings.enabled;
                visibleModes = settings.modes;
                allowMultiple = settings.allowMultiple;
                matchMode = settings.matchMode;
                mediaTypeWrap.hidden = !settings.showMediaTypeFilter;
                mediaTypeSelect.value = settings.showMediaTypeFilter ? settings.defaultMediaType : "All";
                mediaTypeWidth.textContent = mediaTypeSelect.value;
                selectedModes.clear();
                if (visibleModes.length) {
                    selectedModes.add(initialSelection(visibleModes, settings.defaultSelection));
                }
                buttons.replaceChildren();
                for (const name of visibleModes) {
                    const button = element("button", "jd-filter", name);
                    button.type = "button";
                    button.setAttribute("aria-pressed", String(selectedModes.has(name)));
                    button.addEventListener("click", () => {
                        if (!allowMultiple) {
                            selectedModes.clear();
                            selectedModes.add(name);
                        } else if (selectedModes.has(name)) selectedModes.delete(name);
                        else selectedModes.add(name);
                        for (const other of buttons.children) {
                            other.setAttribute("aria-pressed", String(selectedModes.has(other.textContent)));
                        }
                        schedule(true);
                    });
                    buttons.append(button);
                }
                settingsReady = true;
                settingsNotice.textContent = settings.notice;
                if (settings.notice) console.warn("[Jellyfin Enhanced Search]", settings.notice);
                controls.hidden = !enabled || !visibleModes.length;
                results.hidden = !enabled || !visibleModes.length;
                if (!enabled || !visibleModes.length) status.textContent = "";
                hideNative();
                schedule(true);
            } catch (error) {
                if (error.name === "AbortError") return;
                settingsNotice.textContent = `Jellyfin Enhanced Search: ${error.message} Native search remains available.`;
                retrySettings.hidden = false;
                console.error("[Jellyfin Enhanced Search] Settings load failed.", error);
            }
        }
        retrySettings.addEventListener("click", initializeSettings);
        mediaTypeSelect.addEventListener("change", () => {
            mediaTypeWidth.textContent = mediaTypeSelect.value;
            schedule(true);
        });

        const onInput = event => {
            lastValue = input.value;
            if (!settingsReady || !enabled || !visibleModes.length) return;
            if (!event.isComposing) {
                schedule();
            } else {
                clearTimeout(timer);
                if (controller) controller.abort();
                generation++;
                search = undefined;
                clearResults();
                    status.textContent = "";
                results.setAttribute("aria-busy", "false");
            }
        };
        const onCompositionEnd = () => schedule();
        const onKey = event => {
            if (settingsReady && enabled && visibleModes.length && event.key === "Enter" && !event.isComposing) {
                event.preventDefault();
                schedule(true);
            }
        };
        input.addEventListener("input", onInput);
        input.addEventListener("compositionend", onCompositionEnd);
        input.addEventListener("keydown", onKey);

        initializeSettings();
        return {
            page, input, fields, controls,
            sync() {
                hideNative();
                const scope = currentScope();
                // Also handle Jellyfin's on-screen keyboard and history-driven input updates.
                if (lastValue !== input.value || lastScope !== scope) {
                    lastValue = input.value;
                    lastScope = scope;
                    schedule();
                }
            },
            destroy() {
                generation++;
                clearTimeout(timer);
                settingsController.abort();
                if (controller) controller.abort();
                input.removeEventListener("input", onInput);
                input.removeEventListener("compositionend", onCompositionEnd);
                input.removeEventListener("keydown", onKey);
                controls.remove();
                results.remove();
                for (const child of hidden) child.classList.remove("jd-native");
            }
        };
    }

    let pending = false;
    function refresh() {
        pending = false;
        if (disabled) return;
        const page = document.querySelector('#searchPage:not(.hide):not([hidden])');
        const input = page && page.querySelector("#searchTextInput, .searchfields-txtSearch");
        const fields = input && input.closest(".searchFields");
        if (active && (active.page !== page || active.input !== input ||
            active.fields !== fields || !active.controls.isConnected)) {
            active.destroy();
            active = undefined;
        }
        if (!active && input && fields) active = mount(page, input, fields);
        if (active) active.sync();
    }

    function queueRefresh() {
        if (!pending && !disabled) {
            pending = true;
            requestAnimationFrame(refresh);
        }
    }

    const observer = new MutationObserver(records => {
        // Ignore our own status/cards updates, avoiding a mutation/search feedback loop.
        if (records.some(record => !record.target.closest?.(".jd-results, .jd-controls"))) queueRefresh();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    window.addEventListener("hashchange", queueRefresh);
    window.addEventListener("popstate", queueRefresh);
    document.addEventListener("viewshow", queueRefresh);
    window.JellyfinEnhancedSearch = window.JellyDiscover = {
        version: "1.1.0",
        disable() {
            disabled = true;
            observer.disconnect();
            window.removeEventListener("hashchange", queueRefresh);
            window.removeEventListener("popstate", queueRefresh);
            document.removeEventListener("viewshow", queueRefresh);
            if (active) active.destroy();
            style.remove();
            if (window.JellyDiscover === window.JellyfinEnhancedSearch) delete window.JellyDiscover;
            delete window.JellyfinEnhancedSearch;
        }
    };
    queueRefresh();
})();
