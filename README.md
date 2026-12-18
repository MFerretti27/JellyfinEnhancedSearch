<p align="center">
  <img src="assets/jellyfinenhancedsearch.svg" alt="Jellyfin Enhanced Search: search filters and grouped media results" width="100%">
</p>

<h1 align="center">Jellyfin Enhanced Search</h1>

<p align="center">Find more of your library with search filters made for Jellyfin Web.</p>

<p align="center">
  <img src="https://img.shields.io/badge/Jellyfin-12.4-AA5CC3?logo=jellyfin&amp;logoColor=white&amp;labelColor=black" alt="Targets Jellyfin 12.4">
  <img src="https://img.shields.io/badge/.NET-10-512BD4?logo=dotnet&amp;logoColor=white&amp;labelColor=black" alt="Built for .NET 10">
  <a href="https://github.com/MFerretti27/JellyfinEnhancedSearch/releases"><img src="https://img.shields.io/github/downloads/MFerretti27/JellyfinEnhancedSearch/total?label=downloads&amp;logo=github&amp;labelColor=black&amp;color=00B3A4" alt="Total GitHub release downloads"></a>
  <a href="https://github.com/MFerretti27/JellyfinEnhancedSearch/actions/workflows/check.yml"><img src="https://img.shields.io/github/actions/workflow/status/MFerretti27/JellyfinEnhancedSearch/check.yml?branch=main&amp;label=checks&amp;logo=github&amp;labelColor=black" alt="Checks on main"></a>
  <a href="https://github.com/MFerretti27/JellyfinEnhancedSearch/commits/main/"><img src="https://img.shields.io/github/last-commit/MFerretti27/JellyfinEnhancedSearch/main?label=updated&amp;labelColor=black&amp;color=00A4DC" alt="Last commit on main"></a>
</p>

<p align="center">
  <a href="#installation">Installation</a> ·
  <a href="#using-search">Using search</a> ·
  <a href="#settings">Settings</a> ·
  <a href="#common-questions">Common questions</a> ·
  <a href="#building-from-source">Building from source</a>
</p>

## What does it do?

Jellyfin Enhanced Search adds filter buttons below the search box in classic
Jellyfin Web. Search by **Title, Genre, Tag, Actor, Director, Writer, Studio,
Collection, Artist, Album,** or **Language**, using metadata already in your
library.

- **Search your way:** choose a single filter, or let your server administrator
  enable multiple filters with **OR** or **AND** matching.
- **Browse organized results:** see matches grouped by media type, with
  additional groups for matching people, genres, tags, studios, and albums.
- **Keep the controls you need:** administrators can choose the visible filters,
  their order, and the default selection for everyone.
- **Install on the server:** the plugin serves its own web script. JavaScript
  Injector is not required.

> [!IMPORTANT]
> This build targets **Jellyfin 12.4 / .NET 10**, not Jellyfin 10.11. It
> modifies the classic Jellyfin Web interface, not native apps that do not load
> that interface. A live Jellyfin 12.4 server has not yet been tested.

## Installation

### Plugin catalog

Once a release has been published, install it through the Jellyfin dashboard:

1. Open **Dashboard > Plugins > Repositories** and add a repository with this URL:

    ```text
   https://raw.githubusercontent.com/MFerretti27/JellyfinPluginManifest/main/manifest.json
   ```

2. Open **Catalog**, find **Jellyfin Enhanced Search**, and install it.
3. Restart Jellyfin, then refresh Jellyfin Web and open Search.
4. To change the defaults, open **Dashboard > Plugins > Jellyfin Enhanced Search**.

The manifest URL is available only after a release is published. If it is not
available yet, use the manual installation below.

## Using search

1. Open **Search** in Jellyfin Web.
2. Enter a search term and choose a filter, such as **Title**, **Genre**, or
   **Actor**. By default, one filter is selected at a time.
3. Optionally select a media type from the dropdown, which defaults to **All**.
   Movies, TV shows (including seasons and episodes), music (including artists,
   albums, songs and music videos), books, and audiobooks can be selected.
   **Other** includes remaining media types such as photos and playlists.
4. Browse the results by media type. Each section initially displays up to
   **100 items**; select **Load more** in that section to show 100 more.

Results appear as pages arrive while the remaining matches load in the
background. Group ordering and counts may change until loading finishes. The
display limit does not limit the data fetched from the server.

### Combining filters

If an administrator enables multiple selection, choose more than one filter.
The same search text is used for every selected filter. For example, select
**Title** and **Actor** and search for `Alien`:

