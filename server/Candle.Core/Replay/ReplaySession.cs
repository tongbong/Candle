using Candle.Core.Indicators;
using Candle.Core.Market;
using Candle.Core.Patterns;
using Candle.Core.Trading;

namespace Candle.Core.Replay;

/// <param name="From">Index, among the bars shown, of the first bar that changed.</param>
public sealed record StepResult(IReadOnlyList<Bar> Bars, IReadOnlyList<TradingEvent> Events, bool Finished, int From = 0);

/// <summary>
/// Replays a fixed series of daily bars one day at a time, shown in the unit chosen: days, or weeks and months made of
/// the days revealed so far, the last of which may be incomplete. Only days up to the cursor are ever exposed, so the
/// future stays hidden from the trader; orders are filled day by day whatever the unit shown.
/// </summary>
public sealed class ReplaySession
{
    private readonly IReadOnlyList<Bar> _days;
    private int _cursor;
    /// <summary>For each day, the position of its period among the bars shown.</summary>
    private int[] _periods = [];
    /// <summary>The bars shown, made of the days revealed.</summary>
    private readonly List<Bar> _visible = [];
    private IReadOnlyList<IndicatorDefinition> _indicators = [];
    private IReadOnlyDictionary<string, IReadOnlyList<Bar>> _benchmarks = new Dictionary<string, IReadOnlyList<Bar>>();

    /// <param name="days">Daily bars, sorted by time.</param>
    /// <param name="startIndex">Last day revealed at the start.</param>
    /// <param name="interval">Unit shown: "1d", "1w" or "1mo".</param>
    public ReplaySession(string provider, string symbol, string interval, IReadOnlyList<Bar> days, int startIndex, TradingAccount account)
    {
        if (startIndex < 0 || startIndex >= days.Count)
            throw new ArgumentOutOfRangeException(nameof(startIndex), "Start index must point inside the bar series.");

        Provider = provider;
        Symbol = symbol;
        Account = account;
        _days = days;
        _cursor = startIndex;
        Interval = interval;
        ShowIn(interval);
    }

    public Guid Id { get; } = Guid.NewGuid();
    public string Provider { get; }
    public string Symbol { get; }
    /// <summary>Unit of the bars shown.</summary>
    public string Interval { get; private set; }
    public TradingAccount Account { get; }

    /// <summary>Guards concurrent requests on the same session.</summary>
    public Lock Gate { get; } = new();

    /// <summary>The last day revealed, whose close is the current price.</summary>
    public Bar Current => _days[_cursor];
    public bool IsFinished => _cursor >= _days.Count - 1;
    /// <summary>Bars of the unit shown still to come, the end of the current one included.</summary>
    public int RemainingBars => IsFinished ? 0 : _periods[^1] - _periods[_cursor + 1] + 1;
    public IReadOnlyList<Bar> VisibleBars => _visible;

    /// <summary>Period covered by the whole series, used to load benchmark data over the same span.</summary>
    public (DateTimeOffset From, DateTimeOffset To) DataRange => (_days[0].Time, Intervals.BarEnd("1d", _days[^1].Time));

    public IReadOnlyList<IndicatorDefinition> Indicators => _indicators;

    /// <summary>Settings of the chart pattern detection; null when the figures are not shown.</summary>
    public ChartPatternSettings? PatternSettings { get; private set; }

    /// <summary>Unit the figures are looked for in, when not the one shown (monthly figures on a weekly chart).</summary>
    public string? PatternInterval { get; private set; }

    /// <summary>
    /// Shows the figures with these settings, looked for in <paramref name="interval"/> or in the unit shown, or stops
    /// when null. Invalid settings change nothing.
    /// </summary>
    public void SetPatterns(ChartPatternSettings? settings, string? interval = null)
    {
        settings?.Validate();
        ValidateUnit(interval);
        PatternSettings = settings;
        PatternInterval = interval;
    }

    /// <summary>
    /// Figures found in the days revealed only, as a trader would have seen them at the current day; null when the
    /// figures are not shown. They are found again at each step: a line may only appear once a later high confirms it.
    /// Their points are on the bars of their own unit.
    /// </summary>
    public IReadOnlyList<ChartPattern>? DetectPatterns() =>
        PatternSettings is { } settings ? ChartPatternDetector.Detect(SeriesIn(PatternInterval ?? Interval).Bars, settings) : null;

