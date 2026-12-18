using System.Net;
using System.Net.Http.Json;
using System.Reflection;
using System.Security.Claims;
using System.Text;
using System.Text.Encodings.Web;
using System.Xml.Serialization;
using Jellyfin.Plugin.JellyfinEnhancedSearch;
using Jellyfin.Plugin.JellyfinEnhancedSearch.Configuration;
using Jellyfin.Plugin.JellyfinEnhancedSearch.Controllers;
using Jellyfin.Plugin.JellyfinEnhancedSearch.Hosting;
using MediaBrowser.Common.Api;
using MediaBrowser.Common.Configuration;
using MediaBrowser.Model.Serialization;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

var directory = Path.Combine(Path.GetTempPath(), $"jellyfinenhancedsearch-tests-{Guid.NewGuid():N}");
Directory.CreateDirectory(directory);
var paths = DispatchProxy.Create<IApplicationPaths, PathsProxy>();
((PathsProxy)(object)paths).Directory = directory;
var serializer = DispatchProxy.Create<IXmlSerializer, SerializerProxy>();
var plugin = new Plugin(paths, serializer);
var builder = WebApplication.CreateBuilder();
builder.Logging.ClearProviders();
builder.WebHost.UseUrls("http://127.0.0.1:0");
builder.Services.AddControllers().AddApplicationPart(typeof(SettingsController).Assembly);
builder.Services.AddAuthentication("Fixture").AddScheme<AuthenticationSchemeOptions, FixtureAuthentication>("Fixture", _ => { });
builder.Services.AddAuthorization(options =>
    options.AddPolicy(Policies.RequiresElevation, policy => policy.RequireAuthenticatedUser().RequireRole("Admin")));
await using var app = builder.Build();
app.UseAuthentication();
app.UseAuthorization();
app.MapControllers();
var startupFilter = new JellyfinEnhancedSearchStartupFilter();
startupFilter.Configure(_ => { })(app);
var interceptedConditionalHeadersRemoved = false;
app.MapGet("/web/index.html", async context =>
{
    interceptedConditionalHeadersRemoved = !context.Request.Headers.ContainsKey("If-None-Match")
        && !context.Request.Headers.ContainsKey("If-Modified-Since")
        && !context.Request.Headers.ContainsKey("If-Match")
        && !context.Request.Headers.ContainsKey("If-Unmodified-Since")
        && !context.Request.Headers.ContainsKey("If-Range")
        && !context.Request.Headers.ContainsKey("Range");
    context.Response.Headers.ETag = "\"fixture-etag\"";
    context.Response.Headers.LastModified = "Mon, 15 Dec 2025 12:00:00 GMT";
    context.Response.Headers.CacheControl = "public, max-age=3600";
    context.Response.ContentType = "text/html";
    await context.Response.Body.WriteAsync(Encoding.UTF8.GetBytes("<html><head><title>Fixture</title></head><body></body></html>"));
});
var checks = 0;

void Check(bool condition, string message)
{
    if (!condition) throw new InvalidOperationException(message);
    checks++;
}

