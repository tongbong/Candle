using System.Text.Json;
using Candle.Core.Market;
using Candle.Engine.Json;
using Microsoft.Extensions.Logging;

namespace Candle.Engine.MarketData;

/// <param name="CacheDirectory">Where complete windows are kept between runs; none in the browser.</param>
public sealed record MarketDataOptions(string? CacheDirectory);

/// <summary>Routes requests to the right provider and caches complete (past) windows on disk.</summary>
public sealed class MarketDataService(IEnumerable<IMarketDataProvider> providers, MarketDataOptions options,
    ILogger<MarketDataService> logger)
{

    /// <summary>Changes whenever the bars of a provider change, so that older cached files are ignored.</summary>
    private const int CacheVersion = 2;

    private readonly Dictionary<string, IMarketDataProvider> _providers = providers.ToDictionary(p => p.Name);

    public IEnumerable<IMarketDataProvider> Providers => _providers.Values;

    public IMarketDataProvider GetProvider(string name) =>
        _providers.TryGetValue(name, out var provider)
            ? provider
            : throw new ArgumentException($"Fournisseur inconnu : {name}.");

    public async Task<IReadOnlyList<Bar>> GetBarsAsync(string providerName, string symbol, string interval,
        DateTimeOffset from, DateTimeOffset to, CancellationToken ct)
    {
        var provider = GetProvider(providerName);
        if (!provider.Intervals.Contains(interval))
            throw new ArgumentException($"{provider.Name} ne fournit pas l'intervalle {interval}.");

        var file = options.CacheDirectory is { } directory
            ? Path.Combine(directory,
                $"v{CacheVersion}_{provider.Name}_{Sanitize(symbol)}_{interval}_{from.ToUnixTimeSeconds()}_{to.ToUnixTimeSeconds()}.json")
            : null;
        if (file is not null && File.Exists(file))
        {
            await using var cached = File.OpenRead(file);
            return (await JsonSerializer.DeserializeAsync(cached, CandleJsonContext.Default.ListBar, ct))!;
        }

        var bars = await provider.GetBarsAsync(symbol, interval, from, to, ct);
        logger.LogInformation("Fetched {Count} {Interval} bars of {Symbol} from {Provider}", bars.Count, interval, symbol, provider.Name);

        // A window reaching into the present is still growing, so only past windows are cached.
        if (file is not null && to < DateTimeOffset.UtcNow && bars.Count > 0)
        {
            Directory.CreateDirectory(options.CacheDirectory!);
            await using var output = File.Create(file);
            await JsonSerializer.SerializeAsync(output, bars.ToList(), CandleJsonContext.Default.ListBar, ct);
        }

        return bars;
    }

    private static string Sanitize(string symbol) =>
        string.Concat(symbol.Select(c => char.IsLetterOrDigit(c) ? c : '-')).ToUpperInvariant();
}
