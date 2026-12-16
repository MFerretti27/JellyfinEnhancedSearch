# JellyDiscover

A Jellyfin **web-client plugin** that adds configurable **Title**, **Genre**,
**Tag**, **Actor**, **Director**, **Studio**, **Collection**, **Artist**,
**Album**, and **Language** buttons centered directly below the existing search
text box. By default, select one button to search a single field. Administrators
can enable multiple selection and search **any selected field (OR)** or
**all selected fields (AND)**. Each field uses the same search text. The configured
default (initially **Title**) is selected when visible; otherwise, the first
visible filter is selected.

The JellyDiscover server plugin for Jellyfin 12.4 automatically embeds and injects
its web client into classic Jellyfin Web. It also provides a dashboard settings
page to configure filter visibility, order, matching behavior, and the default
selection for everyone. Native mobile/TV applications that do not load the server's
web interface are not modified.

## Install

1. Build or download the JellyDiscover plugin DLL.
2. Copy **only** `server/JellyDiscover/bin/Release/net10.0/Jellyfin.Plugin.JellyDiscover.dll`
   into a `JellyDiscover_1.1.0.0` folder under your Jellyfin plugins directory.
   For the official Docker image this is normally `/config/plugins/JellyDiscover_1.1.0.0/`
   inside the persistent configuration volume.
3. Restart Jellyfin.
4. Open Jellyfin Web. JellyDiscover is automatically injected into the classic
   search page; JavaScript Injector is no longer required.
5. Sign in as an administrator and open **Dashboard > Plugins > JellyDiscover**.

## Server-wide admin settings (Jellyfin 12.4)

After a GitHub release is published, you can install the DLL from the Jellyfin
catalog instead of building it: add
`https://github.com/MFerretti27/JellyDiscover/releases/latest/download/manifest.json`
under **Dashboard > Plugins > Repositories**, then install **JellyDiscover** and
restart Jellyfin. The URL becomes available only after the first release.
The DLL contains and serves the JellyDiscover web client automatically. No JavaScript Injector script is required.

1. Build the companion plugin with .NET SDK 10:

   ```sh
   npm run build:server
   ```

2. Copy **only** `server/JellyDiscover/bin/Release/net10.0/Jellyfin.Plugin.JellyDiscover.dll`
   into a `JellyDiscover_1.1.0.0` folder under your server's plugins directory.
   For the official Docker image this is normally `/config/plugins/JellyDiscover_1.1.0.0/`
   inside the persistent configuration volume. Other installations use the plugins
   directory reported by Jellyfin. Do not copy Jellyfin's dependency DLLs.
3. Restart Jellyfin, then sign in as an administrator and open
   **Dashboard > Plugins > JellyDiscover**.
   A **JellyDiscover** shortcut also appears directly in the dashboard's
   **Plugins** sidebar section, opening the same settings page.
4. Check/uncheck **Title**, **Genre**, **Tag**, **Actor**, and **Director**.
   Drag each filter's **Drag** handle into position and click **Save**.
   Mouse and touch are supported; keyboard users can focus a handle and press
   **Up / Down** to reorder. The highlighted edge shows where the row will land.
   In **Selection behavior**, enable/disable **Allow multiple filter selections**
   and choose **OR** (any field) or **AND** (every field). Then click **Save**.
   The matching dropdown is hidden in single-selection mode; its saved choice
   is retained for when multiple selection is enabled again.
   Multiple selection is off by default; existing saved settings are preserved.
   **Default selection** chooses which filter is selected when Search opens.
   It starts as **Title** and can be changed to any filter. If that filter is hidden,
   the first visible filter is selected instead; hiding every filter still displays
   no JellyDiscover controls.
5. Users see the updated buttons after reopening Search or refreshing Jellyfin.
   If updating an existing injector installation, replace its script with the
   latest [web/jellydiscover.js](web/jellydiscover.js) first.

Settings are saved in Jellyfin's plugin configuration XML on the server, not
browser storage. Ordinary signed-in users can read the visible filter list;
only Jellyfin administrators can save it. Hidden filters cannot be selected
through JellyDiscover's UI. This is a presentation setting, not a restriction
on Jellyfin's existing API or native search.

The **Enable JellyDiscover** setting is on by default. Turning it off and saving
restores native search after refreshing Jellyfin; the plugin settings remain
available so it can be enabled again. Refresh after enabling it again, too.

