using System.Text.Json.Serialization;
using Jellyfin.Plugin.JellyfinEnhancedSearch.Configuration;
using MediaBrowser.Common.Api;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Jellyfin.Plugin.JellyfinEnhancedSearch.Controllers;

public sealed class SearchSettings
{
    [JsonPropertyName("Enabled")]
    public bool Enabled { get; set; } = true;
    [JsonPropertyName("ShowMediaTypeFilter")]
    public bool ShowMediaTypeFilter { get; set; } = true;
    [JsonPropertyName("DefaultMediaType")]
    public string DefaultMediaType { get; set; } = "All";
    [JsonPropertyName("VisibleFilters")]
    public string[]? VisibleFilters { get; set; }
    [JsonPropertyName("AllowMultipleSelection")]
    public bool AllowMultipleSelection { get; set; } = false;
    [JsonPropertyName("MatchMode")]
    public string MatchMode { get; set; } = "OR";
    [JsonPropertyName("DefaultSelection")]
    public string DefaultSelection { get; set; } = "Title";
}

[ApiController]
[Authorize]
[Route("JellyfinEnhancedSearch/Settings")]
[Route("JellyDiscover/Settings")]
public sealed class SettingsController : ControllerBase
{
    [HttpGet]
    public ActionResult<SearchSettings> GetSettings()
    {
        var plugin = Plugin.Instance;
        if (plugin is null)
        {
            return StatusCode(503, "Jellyfin Enhanced Search is not available.");
        }

        var configuration = plugin.Configuration;
        return new SearchSettings
        {
            Enabled = configuration.Enabled,
            ShowMediaTypeFilter = configuration.ShowMediaTypeFilter,
            DefaultMediaType = configuration.DefaultMediaType,
            VisibleFilters = configuration.VisibleFilters.ToArray(),
            AllowMultipleSelection = configuration.AllowMultipleSelection,
            MatchMode = configuration.MatchMode,
            DefaultSelection = configuration.DefaultSelection
        };
    }

    [HttpGet("/JellyfinEnhancedSearch/AuthProbe")]
    [HttpGet("/JellyDiscover/AuthProbe")]
    public ActionResult<object> AuthProbe()
    {
        return new
        {
            authenticated = User.Identity?.IsAuthenticated == true,
            name = User.Identity?.Name,
            claims = User.Claims.Where(claim => claim.Type is "Jellyfin-UserId" or "Jellyfin-IsApiKey" or "role").Select(claim => new { claim.Type, claim.Value }).ToArray()
        };
    }

    [AllowAnonymous]
    [HttpGet("/JellyfinEnhancedSearch/Client.js")]
    [HttpGet("/JellyDiscover/Client.js")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public IActionResult GetClientScript()
    {
        var stream = typeof(Plugin).Assembly.GetManifestResourceStream(
            "Jellyfin.Plugin.JellyfinEnhancedSearch.Web.jellyfinenhancedsearch.js");
        return stream is null ? NotFound() : File(stream, "application/javascript; charset=utf-8");
    }

    [HttpPut]
    [Authorize(Policy = Policies.RequiresElevation)]
    public IActionResult UpdateSettings([FromBody] SearchSettings settings)
    {
        if (!PluginConfiguration.IsValid(settings.VisibleFilters) || settings.MatchMode is not ("OR" or "AND")
            || !PluginConfiguration.IsSupportedFilter(settings.DefaultSelection)
            || !PluginConfiguration.IsSupportedMediaType(settings.DefaultMediaType))
        {
            return BadRequest("VisibleFilters must contain unique supported names in display order, MatchMode must be OR or AND, DefaultSelection must be a supported filter, and DefaultMediaType must be a supported media type.");
        }

        var plugin = Plugin.Instance;
        if (plugin is null)
        {
            return StatusCode(503, "Jellyfin Enhanced Search is not available.");
        }

        plugin.UpdateConfiguration(new PluginConfiguration
        {
            Enabled = settings.Enabled,
            ShowMediaTypeFilter = settings.ShowMediaTypeFilter,
            DefaultMediaType = settings.DefaultMediaType,
            VisibleFilters = settings.VisibleFilters!.ToArray(),
            AllowMultipleSelection = settings.AllowMultipleSelection,
            MatchMode = settings.MatchMode,
            DefaultSelection = settings.DefaultSelection
        });
        return NoContent();
    }
}