    /// <summary>
    /// Reveals the days up to the end of the <paramref name="count"/>-th bar to come: with 1, the end of the current
    /// week or month if it is incomplete, else the next one whole. Returns the bars that changed, the current one first
    /// if it was extended, then the new ones.
    /// </summary>
    public StepResult Step(int count = 1)
    {
        if (count < 1)
            throw new ArgumentOutOfRangeException(nameof(count), "Step count must be at least 1.");

        var events = new List<TradingEvent>();
        var changed = _visible.Count;
        if (!IsFinished)
        {
            var last = _periods[_cursor + 1] + count - 1;
            changed = _periods[_cursor + 1];
            while (!IsFinished && _periods[_cursor + 1] <= last)
            {
                _cursor++;
                Reveal(_cursor);
                events.AddRange(Account.OnBar(Current));
            }
        }

        if (IsFinished && Account.CloseAtEndOfData(Current) is { } closed)
            events.Add(closed);

        return new StepResult(_visible.Skip(changed).ToList(), events, IsFinished, changed);
    }

    /// <summary>
    /// Shows the bars in another unit, with indicators and figures to match, at the same day. Nothing changes if the
    /// unit or an indicator is invalid.
    /// </summary>
    public void ChangeInterval(string interval, IReadOnlyList<IndicatorDefinition> indicators,
        IReadOnlyDictionary<string, IReadOnlyList<Bar>> benchmarks, ChartPatternSettings? patterns, string? patternInterval = null)
    {
        patterns?.Validate();
        ValidateUnit(patternInterval);
        var previous = Interval;
        ShowIn(interval);
        try
        {
            SetIndicators(indicators, benchmarks);
        }
        catch
        {
            ShowIn(previous);
            throw;
        }
        PatternSettings = patterns;
        PatternInterval = patternInterval;
    }

    /// <summary>Groups the days into periods of <paramref name="interval"/> and rebuilds the bars shown.</summary>
    private void ShowIn(string interval)
    {
        var periods = new int[_days.Count];
        DateOnly? period = null;
        var index = -1;
        for (var i = 0; i < _days.Count; i++)
        {
            var start = Intervals.PeriodStart(interval, _days[i].Time);
            if (start != period)
                index++;
            periods[i] = index;
            period = start;
        }

        Interval = interval;
        _periods = periods;
        _visible.Clear();
        for (var i = 0; i <= _cursor; i++)
            Reveal(i);
    }

    private void Reveal(int day)
    {
        var period = _periods[day];
        if (period < _visible.Count)
            _visible[period] = Intervals.Merge(_visible[period], _days[day]);
        else
            _visible.Add(_days[day]);
    }

    /// <summary>
    /// Replaces the indicators. <paramref name="benchmarks"/> holds the daily bars of every index used by
    /// a relative strength indicator, keyed by symbol. Nothing changes if a definition is invalid.
    /// </summary>
    public void SetIndicators(IReadOnlyList<IndicatorDefinition> indicators, IReadOnlyDictionary<string, IReadOnlyList<Bar>> benchmarks)
    {
        if (indicators.Select(i => i.Id).Distinct().Count() != indicators.Count)
            throw new ArgumentException("Chaque indicateur doit avoir un identifiant unique.");

        // Computing once validates every parameter, source and unit before the session is changed.
        ComputeAll(indicators, benchmarks);

        _indicators = indicators;
        _benchmarks = benchmarks;
    }

    /// <summary>
    /// Indicator values from the bar <paramref name="from"/> shown, computed from the days revealed only so that no
    /// indicator can look ahead. An indicator of a higher unit gives each bar the value of its period, which changes
    /// until the period ends: its values start earlier, at the first bar of the period of <paramref name="from"/>.
    /// </summary>
    public IReadOnlyList<IndicatorValues> ComputeIndicators(int from = 0)
    {
        from = Math.Clamp(from, 0, _visible.Count);
        return ComputeAll(_indicators, _benchmarks)
            .Select(c =>
            {
                var start = c.Map is { } map ? PeriodStartIndex(map, from) : from;
                return new IndicatorValues(c.Values.Id,
                    c.Values.Lines.ToDictionary(line => line.Key, line => line.Value[start..]), start);
            })
            .ToList();
    }

    /// <summary>First bar shown in the same period of the indicator's unit as the bar <paramref name="index"/>.</summary>
    private static int PeriodStartIndex(int[] map, int index)
    {
        if (index >= map.Length)
            return index;
        while (index > 0 && map[index - 1] == map[index])
            index--;
        return index;
    }

    /// <summary>
    /// Bars of a unit made of the days revealed, the last one maybe incomplete. <c>Map</c> gives, for each bar shown, the
    /// bar of that unit holding its last day; null for the unit shown.
    /// </summary>
    private sealed record UnitSeries(IReadOnlyList<Bar> Bars, int[]? Map);

