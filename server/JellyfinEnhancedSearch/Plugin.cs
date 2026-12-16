using Jellyfin.Plugin.JellyfinEnhancedSearch.Configuration;
using MediaBrowser.Common.Configuration;
using MediaBrowser.Common.Plugins;
using MediaBrowser.Model.Plugins;
using MediaBrowser.Model.Serialization;

namespace Jellyfin.Plugin.JellyfinEnhancedSearch;

public sealed class Plugin : BasePlugin<PluginConfiguration>, IHasWebPages
{
    public Plugin(IApplicationPaths applicationPaths, IXmlSerializer xmlSerializer)
        : base(applicationPaths, xmlSerializer)
    {
        Instance = this;
    }

    public static Plugin? Instance { get; private set; }

    public override string Name => "Jellyfin Enhanced Search";
    public override string Description => "Adds configurable search filters and grouped results to Jellyfin Web. The plugin automatically injects the web client. Report issues or recommend improvements on <a href=\"https://github.com/MFerretti27/JellyfinEnhancedSearch/issues\">GitHub</a>. Other recommended plugins: <a href=\"https://github.com/MFerretti27/StudioHubs\">StudioHubs</a>, <a href=\"https://github.com/MFerretti27/DailySpotlight\">DailySpotlight</a>, and <a href=\"https://github.com/MFerretti27/HomeFusion\">HomeFusion</a>.";

    public override Guid Id => new("8e50e629-69b9-4cd0-9917-6716e0d78ca5");

    public override string ConfigurationFileName => "Jellyfin.Plugin.JellyDiscover.xml";

    public override void UpdateConfiguration(BasePluginConfiguration configuration)
    {
        if (configuration is not PluginConfiguration settings || !PluginConfiguration.IsValid(settings.VisibleFilters)
            || settings.MatchMode is not ("OR" or "AND")
            || !PluginConfiguration.IsSupportedFilter(settings.DefaultSelection))
        {
            throw new ArgumentException("Filters must be unique supported names in display order.", nameof(configuration));
        }

        base.UpdateConfiguration(configuration);
    }

    public IEnumerable<PluginPageInfo> GetPages() =>
    [
        new PluginPageInfo
        {
            Name = "JellyfinEnhancedSearch",
            DisplayName = "Jellyfin Enhanced Search",
            EmbeddedResourcePath = "Jellyfin.Plugin.JellyfinEnhancedSearch.Configuration.configPage.html",
            EnableInMainMenu = true,
            MenuSection = "plugins",
            MenuIcon = "search"
        }
    ];
}