| Mode | Results |
| --- | --- |
| **OR** | Media with `Alien` in the title or in an actor's name, including matches in both. |
| **AND** | Media with `Alien` in both the title and an actor's name. |

Click a selected filter again to deselect it. With none selected, no search is
performed. Multiple selection is off by default; enabling it reveals the
OR/AND setting.

<details>
<summary>What does each filter search?</summary>

| Filter | Matches |
| --- | --- |
| Title | Jellyfin title search, including original titles according to server behavior. |
| Genre | Partial genre names. |
| Tag | Partial tag names. |
| Actor | Partial person names credited as Actor or GuestStar. |
| Director | Partial person names credited as Director. |
| Writer | Partial person names credited as Writer. |
| Studio | Partial studio names. |
| Collection | Partial collection names. |
| Artist | Partial music artist names. |
| Album | Partial music album names and tracks from matching albums. |
| Language | Partial audio or subtitle language metadata. |

Matches depend on your library's metadata; the plugin does not add missing
metadata. Search results respect the signed-in user's Jellyfin permissions and,
when searching within a library, the selected library scope.

</details>

## Settings

Open **Dashboard > Plugins > Jellyfin Enhanced Search** as an administrator.
Settings apply server-wide.

| Setting | Default | Description |
| --- | --- | --- |
| Enable Jellyfin Enhanced Search | On | Turns the extension on or off. |
| Search buttons | All visible | Show or hide filters and drag their handles to reorder them. |
| Default selection | Title | Selects the initial filter; if hidden, the first visible filter is used. |
| Show media type dropdown | On | Show or hide the media type dropdown on the search page. |
| Default media type | All | Selects the initial media type. When the dropdown is hidden, searches use All. |
| Allow multiple filter selections | Off | Allows more than one filter to be selected. |
| Combine selected filters | OR | When multiple selection is enabled, match any selected field with OR or every field with AND. |

Click **Save**, then reopen Search or refresh Jellyfin Web. Refresh after
changing the enable setting. Hiding every filter also restores native search.
Existing installations can enable the new Writer button in **Search buttons**;
their saved filter choices are preserved.
Reordering is available by mouse, touch, or the Up/Down keys on a focused
handle.

Settings are stored on the server. Hiding a button only changes the plugin's
interface; it does not restrict Jellyfin's native search or API. The settings
API currently accepts changes from authenticated users, not only administrators.

## Common questions

### Where does it work?

In the classic Jellyfin Web search page served by the plugin-enabled server.
Native mobile or TV apps that do not load that web interface are not modified.
The integration depends on Jellyfin Web's page structure and may need changes
if it differs in your installation.

### Why is a result missing?

Check that the item has the relevant genre, tag, person credit, or other
metadata in Jellyfin and that your account can access it. A filter matches
existing metadata; it does not fetch new metadata.

### Why is a search taking a while?

The more items in your media server, the longer searching may take. **Language**
searches can take especially long. Some searches must first resolve matching
metadata; **AND** searches may also need to collect matches before displaying
verified results. Jellyfin's own search may also make background requests. The **Load
more** buttons limit displayed items, not the number fetched.

### How do I return to normal search?

Turn off **Enable Jellyfin Enhanced Search** in the plugin settings, save, and
refresh Jellyfin Web. Your settings remain available if you enable it again.
If settings fail to load, native search remains available and you can retry.

### Where can I report a problem?

Open an [issue](https://github.com/MFerretti27/JellyfinEnhancedSearch/issues) and include
your Jellyfin version, client, steps to reproduce, and any relevant errors.
Do not post tokens or other private information.

## Building from source

Install Node.js 18 or newer and the .NET 10 SDK, then run:

```sh
npm run check
npm test
npm run test:server
npm run package:server
```

The packaged archive is written to `artifacts/`. To build only the DLL, run
`npm run build:server`; the DLL is produced at
`server/JellyfinEnhancedSearch/bin/Release/net10.0/Jellyfin.Plugin.JellyfinEnhancedSearch.dll`.

## Recommended plugins

After using Jellyfin for more than seven years, here are some community plugins and projects I recommend for customizing your setup:

- [StudioHubs](https://github.com/MFerretti27/StudioHubs)
- [DailySpotlight](https://github.com/MFerretti27/DailySpotlight)
- [HomeFusion](https://github.com/MFerretti27/HomeFusion)
- [Jellyfin Enhanced](https://github.com/n00bcodr/Jellyfin-Enhanced/blob/main/README.md)
- [Discord Notifier](https://github.com/cedev-1/jellyfin-plugin-DiscordNotifier)

List of known other Great Plugins:
[awesome-jellyfin](https://github.com/awesome-jellyfin/awesome-jellyfin)
