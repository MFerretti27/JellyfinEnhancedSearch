"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { MODES, validateSettings, selectionBehavior } = require("../../web/jellyfinenhancedsearch.js");

let settings = { Enabled: true, VisibleFilters: [...MODES], AllowMultipleSelection: false, MatchMode: "OR" };

const movies = [
    { Id: "alien", Name: "Alien", Type: "Movie", ProductionYear: 1979, Genres: ["Science Fiction", "Action", "Anime"], Tags: ["Space", "Space Opera"], StudioIds: ["columbia"], ParentIds: ["collection-1", "library-1"], UserData: { Played: false, IsFavorite: false }, MediaStreams: [{ Language: "eng" }], People: [{ Id: "sigourney", Role: "Actor" }, { Id: "ridley", Role: "Director" }, { Id: "dan", Role: "Writer" }] },
    { Id: "blade", Name: "Blade Runner", Type: "Movie", ProductionYear: 1982, Genres: ["Science Fiction"], Tags: ["Dystopia"], StudioIds: ["columbia"], ParentIds: ["collection-1", "collection-2", "library-2"], UserData: { Played: true, IsFavorite: true }, People: [{ Id: "harrison", Role: "Actor" }, { Id: "ridley", Role: "Director" }] },
    { Id: "cameo", Name: "Director Cameo", Type: "Movie", Genres: ["Comedy"], Tags: ["Cameo"], StudioIds: ["paramount"], People: [{ Id: "ridley", Role: "Actor" }, { Id: "dan", Role: "Actor" }] },
    { Id: "studio-1", Name: "Columbia Pictures", Type: "Studio", Genres: ["Drama"], Tags: ["Studio"] },
    { Id: "collection-1", Name: "Space Collection", Type: "BoxSet", Genres: ["Adventure"], Tags: ["Collection"] },
    { Id: "collection-2", Name: "Dystopia Collection", Type: "BoxSet", Genres: ["Adventure"], Tags: ["Collection"] },
    { Id: "artist-1", Name: "David Bowie", Type: "MusicArtist", Genres: ["Rock"], Tags: ["Artist"] },
    { Id: "artist-2", Name: "Other Artist", Type: "MusicArtist", Genres: ["Rock"], Tags: ["Artist"] },
    { Id: "album-1", Name: "Heroes", Type: "MusicAlbum", Genres: ["Rock"], Tags: ["Album"], ArtistIds: ["artist-1"] },
    { Id: "album-2", Name: "Other Album", Type: "MusicAlbum", Genres: ["Rock"], Tags: ["Album"], ArtistIds: ["artist-2"] },
    { Id: "track-1", Name: "Heroes Track", Type: "Audio", Genres: ["Rock"], Tags: ["Music"], ArtistIds: ["artist-1"], AlbumIds: ["album-1"], ParentIds: ["album-1"] },
    { Id: "track-2", Name: "Other Track", Type: "Audio", Genres: ["Rock"], Tags: ["Music"], ArtistIds: ["artist-2"], AlbumIds: ["album-2"], ParentIds: ["album-2"] },
    ...["Series", "Season", "Episode", "Audio", "MusicAlbum", "MusicArtist", "MusicVideo",
        "Video", "Book", "AudioBook", "Photo", "PhotoAlbum", "BoxSet", "Playlist", "LiveTvChannel"].map(Type => ({
        Id: `media-${Type}`, Name: `Mixed ${Type}`, Type, Genres: ["Mixed"], Tags: ["Mixed"],
        People: [{ Id: "ridley", Role: "Director" }]
    })),
    ...Array.from({ length: 225 }, (_, index) => ({
        Id: `space-${index}`, Name: `Space Movie ${String(index).padStart(2, "0")}`,
        Type: "Movie", Genres: ["Science Fiction", index < 110 ? "Action" : "Anime"],
        Tags: ["Space"], People: [{ Id: "sigourney", Role: "Actor" }]
    })),
    ...["Series", "Audio"].flatMap(Type => Array.from({ length: 205 }, (_, index) => ({
        Id: `space-${Type}-${index}`, Name: `Space ${Type} ${String(index).padStart(3, "0")}`,
        Type, Genres: ["Science Fiction"], Tags: ["Space"],
        People: [{ Id: "sigourney", Role: "Actor" }]
    })))
];
const people = [
    { Id: "sigourney", Name: "Sigourney Weaver", ImageTags: { Primary: "sigourney-primary" } },
    { Id: "harrison", Name: "Harrison Ford", ImageTags: { Primary: "harrison-primary" } },
    { Id: "ridley", Name: "Ridley Scott", ImageTags: { Primary: "ridley-primary" } },
    { Id: "dan", Name: "Dan Writer", ImageTags: { Primary: "dan-primary" } }
];
const studios = [
    { Id: "columbia", Name: "Columbia Pictures" },
    { Id: "paramount", Name: "Paramount Pictures" }
];

