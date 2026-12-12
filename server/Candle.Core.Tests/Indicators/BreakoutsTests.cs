using System.Text.Json;
using Candle.Core.Indicators;
using Candle.Core.Market;

namespace Candle.Core.Tests.Indicators;

/// <summary>The port of the ProRealTime indicator cassures, on the example of its comments and on built series.</summary>
public class BreakoutsTests
{
    private static readonly string Fixtures = Path.Combine(AppContext.BaseDirectory, "Indicators", "Fixtures");

    /// <summary>Weekly bars written by Fixtures/make_breakouts_fixture.py.</summary>
    private static List<Bar> Weekly(string name)
    {
        using var json = JsonDocument.Parse(File.ReadAllText(Path.Combine(Fixtures, $"{name}_1w.json")));
        return json.RootElement.GetProperty("bars").EnumerateArray()
            .Select(b => new Bar(DateTimeOffset.FromUnixTimeSeconds(b[0].GetInt64()), b[1].GetDecimal(), b[2].GetDecimal(),
                b[3].GetDecimal(), b[4].GetDecimal(), b[5].GetDecimal()))
            .ToList();
    }

    private static int WeekOf(List<Bar> bars, int year, int month, int day) =>
        bars.FindIndex(b => DateOnly.FromDateTime(b.Time.AddHours(12).UtcDateTime) == new DateOnly(year, month, day));

    /// <summary>The script's example: Société Générale, sign of strength on 28/10/2024, breakout on 13/01/2025.</summary>
    [Fact]
    public void SocieteGeneraleBreakoutIsValidatedByTheSignOfStrengthBefore()
    {
        var bars = Weekly("GLE-PA");
        var lines = Breakouts.Compute(bars);
        var sos = WeekOf(bars, 2024, 10, 28);
        var breakout = WeekOf(bars, 2025, 1, 13);

        Assert.Equal(1m, lines["strength"][sos]);
        Assert.Equal(Breakouts.SignOfStrengthBefore, lines["signal"][breakout]);
        Assert.Equal(104m, lines["level"][breakout]);
        Assert.Equal(11m, lines["strengthAge"][breakout]);
        // Validated: it does not wait for a late peak.
        Assert.Null(lines["waiting"][breakout]);
        Assert.All(Enumerable.Range(breakout, 7), i => Assert.Null(lines["late"][i]));
    }

    /// <summary>Each bar's values come from that bar and the ones before: revealing more bars changes none of them.</summary>
    [Fact]
    public void ValuesDoNotDependOnLaterBars()
    {
        var bars = Weekly("GLE-PA");
        var full = Breakouts.Compute(bars);
        for (var count = 1; count <= bars.Count; count += 7)
        {
            var partial = Breakouts.Compute(bars.Take(count).ToList());
            foreach (var (name, values) in partial)
                Assert.True(values.SequenceEqual(full[name].Take(count)), $"{name} changes after {count} bars");
        }
    }

    /// <summary>
    /// 130 flat bars whose volume alternates 500 / 1500 (threshold of a peak 1.6), then a close above every
    /// resistance with the volumes given, closes rising by 1.
    /// </summary>
    private static List<Bar> FlatThenBreakout(params decimal[] volumes)
    {
        var bars = new List<Bar>();
        var start = new DateTimeOffset(2020, 1, 6, 0, 0, 0, TimeSpan.Zero);
        for (var i = 0; i < 130; i++)
            bars.Add(new Bar(start.AddDays(7 * i), 100, 100.5m, 99.5m, 100, i % 2 == 0 ? 500 : 1500));
        for (var i = 0; i < volumes.Length; i++)
        {
            var close = 102m + i;
            bars.Add(new Bar(start.AddDays(7 * (130 + i)), close - 1, close + 0.5m, close - 1.5m, close, volumes[i]));
        }
        return bars;
    }

    [Fact]
    public void BreakoutWithoutVolumeWaitsForALatePeak()
    {
        var lines = Breakouts.Compute(FlatThenBreakout(1000, 1000, 1000, 5000));

        Assert.Equal(Breakouts.Unconfirmed, lines["signal"][130]);
        Assert.Equal(104m, lines["level"][130]);
        Assert.Equal([0m, 1m, 2m], lines["waiting"][130..133]);
        Assert.Equal(4.8m, lines["late"][133]);
        Assert.Null(lines["waiting"][133]);
    }

    [Fact]
    public void SustainedVolumeIsToldTwoBarsAfterTheBreakout()
    {
        var lines = Breakouts.Compute(FlatThenBreakout(1500, 1500, 1500));

        Assert.Equal(Breakouts.Unconfirmed, lines["signal"][130]);
        Assert.Null(lines["sustained"][131]);
        Assert.Equal(1.5m, lines["sustained"][132]);
        // Validated: no longer waiting for a peak.
        Assert.Null(lines["waiting"][132]);
    }

    [Fact]
    public void BreakoutOnAVolumePeakIsValidated()
    {
        var lines = Breakouts.Compute(FlatThenBreakout(3000));

        Assert.Equal(Breakouts.Peak, lines["signal"][130]);
        Assert.Equal(3m, lines["volume"][130]);
        Assert.Null(lines["waiting"][130]);
    }

    [Fact]
    public void FallingBackUnderTheLevelEndsTheWait()
    {
        var bars = FlatThenBreakout(1000, 1000);
        bars.Add(bars[^1] with { Time = bars[^1].Time.AddDays(7), Open = 101, High = 101, Low = 98, Close = 99, Volume = 5000 });
        var lines = Breakouts.Compute(bars);

        Assert.Equal(1m, lines["waiting"][131]);
        Assert.Null(lines["waiting"][132]);
        Assert.Null(lines["late"][132]);
    }
}
