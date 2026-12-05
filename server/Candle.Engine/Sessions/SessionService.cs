using System.Collections.Concurrent;
using Candle.Engine.MarketData;
using Candle.Core.Indicators;
using Candle.Core.Market;
using Candle.Core.Patterns;
using Candle.Core.Replay;
using Candle.Core.Trading;

namespace Candle.Engine.Sessions;

public sealed record CreateSessionRequest(
    string Provider,
    string Symbol,
    string Interval,
    DateTimeOffset Start,
    int? Warmup = null,
    int Count = 1000,
    decimal InitialBalance = 10_000m,
    decimal FeeRate = 0.001m,
    IReadOnlyList<IndicatorDefinition>? Indicators = null,
    ChartPatternOptions? Patterns = null);

/// <summary>
/// Whether the chart patterns are shown, with the settings calibrated for the session's unit.
/// </summary>
/// <param name="AllPatterns">Every figure of the history, or only the best one forming or broken recently.</param>
public sealed record ChartPatternOptions(bool Enabled, bool AllPatterns = true)
{
    public ChartPatternSettings? SettingsFor(string interval) =>
        Enabled ? ChartPatternSettings.For(interval) with { AllPatterns = AllPatterns } : null;
}

public sealed class SessionService(MarketDataService marketData)
{
    private const int MaxBars = 5000;

    /// <summary>Asks providers for everything they have: Yahoo goes back to 1928 for some indices.</summary>
    private static readonly DateTimeOffset EarliestHistory = new(1900, 1, 1, 0, 0, 0, TimeSpan.Zero);

    private readonly ConcurrentDictionary<Guid, ReplaySession> _sessions = new();

    /// <summary>
    /// Loads <c>Warmup</c> bars of history before <c>Start</c> (shown immediately), or all the
    /// history available when it is null, and up to <c>Count</c> bars after it (revealed one by one).
    /// </summary>
    public async Task<ReplaySession> CreateAsync(CreateSessionRequest request, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(request.Symbol))
            throw new ArgumentException("Le symbole est obligatoire.");
        if (request.Warmup is < 1 || request.Count is < 1 or > MaxBars)
            throw new ArgumentException($"L'historique doit être positif et le nombre de bougies entre 1 et {MaxBars}.");
        if (request.InitialBalance <= 0 || request.FeeRate < 0)
            throw new ArgumentException("Capital ou frais invalides.");

        var provider = marketData.GetProvider(request.Provider);
        var duration = Intervals.Duration(request.Interval);
        var factor = provider.CalendarFactor(request.Interval);
        var from = request.Warmup is { } warmup ? request.Start - duration * (warmup * factor) : EarliestHistory;
        var to = Min(DateTimeOffset.UtcNow, request.Start + duration * (request.Count * factor));
        if (request.Start >= DateTimeOffset.UtcNow)
            throw new ArgumentException("La date de départ doit être dans le passé.");

        var bars = await marketData.GetBarsAsync(provider.Name, request.Symbol.Trim(), request.Interval, from, to, ct);
        // Only bars over before the start day are history: the week of the start would otherwise show days
        // still to come.
        var startDay = DateOnly.FromDateTime(request.Start.UtcDateTime);
        var history = bars.Where(b => LastDay(b, request.Interval) < startDay).TakeLast(request.Warmup ?? int.MaxValue).ToList();
        var future = bars.Where(b => LastDay(b, request.Interval) >= startDay).Take(request.Count).ToList();
        if (history.Count == 0)
            throw new MarketDataException("Aucune donnée avant la date de départ : symbole inconnu ou historique indisponible.");
        if (future.Count == 0)
            throw new MarketDataException("Aucune donnée après la date de départ.");

        var session = new ReplaySession(provider.Name, request.Symbol.Trim().ToUpperInvariant(), request.Interval,
            [.. history, .. future], history.Count - 1, new TradingAccount(request.InitialBalance, request.FeeRate));
        if (request.Indicators is { Count: > 0 } indicators)
            await SetIndicatorsAsync(session, indicators, ct);
        if (request.Patterns is { } patterns)
            session.SetPatterns(patterns.SettingsFor(session.Interval));
        _sessions[session.Id] = session;
        return session;
    }

    /// <summary>
    /// Loads the benchmark indices needed by relative strength indicators over the session's span,
    /// then replaces the session's indicators. Returns their values for all visible bars.
    /// </summary>
    public async Task<IReadOnlyList<IndicatorValues>> SetIndicatorsAsync(ReplaySession session,
        IReadOnlyList<IndicatorDefinition> indicators, CancellationToken ct)
    {
        indicators = indicators
            .Select(i => i with
            {
                Benchmark = string.IsNullOrWhiteSpace(i.Benchmark) ? null : i.Benchmark.Trim(),
                BenchmarkProvider = string.IsNullOrWhiteSpace(i.BenchmarkProvider) ? session.Provider : i.BenchmarkProvider,
            })
            .ToList();
        var (from, to) = session.DataRange;
        var benchmarks = new Dictionary<string, IReadOnlyList<Bar>>(StringComparer.OrdinalIgnoreCase);

        foreach (var indicator in indicators.Where(i => i.Type == IndicatorType.RelativeStrength && i.SourceId is null))
        {
            if (indicator.Benchmark is null)
                throw new ArgumentException("Choisissez le symbole de comparaison de la force relative.");
            if (benchmarks.ContainsKey(indicator.BenchmarkKey!))
                continue;

            var bars = await marketData.GetBarsAsync(indicator.BenchmarkProvider!, indicator.Benchmark, session.Interval,
                from, Min(DateTimeOffset.UtcNow, to), ct);
            if (bars.Count == 0)
                throw new MarketDataException($"Aucune donnée pour le symbole de comparaison {indicator.Benchmark}.");
            benchmarks[indicator.BenchmarkKey!] = bars;
        }

        lock (session.Gate)
        {
            session.SetIndicators(indicators, benchmarks);
            return session.ComputeIndicators();
        }
    }

    public ReplaySession Get(Guid id) =>
        _sessions.TryGetValue(id, out var session) ? session : throw new KeyNotFoundException($"Session {id} introuvable.");

    public bool Delete(Guid id) => _sessions.TryRemove(id, out _);

    private static DateTimeOffset Min(DateTimeOffset a, DateTimeOffset b) => a < b ? a : b;

    /// <summary>
    /// Last calendar day a bar covers: its own day, the Sunday ending its week, or the last day of its month.
    /// </summary>
    private static DateOnly LastDay(Bar bar, string interval)
    {
        var day = Intervals.Day(bar.Time);
        return interval switch
        {
            "1w" => day.AddDays(6 - ((int)day.DayOfWeek + 6) % 7),
            "1mo" => new DateOnly(day.Year, day.Month, 1).AddMonths(1).AddDays(-1),
            _ => day,
        };
    }
}
