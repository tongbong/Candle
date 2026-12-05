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

/// <summary>The unit to show a session in, with its indicators and figures.</summary>
public sealed record IntervalRequest(
    string Interval,
    IReadOnlyList<IndicatorDefinition>? Indicators = null,
    ChartPatternOptions? Patterns = null);

/// <summary>
/// Whether the chart patterns are shown, with the settings calibrated for the session's unit.
/// </summary>
/// <param name="AllPatterns">Every figure of the history, or only the best one forming or broken recently.</param>
/// <param name="Interval">Unit the figures are looked for in, when not the one shown.</param>
public sealed record ChartPatternOptions(bool Enabled, bool AllPatterns = true, string? Interval = null)
{
    /// <summary>The settings calibrated for the unit of the figures: theirs, else <paramref name="shown"/>.</summary>
    public ChartPatternSettings? SettingsFor(string shown) =>
        Enabled ? ChartPatternSettings.For(Interval ?? shown) with { AllPatterns = AllPatterns } : null;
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

        // The session replays days, whatever the unit shown: the unit can then change during the replay.
        var days = await marketData.GetBarsAsync(provider.Name, request.Symbol.Trim(), "1d", from, to, ct);
        // History is the days before the start day, the week or month of the start shown as far as it has gone.
        var startDay = DateOnly.FromDateTime(request.Start.UtcDateTime);
        var history = LastPeriods(days.Where(b => Intervals.Day(b.Time) < startDay), request.Interval, request.Warmup);
        var future = FirstPeriods(days.Where(b => Intervals.Day(b.Time) >= startDay), request.Interval, request.Count,
            history.Count > 0 ? Intervals.PeriodStart(request.Interval, history[^1].Time) : null);
        if (history.Count == 0)
            throw new MarketDataException("Aucune donnée avant la date de départ : symbole inconnu ou historique indisponible.");
        if (future.Count == 0)
            throw new MarketDataException("Aucune donnée après la date de départ.");

        var session = new ReplaySession(provider.Name, request.Symbol.Trim().ToUpperInvariant(), request.Interval,
            [.. history, .. future], history.Count - 1, new TradingAccount(request.InitialBalance, request.FeeRate));
        if (request.Indicators is { Count: > 0 } indicators)
            await SetIndicatorsAsync(session, indicators, ct);
        if (request.Patterns is { } patterns)
            session.SetPatterns(patterns.SettingsFor(session.Interval), patterns.Interval);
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
        var (definitions, benchmarks) = await PrepareIndicatorsAsync(session, indicators, ct);
        lock (session.Gate)
        {
            session.SetIndicators(definitions, benchmarks);
            return session.ComputeIndicators();
        }
    }

    /// <summary>
    /// Shows the session in another unit at the same day, with the indicators and figures of that unit. Without
    /// indicators, the current ones are kept; without figure options, they stay shown or hidden as they were.
    /// </summary>
    public async Task ChangeIntervalAsync(ReplaySession session, IntervalRequest request, CancellationToken ct)
    {
        Intervals.Duration(request.Interval);
        var (definitions, benchmarks) = await PrepareIndicatorsAsync(session, request.Indicators ?? session.Indicators, ct);
        lock (session.Gate)
        {
            var (patterns, patternInterval) = request.Patterns is { } options
                ? (options.SettingsFor(request.Interval), options.Interval)
                : session.PatternSettings is { } current && session.PatternInterval is null
                    // Figures in the unit shown: calibrated for the new one.
                    ? (ChartPatternSettings.For(request.Interval) with { AllPatterns = current.AllPatterns }, null)
                    : (session.PatternSettings, session.PatternInterval);
            session.ChangeInterval(request.Interval, definitions, benchmarks, patterns, patternInterval);
        }
    }

    /// <summary>The definitions with their benchmark filled in, and the daily bars of every benchmark they use.</summary>
    private async Task<(IReadOnlyList<IndicatorDefinition>, Dictionary<string, IReadOnlyList<Bar>>)> PrepareIndicatorsAsync(
        ReplaySession session, IReadOnlyList<IndicatorDefinition> indicators, CancellationToken ct)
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

            var bars = await marketData.GetBarsAsync(indicator.BenchmarkProvider!, indicator.Benchmark, "1d",
                from, Min(DateTimeOffset.UtcNow, to), ct);
            if (bars.Count == 0)
                throw new MarketDataException($"Aucune donnée pour le symbole de comparaison {indicator.Benchmark}.");
            benchmarks[indicator.BenchmarkKey!] = bars;
        }
        return (indicators, benchmarks);
    }

    public ReplaySession Get(Guid id) =>
        _sessions.TryGetValue(id, out var session) ? session : throw new KeyNotFoundException($"Session {id} introuvable.");

    public bool Delete(Guid id) => _sessions.TryRemove(id, out _);

    private static DateTimeOffset Min(DateTimeOffset a, DateTimeOffset b) => a < b ? a : b;

    /// <summary>The days of the last <paramref name="count"/> periods of <paramref name="interval"/>; all of them when null.</summary>
    private static List<Bar> LastPeriods(IEnumerable<Bar> days, string interval, int? count)
    {
        var list = days.ToList();
        if (count is not { } n)
            return list;
        var periods = list.Select(d => Intervals.PeriodStart(interval, d.Time)).Distinct().ToList();
        if (periods.Count <= n)
            return list;
        var first = periods[^n];
        return list.Where(d => Intervals.PeriodStart(interval, d.Time) >= first).ToList();
    }

    /// <summary>
    /// The days of the first <paramref name="count"/> periods of <paramref name="interval"/>; the rest of the period
    /// already started, <paramref name="current"/>, counts as one.
    /// </summary>
    private static List<Bar> FirstPeriods(IEnumerable<Bar> days, string interval, int count, DateOnly? current)
    {
        var result = new List<Bar>();
        var seen = 0;
        DateOnly? period = current;
        foreach (var day in days)
        {
            var start = Intervals.PeriodStart(interval, day.Time);
            if (start != period)
                seen++;
            else if (seen == 0)
                seen = 1;
            if (seen > count)
                break;
            result.Add(day);
            period = start;
        }
        return result;
    }
}