try
{
    var settingsPage = plugin.GetPages().Single();
    Check(settingsPage.EnableInMainMenu && settingsPage.MenuSection == "plugins"
        && settingsPage.DisplayName == "Jellyfin Enhanced Search" && settingsPage.MenuIcon == "search",
        "Settings link is registered in the dashboard Plugins menu");
    Check(plugin.Name == "Jellyfin Enhanced Search" && plugin.Id == new Guid("8e50e629-69b9-4cd0-9917-6716e0d78ca5"),
        "Renamed plugin retains its identity");
    Check(plugin.ConfigurationFileName == "Jellyfin.Plugin.JellyDiscover.xml",
        "Renamed plugin retains its legacy configuration filename");
    Check(typeof(Plugin).Assembly.GetManifestResourceNames().Contains(settingsPage.EmbeddedResourcePath),
        "Dashboard settings link references an embedded page");
    Check(plugin.Configuration.VisibleFilters.SequenceEqual(["Title", "Genre", "Tag", "Actor", "Director", "Writer", "Studio", "Collection", "Artist", "Album", "Language"]), "Default filters");
    Check(plugin.Configuration.Enabled && new SearchSettings().Enabled, "Plugin is enabled by default");
    Check(plugin.Configuration.ShowMediaTypeFilter && new SearchSettings().ShowMediaTypeFilter,
        "Media type dropdown is shown by default");
    Check(plugin.Configuration.DefaultMediaType == "All" && new SearchSettings().DefaultMediaType == "All",
        "Default media type is All");
    var legacySettings = (PluginConfiguration)new XmlSerializer(typeof(PluginConfiguration))
        .Deserialize(new StringReader("<PluginConfiguration><AllowMultipleSelection>true</AllowMultipleSelection></PluginConfiguration>"))!;
    Check(legacySettings.Enabled, "Existing configurations without Enabled remain enabled");
    Check(legacySettings.ShowMediaTypeFilter, "Existing configurations without media type setting show the dropdown");
    Check(legacySettings.DefaultMediaType == "All", "Existing configurations default to All media types");
    Check(!plugin.Configuration.AllowMultipleSelection && plugin.Configuration.MatchMode == "OR", "Configuration defaults to single selection");
    Check(!new SearchSettings().AllowMultipleSelection, "Settings requests default to single selection");
    Check(plugin.Configuration.DefaultSelection == "Title", "Initial default selection is Title");
    Check(!PluginConfiguration.IsValid(["Title", "Title"]), "Duplicate filters rejected");
    Check(!PluginConfiguration.IsValid(["Unknown"]), "Unknown filters rejected");
    Check(!PluginConfiguration.IsValid(null), "Null filters rejected");
    File.WriteAllText(Path.Combine(directory, "Jellyfin.Plugin.JellyDiscover.xml"),
        "<PluginConfiguration><Enabled>false</Enabled><VisibleFilters><string>Actor</string><string>Title</string></VisibleFilters><AllowMultipleSelection>true</AllowMultipleSelection><MatchMode>AND</MatchMode><DefaultSelection>Actor</DefaultSelection></PluginConfiguration>");
    var upgraded = new Plugin(paths, serializer);
    Check(!upgraded.Configuration.Enabled && upgraded.Configuration.VisibleFilters.SequenceEqual(["Actor", "Title"])
        && upgraded.Configuration.AllowMultipleSelection && upgraded.Configuration.MatchMode == "AND"
        && upgraded.Configuration.DefaultSelection == "Actor", "Existing JellyDiscover settings load after the rename");
    upgraded.UpdateConfiguration(new PluginConfiguration());
    await app.StartAsync();
    Check(typeof(Plugin).Assembly.GetManifestResourceNames().Contains("Jellyfin.Plugin.JellyfinEnhancedSearch.Web.jellyfinenhancedsearch.js"),
        "Web client script is embedded in the plugin assembly");
    Check(new PluginServiceRegistrator() is not null,
        "Startup service registrator is available");
    using var client = new HttpClient { BaseAddress = new Uri(app.Urls.Single()) };
    using var indexRequest = new HttpRequestMessage(HttpMethod.Get, "/web/index.html");
    indexRequest.Headers.TryAddWithoutValidation("If-None-Match", "\"browser-etag\"");
    indexRequest.Headers.TryAddWithoutValidation("If-Modified-Since", "Mon, 15 Dec 2025 12:00:00 GMT");
    indexRequest.Headers.TryAddWithoutValidation("If-Range", "\"browser-etag\"");
    indexRequest.Headers.TryAddWithoutValidation("Range", "bytes=0-99");
    using var indexResponse = await client.SendAsync(indexRequest);
    Check(indexResponse.StatusCode == HttpStatusCode.OK
        && interceptedConditionalHeadersRemoved
        && indexResponse.Headers.ETag is null
        && !indexResponse.Headers.TryGetValues("Last-Modified", out _)
        && indexResponse.Headers.CacheControl?.NoStore == true,
        "Intercepted index bypasses conditional cache validators and is marked no-store");
    Check((await indexResponse.Content.ReadAsStringAsync()).Contains("JELLYFINENHANCEDSEARCH-INJECTED"),
        "Intercepted index includes the plugin script");
    using var clientScript = await client.GetAsync("/JellyfinEnhancedSearch/Client.js");
    Check(clientScript.StatusCode == HttpStatusCode.OK && clientScript.Content.Headers.ContentType?.MediaType == "application/javascript",
        "Public embedded client script endpoint is available");
    using var legacyScript = await client.GetAsync("/JellyDiscover/Client.js");
    Check(legacyScript.StatusCode == HttpStatusCode.OK
        && await legacyScript.Content.ReadAsStringAsync() == await clientScript.Content.ReadAsStringAsync(),
        "Legacy client endpoint serves the same script");
    using var anonymous = await client.GetAsync("/JellyfinEnhancedSearch/Settings");
    Check(anonymous.StatusCode == HttpStatusCode.Unauthorized, "Anonymous reads must require authentication");
    using var legacyAnonymous = await client.GetAsync("/JellyDiscover/Settings");
    Check(legacyAnonymous.StatusCode == HttpStatusCode.Unauthorized, "Legacy settings also require authentication");
    client.DefaultRequestHeaders.Add("X-Fixture-Role", "Reader");
    var read = await client.GetFromJsonAsync<SearchSettings>("/JellyfinEnhancedSearch/Settings");
    Check(read?.VisibleFilters?.Length == 11, "Ordinary users can read search settings");
    Check(read?.ShowMediaTypeFilter == true, "Settings expose the default media type dropdown visibility");
    var legacyRead = await client.GetFromJsonAsync<SearchSettings>("/JellyDiscover/Settings");
    Check(legacyRead?.VisibleFilters?.SequenceEqual(read!.VisibleFilters!) == true, "Legacy settings endpoint remains available");
    using var legacyProbe = await client.GetAsync("/JellyDiscover/AuthProbe");
    Check(legacyProbe.StatusCode == HttpStatusCode.OK, "Legacy authentication probe remains available");
    using var legacySave = await client.PutAsJsonAsync("/JellyDiscover/Settings", new SearchSettings { VisibleFilters = ["Title"] });
    Check(legacySave.StatusCode == HttpStatusCode.Forbidden, "Ordinary users cannot update settings through the legacy endpoint");
    using var readerDenied = await client.PutAsJsonAsync("/JellyfinEnhancedSearch/Settings", new SearchSettings { VisibleFilters = ["Actor"] });
    Check(readerDenied.StatusCode == HttpStatusCode.Forbidden, "Ordinary users cannot update settings through the current endpoint");
    client.DefaultRequestHeaders.Remove("X-Fixture-Role");
    client.DefaultRequestHeaders.Add("X-Fixture-Role", "Admin");
    using var adminLegacySave = await client.PutAsJsonAsync("/JellyDiscover/Settings", new SearchSettings { VisibleFilters = ["Title"] });
    Check(adminLegacySave.StatusCode == HttpStatusCode.NoContent
        && Plugin.Instance!.Configuration.VisibleFilters.SequenceEqual(["Title"]), "Administrators can update settings through the legacy endpoint");
    using var adminSave = await client.PutAsJsonAsync("/JellyfinEnhancedSearch/Settings", new SearchSettings { VisibleFilters = ["Actor"] });
    Check(adminSave.StatusCode == HttpStatusCode.NoContent
        && Plugin.Instance!.Configuration.VisibleFilters.SequenceEqual(["Actor"]), "Administrators can update settings through the current endpoint");
    using var writerSave = await client.PutAsJsonAsync("/JellyfinEnhancedSearch/Settings",
        new SearchSettings { VisibleFilters = ["Writer", "Title"], DefaultSelection = "Writer" });
    Check(writerSave.StatusCode == HttpStatusCode.NoContent
        && new Plugin(paths, serializer).Configuration.VisibleFilters.SequenceEqual(["Writer", "Title"])
        && Plugin.Instance!.Configuration.DefaultSelection == "Writer", "Writer visibility and default selection persist");
    foreach (var invalid in new string[]?[] { null, ["Title", "Title"], ["Unknown"] })
    {
        using var response = await client.PutAsJsonAsync("/JellyfinEnhancedSearch/Settings", new SearchSettings { VisibleFilters = invalid });
        Check(response.StatusCode == HttpStatusCode.BadRequest, "Invalid admin update must return 400");
    }
    using var invalidMode = await client.PutAsJsonAsync("/JellyfinEnhancedSearch/Settings",
        new SearchSettings { VisibleFilters = ["Title"], MatchMode = "XOR" });
    Check(invalidMode.StatusCode == HttpStatusCode.BadRequest, "Invalid matching behavior rejected");
    using var invalidDefault = await client.PutAsJsonAsync("/JellyfinEnhancedSearch/Settings",
        new SearchSettings { VisibleFilters = ["Title"], DefaultSelection = "Unknown" });
    Check(invalidDefault.StatusCode == HttpStatusCode.BadRequest, "Invalid default selection rejected");
    foreach (var invalid in new string?[] { null, "movies", "", "Unknown" })
    {
        using var response = await client.PutAsJsonAsync("/JellyfinEnhancedSearch/Settings",
            new SearchSettings { VisibleFilters = ["Title"], DefaultMediaType = invalid! });
        Check(response.StatusCode == HttpStatusCode.BadRequest, "Invalid default media type rejected");
    }
    foreach (var mediaType in new[] { "All", "Movies", "TV shows", "Music", "Books", "Audiobooks", "Other" })
    {
        Check(PluginConfiguration.IsSupportedMediaType(mediaType), "Supported default media type accepted");
    }
    foreach (var invalid in new[] { "null", "\"false\"", "0" })
    {
        using var content = new StringContent($"{{\"VisibleFilters\":[\"Title\"],\"ShowMediaTypeFilter\":{invalid}}}", Encoding.UTF8, "application/json");
        using var response = await client.PutAsync("/JellyfinEnhancedSearch/Settings", content);
        Check(response.StatusCode == HttpStatusCode.BadRequest, "Invalid media type dropdown visibility rejected");
    }
    using var saved = await client.PutAsJsonAsync("/JellyfinEnhancedSearch/Settings", new SearchSettings
    {
        VisibleFilters = ["Director", "Tag", "Title"], AllowMultipleSelection = false, MatchMode = "AND", DefaultSelection = "Tag",
        ShowMediaTypeFilter = false, DefaultMediaType = "Movies"
    });
    Check(saved.StatusCode == HttpStatusCode.NoContent, "Admin update succeeds");
    Check(File.Exists(plugin.ConfigurationFilePath), "Configuration is persisted to disk");
    var restarted = new Plugin(paths, serializer);
    Check(restarted.Configuration.VisibleFilters.SequenceEqual(["Director", "Tag", "Title"]), "Order and visibility survive plugin restart");
    Check(!restarted.Configuration.AllowMultipleSelection && restarted.Configuration.MatchMode == "AND", "Selection behavior survives restart");
    Check(restarted.Configuration.DefaultSelection == "Tag", "Default selection survives restart");
    Check(!restarted.Configuration.ShowMediaTypeFilter, "Hidden media type dropdown survives restart");
    Check(restarted.Configuration.DefaultMediaType == "Movies", "Default media type survives restart while hidden");
    read = await client.GetFromJsonAsync<SearchSettings>("/JellyfinEnhancedSearch/Settings");
    Check(read?.VisibleFilters?.SequenceEqual(["Director", "Tag", "Title"]) == true, "Endpoint exposes saved order");
    Check(read?.AllowMultipleSelection == false && read.MatchMode == "AND", "Endpoint exposes selection behavior");
    Check(read?.DefaultSelection == "Tag", "Endpoint exposes default selection");
    Check(read?.ShowMediaTypeFilter == false, "Endpoint exposes hidden media type dropdown");
    Check(read?.DefaultMediaType == "Movies", "Endpoint exposes default media type");
    legacyRead = await client.GetFromJsonAsync<SearchSettings>("/JellyDiscover/Settings");
    Check(legacyRead?.ShowMediaTypeFilter == false, "Legacy endpoint exposes hidden media type dropdown");
    using var legacyPayload = new StringContent("{\"VisibleFilters\":[\"Title\"]}", Encoding.UTF8, "application/json");
    using var legacyPayloadSave = await client.PutAsync("/JellyDiscover/Settings", legacyPayload);
    Check(legacyPayloadSave.StatusCode == HttpStatusCode.NoContent && Plugin.Instance!.Configuration.ShowMediaTypeFilter
        && Plugin.Instance.Configuration.DefaultMediaType == "All",
        "Older settings requests default to showing all media types");
    using var disabled = await client.PutAsJsonAsync("/JellyfinEnhancedSearch/Settings", new SearchSettings
    {
        Enabled = false, VisibleFilters = ["Director", "Tag", "Title"],
        AllowMultipleSelection = false, MatchMode = "AND", DefaultSelection = "Tag"
    });
    Check(disabled.StatusCode == HttpStatusCode.NoContent && !new Plugin(paths, serializer).Configuration.Enabled,
        "Disabled state survives restart");
    read = await client.GetFromJsonAsync<SearchSettings>("/JellyfinEnhancedSearch/Settings");
    Check(read?.Enabled == false && read.MatchMode == "AND" && read.DefaultSelection == "Tag",
        "Disabled settings retain search preferences");
    using var multiple = await client.PutAsJsonAsync("/JellyfinEnhancedSearch/Settings", new SearchSettings
    {
        VisibleFilters = ["Title", "Actor"], AllowMultipleSelection = true
    });
    Check(multiple.StatusCode == HttpStatusCode.NoContent && new Plugin(paths, serializer).Configuration.AllowMultipleSelection,
        "Explicitly enabled multiple selection survives restart");
    Check(new Plugin(paths, serializer).Configuration.Enabled, "Plugin can be re-enabled");
    Check(new Plugin(paths, serializer).Configuration.ShowMediaTypeFilter, "Media type dropdown can be shown again");
    using var allHidden = await client.PutAsJsonAsync("/JellyfinEnhancedSearch/Settings", new SearchSettings { VisibleFilters = [] });
    Check(allHidden.StatusCode == HttpStatusCode.NoContent, "Administrator can hide every button");
    Check(new Plugin(paths, serializer).Configuration.VisibleFilters.Length == 0, "All-hidden settings survive restart");
    try
    {
        Plugin.Instance!.UpdateConfiguration(new PluginConfiguration { VisibleFilters = ["Bad"] });
        throw new InvalidOperationException("Native plugin update must reject invalid settings");
    }
    catch (ArgumentException)
    {
        checks++;
    }
    Console.WriteLine($"All {checks} server settings checks passed (HTTP authorization, validation, persistence and restart).");
}
finally
{
    await app.StopAsync();
    Directory.Delete(directory, true);
}

