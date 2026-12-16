using MediaBrowser.Model.Plugins;

namespace Jellyfin.Plugin.JellyfinEnhancedSearch.Configuration;

public sealed class PluginConfiguration : BasePluginConfiguration
{
    public bool Enabled { get; set; } = true;
    public string[] VisibleFilters { get; set; } = ["Title", "Genre", "Tag", "Actor", "Director", "Studio", "Collection", "Artist", "Album", "Language"];
    public bool AllowMultipleSelection { get; set; } = false;
    public string MatchMode { get; set; } = "OR";
    public string DefaultSelection { get; set; } = "Title";

    public static bool IsSupportedFilter(string? filter) =>
        filter is "Title" or "Genre" or "Tag" or "Actor" or "Director" or "Studio" or "Collection" or "Artist" or "Album" or "Language";

    public static bool IsValid(string[]? filters)
    {
        string[] allowed = ["Title", "Genre", "Tag", "Actor", "Director", "Studio", "Collection", "Artist", "Album", "Language"];
        return filters is not null
            && filters.Length <= allowed.Length
            && filters.All(filter => allowed.Contains(filter, StringComparer.Ordinal))
            && filters.Distinct(StringComparer.Ordinal).Count() == filters.Length;
    }
}