    private UnitSeries SeriesIn(string unit)
    {
        if (unit == Interval)
            return new UnitSeries(_visible, null);
        ValidateUnit(unit);
        var bars = new List<Bar>();
        var map = new int[_visible.Count];
        DateOnly? period = null;
        for (var day = 0; day <= _cursor; day++)
        {
            var start = Intervals.PeriodStart(unit, _days[day].Time);
            if (start == period)
                bars[^1] = Intervals.Merge(bars[^1], _days[day]);
            else
                bars.Add(_days[day]);
            period = start;
            map[_periods[day]] = bars.Count - 1;
        }
        return new UnitSeries(bars, map);
    }

    private static void ValidateUnit(string? unit)
    {
        if (unit is not null && !Intervals.All.Contains(unit))
            throw new ArgumentException($"Unité inconnue : {unit}.");
    }

    /// <summary>
    /// Computes in order, so that a moving average can use an indicator listed before it, in that indicator's unit.
    /// Each indicator is computed on the bars of its unit, then given to the bars shown.
    /// </summary>
    private List<(IndicatorValues Values, int[]? Map)> ComputeAll(IReadOnlyList<IndicatorDefinition> indicators,
        IReadOnlyDictionary<string, IReadOnlyList<Bar>> benchmarks)
    {
        var series = new Dictionary<string, UnitSeries>();
        var computed = new Dictionary<string, (string Unit, IReadOnlyDictionary<string, decimal?[]> Lines)>();
        var results = new List<(IndicatorValues, int[]?)>();
        foreach (var indicator in indicators)
        {
            // A moving average of an indicator is in the unit of that indicator.
            var unit = indicator.SourceId is { } source && computed.TryGetValue(source, out var parent)
                ? parent.Unit
                : indicator.Interval ?? Interval;
            if (!series.TryGetValue(unit, out var unitSeries))
                series[unit] = unitSeries = SeriesIn(unit);
            var bars = unitSeries.Bars;

            var lines = indicator switch
            {
                { SourceId: not null } => IndicatorEngine.ComputeOnSeries(indicator, SourceValues(indicator, computed)),
                { SourceLine: IndicatorDefinition.VolumeSource } =>
                    IndicatorEngine.ComputeOnSeries(indicator, bars.Select(b => (decimal?)b.Volume).ToArray()),
                _ => IndicatorEngine.Compute(indicator, bars, BenchmarkFor(indicator, benchmarks, unit), unit),
            };
            computed[indicator.Id] = (unit, lines);

            var shown = unitSeries.Map is { } map
                ? lines.ToDictionary(line => line.Key, line => map.Select(i => line.Value[i]).ToArray())
                : lines;
            results.Add((new IndicatorValues(indicator.Id, shown), unitSeries.Map));
        }
        return results;
    }

    private static decimal?[] SourceValues(IndicatorDefinition indicator,
        Dictionary<string, (string Unit, IReadOnlyDictionary<string, decimal?[]> Lines)> computed)
    {
        if (!computed.TryGetValue(indicator.SourceId!, out var source))
            throw new ArgumentException($"L'indicateur source « {indicator.SourceId} » doit être placé avant « {indicator.Id} ».");
        var line = indicator.SourceLine ?? source.Lines.Keys.First();
        return source.Lines.TryGetValue(line, out var values)
            ? values
            : throw new ArgumentException($"La ligne « {line} » n'existe pas dans l'indicateur « {indicator.SourceId} ».");
    }

    /// <summary>
    /// The benchmark's daily bars up to the current day, in <paramref name="unit"/>: an incomplete week of the asset is
    /// compared with the same days of the index, not with its whole week.
    /// </summary>
    private IReadOnlyList<Bar>? BenchmarkFor(IndicatorDefinition indicator, IReadOnlyDictionary<string, IReadOnlyList<Bar>> benchmarks,
        string unit)
    {
        if (indicator.BenchmarkKey is not { } key || !benchmarks.TryGetValue(key, out var days))
            return null;
        var today = Intervals.Day(Current.Time);
        return Intervals.Aggregate(days.TakeWhile(d => Intervals.Day(d.Time) <= today), unit);
    }

    public void PlaceMarketOrder(Side side, decimal quantity, decimal? stopLoss, decimal? takeProfit)
    {
        EnsureNotFinished();
        Account.PlaceMarketOrder(side, quantity, stopLoss, takeProfit, Current.Close);
    }

    public void ClosePosition()
    {
        EnsureNotFinished();
        Account.ClosePosition();
    }

    public void SetStops(decimal? stopLoss, decimal? takeProfit) => Account.SetStops(stopLoss, takeProfit, Current.Close);

    private void EnsureNotFinished()
    {
        if (IsFinished)
            throw new TradingException("Le replay est terminé.");
    }
}