public class PathsProxy : DispatchProxy
{
    public string Directory { get; set; } = "";

    protected override object? Invoke(MethodInfo? targetMethod, object?[]? args) =>
        targetMethod?.ReturnType == typeof(string) ? Directory : throw new NotSupportedException(targetMethod?.Name);
}

public class SerializerProxy : DispatchProxy
{
    protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
    {
        if (targetMethod?.Name == "SerializeToFile")
        {
            var value = args![0]!;
            using var stream = File.Create((string)args[1]!);
            new XmlSerializer(value.GetType()).Serialize(stream, value);
            return null;
        }
        if (targetMethod?.Name == "DeserializeFromFile")
        {
            using var stream = File.OpenRead((string)args![1]!);
            return new XmlSerializer((Type)args[0]!).Deserialize(stream);
        }
        throw new NotSupportedException(targetMethod?.Name);
    }
}

public sealed class FixtureAuthentication : AuthenticationHandler<AuthenticationSchemeOptions>
{
    public FixtureAuthentication(IOptionsMonitor<AuthenticationSchemeOptions> options, ILoggerFactory logger, UrlEncoder encoder)
        : base(options, logger, encoder)
    {
    }

    protected override Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        var role = Request.Headers["X-Fixture-Role"].ToString();
        if (role is not ("Admin" or "Reader")) return Task.FromResult(AuthenticateResult.NoResult());
        var identity = new ClaimsIdentity(
            [new Claim(ClaimTypes.NameIdentifier, "fixture-user"), new Claim(ClaimTypes.Role, role)], Scheme.Name);
        return Task.FromResult(AuthenticateResult.Success(new AuthenticationTicket(new ClaimsPrincipal(identity), Scheme.Name)));
    }
}
