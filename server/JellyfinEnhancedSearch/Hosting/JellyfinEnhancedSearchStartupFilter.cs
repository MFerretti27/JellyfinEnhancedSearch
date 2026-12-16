using System.Text;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;

namespace Jellyfin.Plugin.JellyfinEnhancedSearch.Hosting;

public sealed class JellyfinEnhancedSearchStartupFilter : IStartupFilter
{
    private const string InjectionMarker = "<!-- JELLYFINENHANCEDSEARCH-INJECTED -->";
    private const string ScriptPath = "JellyfinEnhancedSearch/Client.js";

    public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next)
    {
        return app =>
        {
            app.Use(async (context, nextMiddleware) =>
            {
                if (Plugin.Instance?.Configuration.Enabled == false
                    || !HttpMethods.IsGet(context.Request.Method) || !IsIndexRequest(context.Request.Path))
                {
                    await nextMiddleware();
                    return;
                }

                var originalAcceptEncoding = context.Request.Headers.AcceptEncoding;
                var originalIfMatch = context.Request.Headers.IfMatch;
                var originalIfNoneMatch = context.Request.Headers.IfNoneMatch;
                var originalIfModifiedSince = context.Request.Headers.IfModifiedSince;
                var originalIfUnmodifiedSince = context.Request.Headers.IfUnmodifiedSince;
                var originalIfRange = context.Request.Headers.IfRange;
                var originalRange = context.Request.Headers.Range;
                var originalBody = context.Response.Body;
                await using var buffer = new MemoryStream();
                context.Request.Headers.AcceptEncoding = "identity";
                context.Request.Headers.Remove("If-Match");
                context.Request.Headers.Remove("If-None-Match");
                context.Request.Headers.Remove("If-Modified-Since");
                context.Request.Headers.Remove("If-Unmodified-Since");
                context.Request.Headers.Remove("If-Range");
                context.Request.Headers.Remove("Range");
                context.Response.Body = buffer;

                try
                {
                    await nextMiddleware();
                    buffer.Position = 0;

                    if (context.Response.StatusCode != StatusCodes.Status200OK
                        || !(context.Response.ContentType?.StartsWith("text/html", StringComparison.OrdinalIgnoreCase) ?? false)
                        || context.Response.Headers.ContainsKey("Content-Encoding"))
                    {
                        await buffer.CopyToAsync(originalBody, context.RequestAborted);
                        return;
                    }

                    context.Response.Headers.Remove("ETag");
                    context.Response.Headers.Remove("Last-Modified");
                    context.Response.Headers.CacheControl = "no-store";

                    using var reader = new StreamReader(buffer, Encoding.UTF8, detectEncodingFromByteOrderMarks: true, leaveOpen: true);
                    var html = await reader.ReadToEndAsync(context.RequestAborted);
                    var scriptUrl = GetScriptUrl(context.Request.Path);
                    var scriptTag = $"{InjectionMarker}<script defer src=\"{scriptUrl}\"></script>";
                    var headEnd = html.IndexOf("</head>", StringComparison.OrdinalIgnoreCase);
                    var bodyEnd = html.IndexOf("</body>", StringComparison.OrdinalIgnoreCase);
                    var insertAt = headEnd >= 0 ? headEnd : bodyEnd;

                    if (html.Contains(InjectionMarker, StringComparison.OrdinalIgnoreCase)
                        || html.Contains("<!-- JELLYDISCOVER-INJECTED -->", StringComparison.OrdinalIgnoreCase)
                        || insertAt < 0)
                    {
                        buffer.Position = 0;
                        await buffer.CopyToAsync(originalBody, context.RequestAborted);
                        return;
                    }

                    html = html.Insert(insertAt, scriptTag);
                    var output = Encoding.UTF8.GetBytes(html);
                    context.Response.ContentLength = output.Length;
                    await originalBody.WriteAsync(output, context.RequestAborted);
                }
                finally
                {
                    context.Response.Body = originalBody;
                    context.Request.Headers.AcceptEncoding = originalAcceptEncoding;
                    context.Request.Headers.IfMatch = originalIfMatch;
                    context.Request.Headers.IfNoneMatch = originalIfNoneMatch;
                    context.Request.Headers.IfModifiedSince = originalIfModifiedSince;
                    context.Request.Headers.IfUnmodifiedSince = originalIfUnmodifiedSince;
                    context.Request.Headers.IfRange = originalIfRange;
                    context.Request.Headers.Range = originalRange;
                }
            });

            next(app);
        };
    }

    private static bool IsIndexRequest(PathString path)
    {
        var value = path.Value ?? string.Empty;
        return value == "/"
            || value.EndsWith("/index.html", StringComparison.OrdinalIgnoreCase)
            || value.EndsWith("/web", StringComparison.OrdinalIgnoreCase)
            || value.EndsWith("/web/", StringComparison.OrdinalIgnoreCase);
    }

    private static string GetScriptUrl(PathString path)
    {
        var value = path.Value ?? string.Empty;
        if (value.EndsWith("/web", StringComparison.OrdinalIgnoreCase)) return "./JellyfinEnhancedSearch/Client.js";
        return value.EndsWith("/web/", StringComparison.OrdinalIgnoreCase)
            || value.EndsWith("/web/index.html", StringComparison.OrdinalIgnoreCase)
                ? "../JellyfinEnhancedSearch/Client.js"
                : "JellyfinEnhancedSearch/Client.js";
    }
}