All filters are visible in the original order by default. Hiding every filter
restores the native search results with no JellyDiscover controls or disabled
message shown. The saved order also controls which selected
field's results are retrieved first. Disabled filters appear at the end of the
admin list when it reloads; only the relative order of visible buttons is saved.

Without the companion plugin, native Jellyfin search remains unchanged; an older
buttons and explicitly displays a missing-settings-plugin notice. Other settings
errors leave native search available and show **Retry loading settings** rather
than silently ignoring server configuration.

The DLL targets **Jellyfin 12.4 / .NET 10**; it is not a 10.11 plugin build.
The plugin injects the embedded web client without editing Jellyfin's web files. No JavaScript Injector is required.

The extension targets the classic Jellyfin Web search page (`searchPage`,
`searchTextInput`, `searchFields`) and its signed-in `ApiClient`. It is implemented
against the public Jellyfin API contracts and current upstream web structure.
**A live Jellyfin 12.4 installation has not been tested**; if that build changes
these integration points, adaptation will be needed. A missing API client or
unsupported API response produces an error in the results area. If the search
page markup is different, the extension leaves that page untouched.

## Search behavior

| Button | How it finds media |
| --- | --- |
| Title | Jellyfin's `SearchTerm` matching (including original titles according to server behavior). |
| Genre | Case-insensitive substring matching of library genre names, then media in any matching genre. |
| Tag | Case-insensitive substring matching of library tags, then media with any matching tag. |
| Actor | Partial person-name matching, then media crediting those people as Actor or GuestStar. |
| Director | Partial person-name matching, then media crediting those people as Director. |
| Studio | Partial matching of studio names, then media belonging to matching studios. |
| Collection | Partial matching of BoxSet collection names, then media in matching collections. |
| Artist | Partial matching of music artist names, then media credited to matching artists. |
| Album | Partial matching of music album names, then albums or tracks from matching albums. |
| Language | Partial matching of audio/subtitle language metadata, then media with matching language sources. |

- Type a search term and select a button, or press Enter. Typing is debounced.
- With multiple selection enabled, buttons toggle independently. In **OR** mode,
  **Title + Actor** finds media whose title **or** actor matches the text; in
  **AND** mode, both title **and** actor must match. Each item appears only once.
  Click a selected button again to deselect it. With no filters selected, no
  results or status text are displayed and no search requests are made.
- In single-selection mode, clicking another button replaces the selected field.
  Clicking the active button keeps it selected. OR/AND has no effect with one field.
- Matches depend on the metadata already stored in Jellyfin; the extension does
  not download or invent missing genres, tags, or credits.
- Searches use the current user's session and permissions. Searching within a
  library preserves the search page's `parentId` scope.
- All media types are searched, including movies, series, seasons, episodes, songs,
  albums, artists, videos, books, audiobooks, photos, and media collections.
  Generic library/navigation folders and metadata-only entities are excluded.
  Click a poster/title to open the normal Jellyfin details page.
- Results are grouped into labeled sections by media type: Movies, TV Shows,
  Books, Albums, Episodes, and separate sections for other types. Empty sections
  are hidden. A search loads every matching page and appends items to their existing sections; changing the search clears all previous sections.
- Actor/Director results also verify each item's actual credits, because some
  server versions do not apply role restrictions to person-ID queries.
  Queries are paginated and large metadata/person selections are split into
  URL-sized groups. Results are deduplicated; each group is sorted by title.
  Selected fields are searched in the configured button order, not globally
  sorted across fields.
- AND mode intersects complete, paginated media matches for each selected field,
  including actor/director role verification. Within a field, matching metadata
  values still use OR. Results follow the first selected field's configured order.
  Broad AND queries can take longer because the other fields' matching media IDs
  must be collected before displaying the intersection. No match limit is imposed.
- Empty queries do not fetch the library. Changing the query/filter cancels old
  requests so late results cannot overwrite a newer search.
- The plugin hides the native results while mounted, restoring them when
  disabled. Jellyfin's own React search may still make its normal background
  requests; the extension does not patch global networking or React internals.
- Labels are currently English. Buttons wrap on narrow screens, support keyboard
  activation, and expose their selected state and search status to screen readers.
