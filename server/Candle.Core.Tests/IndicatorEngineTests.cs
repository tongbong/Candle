using Candle.Core.Indicators;
using Candle.Core.Market;
using Candle.Core.Replay;
using Candle.Core.Trading;

namespace Candle.Core.Tests;

public class IndicatorEngineTests
{
    private static readonly DateTimeOffset T0 = new(2024, 1, 1, 0, 0, 0, TimeSpan.Zero);
    private static readonly TimeSpan Day = TimeSpan.FromDays(1);

    /// <summary>A deterministic zig-zag trend, enough to exercise every indicator.</summary>
    private static List<Bar> Series(int count, decimal start = 100m, decimal drift = 0.3m) =>
        Enumerable.Range(0, count).Select(i =>
        {
            var close = start + i * drift + (decimal)Math.Sin(i / 3.0) * 4m;
            return new Bar(T0 + i * Day, close - 0.5m, close + 1.5m, close - 1.5m, close, 1000m + i);
        }).ToList();

    public static TheoryData<IndicatorType> AllTypes => new()
    {
        IndicatorType.Sma, IndicatorType.Ema, IndicatorType.Bollinger, IndicatorType.Rsi,
        IndicatorType.Macd, IndicatorType.Sar, IndicatorType.Supertrend, IndicatorType.RelativeStrength,
    };

    [Theory]
    [MemberData(nameof(AllTypes))]
    public void Values_on_a_prefix_match_the_full_series(IndicatorType type)
    {
        var bars = Series(200);
        var benchmark = Series(200, start: 50m, drift: 0.1m);
        var definition = new IndicatorDefinition("x", type, Benchmark: "IDX");

        var full = IndicatorEngine.Compute(definition, bars, benchmark, Day);
        var prefix = IndicatorEngine.Compute(definition, bars.Take(120).ToList(), benchmark, Day);

        foreach (var (line, values) in prefix)
        {
            Assert.Equal(120, values.Length);
            Assert.Equal(full[line].Take(120), values);
        }
        // Some lines may legitimately stay empty, e.g. the downtrend band of a supertrend in a rising market.
        Assert.Contains(prefix.Values.SelectMany(v => v), v => v.HasValue);
    }

    [Fact]
    public void Sma_warms_up_then_averages_closes()
    {
        var bars = Series(10);
        var values = IndicatorEngine.Compute(new IndicatorDefinition("sma", IndicatorType.Sma,
            new Dictionary<string, decimal> { ["period"] = 3 }), bars, null, Day)["value"];

        Assert.Null(values[1]);
        Assert.Equal((bars[0].Close + bars[1].Close + bars[2].Close) / 3, values[2]!.Value, 6);
    }

    [Fact]
    public void Relative_strength_is_rebased_to_100_and_aligned_across_time_zones()
    {
        var bars = Series(5);
        // Benchmark bars open 6 hours later each day, like a market in another time zone.
        var benchmark = Series(5, start: 50m).Select(b => b with { Time = b.Time.AddHours(6) }).ToList();

        var lines = IndicatorEngine.RelativeStrength(bars, benchmark, Day, period: 2);

        Assert.Equal(100m, lines["ratio"][0]);
        var expected = bars[3].Close / benchmark[3].Close / (bars[0].Close / benchmark[0].Close) * 100m;
        Assert.Equal(expected, lines["ratio"][3]!.Value, 4);
        Assert.Null(lines["average"][0]);
        Assert.Equal(((lines["ratio"][0] + lines["ratio"][1]) / 2)!.Value, lines["average"][1]!.Value, 5);
    }

    [Fact]
    public void Rejects_invalid_period()
    {
        var definition = new IndicatorDefinition("bad", IndicatorType.Rsi, new Dictionary<string, decimal> { ["period"] = 0 });

        Assert.Throws<ArgumentException>(() => IndicatorEngine.Compute(definition, Series(30), null, Day));
    }

    [Fact]
    public void Session_returns_indicator_values_for_revealed_bars_only()
    {
        var bars = Series(50);
        var session = new ReplaySession("test", "TEST", "1d", bars, startIndex: 29, new TradingAccount(1_000m));
        session.SetIndicators([new IndicatorDefinition("ema", IndicatorType.Ema)], new Dictionary<string, IReadOnlyList<Bar>>());

        Assert.Equal(30, session.ComputeIndicators().Single().Lines["value"].Length);

        session.Step(3);

        Assert.Equal(3, session.ComputeIndicators(3).Single().Lines["value"].Length);
        Assert.Equal(33, session.ComputeIndicators().Single().Lines["value"].Length);
    }

    [Fact]
    public void Invalid_indicator_leaves_session_unchanged()
    {
        var session = new ReplaySession("test", "TEST", "1d", Series(50), startIndex: 29, new TradingAccount(1_000m));
        session.SetIndicators([new IndicatorDefinition("ema", IndicatorType.Ema)], new Dictionary<string, IReadOnlyList<Bar>>());

        Assert.Throws<ArgumentException>(() => session.SetIndicators(
            [new IndicatorDefinition("rs", IndicatorType.RelativeStrength, Benchmark: "MISSING")],
            new Dictionary<string, IReadOnlyList<Bar>>()));

        Assert.Equal("ema", session.Indicators.Single().Id);
    }
}