const server = http.createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    if (url.pathname === "/settings") {
        const file = path.join(__dirname, "../../server/JellyfinEnhancedSearch/Configuration/configPage.html");
        const setup = `<script>
            window.ApiClient = {
                getCurrentUserId: () => "fixture-user",
                accessToken: () => "fixture-token",
                getUrl: path => "/jellyfin/" + path,
                ajax: async options => {
                    const response = await fetch(options.url, {
                    method: options.type, body: options.data, signal: options.signal,
                    headers: { ...options.headers, "Content-Type": "application/json", "X-Emby-Token": "fixture-token" }
                    });
                    if (!response.ok) throw response;
                    return options.dataType === "json" ? response.json() : response.text();
                }
            };
            document.addEventListener("DOMContentLoaded", () =>
                document.querySelector("#jellyfinEnhancedSearchConfigurationPage").dispatchEvent(new Event("viewshow")));
        </script>`;
        response.setHeader("Content-Type", "text/html");
        response.end(fs.readFileSync(file, "utf8").replace("<head>", `<head>${setup}`));
        return;
    }
    if (url.pathname === "/" || url.pathname === "/jellyfinenhancedsearch.js") {
        const file = url.pathname === "/"
            ? path.join(__dirname, "search.html")
            : path.join(__dirname, "../../web/jellyfinenhancedsearch.js");
        response.setHeader("Content-Type", url.pathname === "/" ? "text/html" : "text/javascript");
        response.end(fs.readFileSync(file));
        return;
    }
    if (/^\/jellyfin\/Items\/[^/]+\/Images\/Primary$/.test(url.pathname)) {
        if (url.searchParams.get("api_key") !== "fixture-token") {
            response.writeHead(403);
            response.end();
            return;
        }
        response.setHeader("Content-Type", "image/svg+xml");
        response.end('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="240"><rect width="100%" height="100%" fill="#355"/><circle cx="80" cy="75" r="35" fill="#ddd"/><path d="M20 220c5-55 115-55 120 0" fill="#ddd"/></svg>');
        return;
    }
    response.setHeader("Content-Type", "application/json");
    if (url.pathname === "/jellyfin/JellyfinEnhancedSearch/Settings") {
        if (request.headers["x-emby-token"] !== "fixture-token") {
            response.writeHead(403);
            response.end(JSON.stringify({ error: "Fixture requires authentication" }));
            return;
        }
        if (request.method === "PUT") {
            let body = "";
            request.on("data", chunk => { body += chunk; });
            request.on("end", () => {
                let value;
                try {
                    value = JSON.parse(body);
                    validateSettings(value);
                    selectionBehavior(value);
                } catch (error) {
                    response.writeHead(400);
                    response.end(JSON.stringify({ error: error.message }));
                    return;
                }
                settings = value;
                response.writeHead(204);
                response.end();
            });
        } else {
            response.end(JSON.stringify(settings));
        }
        return;
    }
    if (request.headers["x-emby-token"] !== "fixture-token" || url.searchParams.get("UserId") !== "fixture-user") {
        response.writeHead(403);
        response.end(JSON.stringify({ error: "Fixture requires user-scoped authentication" }));
        return;
    }
    const params = url.searchParams;
    let result;
    if (url.pathname === "/jellyfin/Studios") {
        result = studios.filter(studio =>
            studio.Name.toLowerCase().includes(params.get("SearchTerm")?.toLowerCase() || ""));
    } else if (url.pathname === "/jellyfin/Artists") {
        result = movies.filter(movie => movie.Type === "MusicArtist").filter(artist =>
            artist.Name.toLowerCase().includes(params.get("SearchTerm")?.toLowerCase() || ""));
    } else if (url.pathname === "/jellyfin/Items/Filters2") {
        const includedTypes = params.get("IncludeItemTypes")?.split(",") || [];
        const filteredMovies = includedTypes.length
            ? movies.filter(movie => includedTypes.includes(movie.Type))
            : movies;
        result = {
            Genres: [...new Set(filteredMovies.flatMap(movie => movie.Genres))].map((Name, index) => ({ Name, Id: `genre-${index}` })),
            Tags: [...new Set(filteredMovies.flatMap(movie => movie.Tags))]
        };
    } else if (url.pathname === "/jellyfin/Items/Filters") {
        result = {
            Genres: [...new Set(movies.flatMap(movie => movie.Genres))],
            Tags: [...new Set(movies.flatMap(movie => movie.Tags))]
        };
    } else if (url.pathname === "/jellyfin/Persons") {
        const roles = params.get("PersonTypes").split(",");
        result = people.filter(person => person.Name.toLowerCase().includes(params.get("SearchTerm").toLowerCase()) &&
            movies.some(movie => (movie.People || []).some(credit =>
                credit.Id === person.Id && roles.includes(credit.Role))));
    } else if (url.pathname === "/jellyfin/Items") {
        if (params.has("ParentId") &&
            (params.getAll("ParentId").length !== 1 || !params.get("ParentId").trim() || params.get("ParentId").includes(","))) {
            response.writeHead(400);
            response.end(JSON.stringify({ error: "ParentId must contain a single ID" }));
            return;
        }
        result = movies.filter(movie => {
            if (params.has("Ids") && !params.get("Ids").split(",").includes(movie.Id)) return false;
            if (params.has("IncludeItemTypes") && !params.get("IncludeItemTypes").split(",").includes(movie.Type)) return false;
            if (params.has("ExcludeItemTypes") && params.get("ExcludeItemTypes").split(",").includes(movie.Type)) return false;
            if (params.has("SearchTerm") && !movie.Name.toLowerCase().includes(params.get("SearchTerm").toLowerCase())) return false;
            for (const key of ["Genres", "Tags"]) {
                if (params.has(key) && !movie[key].some(value => params.get(key).split("|").includes(value))) return false;
            }
            if (params.has("StudioIds") &&
                (!movie.StudioIds || !movie.StudioIds.some(id => params.get("StudioIds").split(",").includes(id)))) return false;
            for (const key of ["ArtistIds", "AlbumIds"]) {
                if (params.has(key) && !(movie[key] || []).some(id => params.get(key).split(",").includes(id))) return false;
            }
            if (params.has("ParentId") && !(movie.ParentIds || []).includes(params.get("ParentId"))) return false;
            return !params.has("PersonIds") || (movie.People || []).some(credit =>
                params.get("PersonIds").split(",").includes(credit.Id) &&
                params.get("PersonTypes").split(",").includes(credit.Role));
        }).sort((a, b) => a.Name.localeCompare(b.Name));
    } else {
        response.writeHead(404);
        response.end(JSON.stringify({ error: "Unknown fixture route" }));
        return;
    }
    if (Array.isArray(result)) {
        const start = Number(params.get("StartIndex") || 0);
        const limit = Number(params.get("Limit") || 100);
        const items = result.slice(start, start + limit).map(item => ({
            ...item,
            ...(item.People ? { People: item.People.map(credit => ({ Id: credit.Id, Type: credit.Role })) } : {})
        }));
        result = { Items: items, TotalRecordCount: result.length };
    }
    response.end(JSON.stringify(result));
});

server.listen(0, "127.0.0.1", () => {
    console.log(`JellyfinEnhancedSearch fixture: http://127.0.0.1:${server.address().port}`);
});
