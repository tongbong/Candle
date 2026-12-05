using System.Text.Json;
using Candle.Core.Market;
using Candle.Core.Patterns;

namespace Candle.Core.Tests.Patterns;

/// <summary>
/// Compares the detector with figures.py (detecter_toutes) on real series. The expected figures are written
/// by Fixtures/generate_expected.py.
/// </summary>
public class ChartPatternDetectorTests
{
    private static readonly string Fixtures = Path.Combine(AppContext.BaseDirectory, "Patterns", "Fixtures");

    /// <summary>
    /// The calibrated settings of the series' unit, as generate_expected.py reads it: over the whole series, over
    /// the bars the ProRealTime indicator analyses (the profile's own lookback), and with a wider zigzag.
    /// </summary>
    private static ChartPatternSettings Settings(string interval, string caseName)
    {
        var profile = ChartPatternSettings.For(interval);
        return caseName switch
        {
            "all" => profile with { Lookback = null },
            "lookback" => profile,
            "zigzag" => profile with { Lookback = null, ZigzagThreshold = WiderZigzag[interval] },
            _ => throw new ArgumentException(caseName),
        };
    }

    private static readonly Dictionary<string, double> WiderZigzag = new() { ["1d"] = 0.07, ["1w"] = 0.10, ["1mo"] = 0.20 };

    private static readonly Dictionary<string, ChartPatternKind> Kinds = new()
    {
        ["Oblique descendante"] = ChartPatternKind.DescendingLine,
        ["Rectangle"] = ChartPatternKind.Rectangle,
        ["Triangle ascendant"] = ChartPatternKind.AscendingTriangle,
        ["Triangle descendant"] = ChartPatternKind.DescendingTriangle,
        ["Triangle symétrique"] = ChartPatternKind.SymmetricalTriangle,
        ["Canal descendant"] = ChartPatternKind.DescendingChannel,
        ["Biseau descendant"] = ChartPatternKind.FallingWedge,
        ["Élargissement"] = ChartPatternKind.Broadening,
    };

    public static TheoryData<string, string> Series()
    {
        var data = new TheoryData<string, string>();
        // Monthly series are built from the weekly ones (make_monthly.py); the synthetic one is an ascending triangle.
        string[] fixtures =
        [
            "MC-PA_1d", "FCHI_1d",
            "MC-PA_1w", "FCHI_1w", "AAPL_1w", "BTCUSDT_1w", "synthetic_ascending_triangle",
            "MC-PA_1mo", "FCHI_1mo", "AAPL_1mo",
        ];
        foreach (var fixture in fixtures)
            foreach (var name in new[] { "all", "lookback", "zigzag" })
                data.Add(fixture, name);
        return data;
    }

    [Theory]
    [MemberData(nameof(Series))]
    public void Finds_the_same_figures_as_the_reference(string fixture, string caseName)
    {
        var bars = LoadBars(fixture, out var interval);
        using var expectedJson = JsonDocument.Parse(File.ReadAllText(Path.Combine(Fixtures, $"{fixture}.expected.json")));
        var expected = expectedJson.RootElement.GetProperty(caseName).EnumerateArray().ToList();

        var found = ChartPatternDetector.Detect(bars, Settings(interval, caseName));

        Assert.Equal(expected.Count, found.Count);
        for (var i = 0; i < found.Count; i++)
            AssertSame(expected[i], found[i], $"{fixture} {caseName} figure {i}");
    }

    [Fact]
    public void Latest_only_keeps_one_figure_forming_or_broken_recently()
    {
        var bars = LoadBars("MC-PA_1w");
        for (var count = 200; count <= bars.Count; count += 37)
        {
            var visible = bars.Take(count).ToList();
            var settings = new ChartPatternSettings(AllPatterns: false);

            var found = ChartPatternDetector.Detect(visible, settings);

            Assert.True(found.Count <= 1);
            if (found is [{ Breakout: { } breakout }])
                Assert.True(visible.Count - 1 - breakout.Index <= settings.Recent);
        }
    }

    [Fact]
    public void Latest_only_finds_the_figure_forming_at_the_end()
    {
        var bars = LoadBars("MC-PA_1w");

        var latest = ChartPatternDetector.Detect(bars, new ChartPatternSettings(AllPatterns: false));

        // The reference shows a falling wedge still forming on the last week.
        var figure = Assert.Single(latest);
        Assert.True(figure.IsForming);
        Assert.Equal(ChartPatternKind.FallingWedge, figure.Kind);
        Assert.Equal(bars.Count - 1, figure.Resistance.End.Index);
    }

    [Fact]
    public void Points_carry_the_time_of_their_bar()
    {
        var bars = LoadBars("AAPL_1w");

        foreach (var figure in ChartPatternDetector.Detect(bars))
            foreach (var point in figure.ResistanceContacts.Concat(figure.SupportContacts).Concat(figure.Pullbacks)
                         .Append(figure.Resistance.Start).Append(figure.Resistance.End))
                Assert.Equal(bars[point.Index].Time, point.Time);
    }

    [Theory]
    [InlineData("1d", 0.05, 260, 5)]
    [InlineData("1w", 0.07, 52, 2)]
    [InlineData("1mo", 0.15, 60, 1)]
    public void Each_unit_has_its_calibrated_settings(string interval, double zigzag, int maxAge, int lowWindow)
    {
        var settings = ChartPatternSettings.For(interval);

        Assert.Equal((zigzag, maxAge, lowWindow), (settings.ZigzagThreshold, settings.MaxAge, settings.LowWindow));
    }

    [Fact]
    public void Units_without_settings_are_refused() =>
        Assert.Throws<ArgumentException>(() => ChartPatternSettings.For("1h"));

    [Fact]
    public void Short_series_have_no_figure() =>
        Assert.Empty(ChartPatternDetector.Detect(LoadBars("MC-PA_1w").Take(24).ToList()));

    [Theory]
    [InlineData(0, 52, 3)]
    [InlineData(0.07, 1, 3)]
    [InlineData(0.07, 52, 1)]
    public void Rejects_invalid_settings(double threshold, int maxAge, int minContacts) =>
        Assert.Throws<ArgumentException>(() => ChartPatternDetector.Detect(LoadBars("MC-PA_1w"),
            new ChartPatternSettings(ZigzagThreshold: threshold, MaxAge: maxAge, MinContacts: minContacts)));

    private static void AssertSame(JsonElement expected, ChartPattern found, string figure)
    {
        Assert.True(Kinds[expected.GetProperty("nom").GetString()!] == found.Kind, $"{figure}: kind {found.Kind}");
        Assert.Equal(expected.GetProperty("x0").GetInt32(), found.Resistance.Start.Index);
        AssertClose(expected.GetProperty("y0").GetDouble(), found.Resistance.Start.Price, figure);
        var slope = (found.Resistance.End.Price - found.Resistance.Start.Price) / (found.Resistance.End.Index - found.Resistance.Start.Index);
        AssertClose(expected.GetProperty("pente").GetDouble(), slope, figure);
        Assert.Equal(Indexes(expected.GetProperty("contacts")), found.ResistanceContacts.Select(p => p.Index));

        var breakout = Index(expected.GetProperty("x_cassure"));
        Assert.Equal(breakout, found.Breakout?.Index);
        if (breakout is { } at)
        {
            Assert.Equal(at, found.Resistance.End.Index);
            var end = expected.GetProperty("x_fin").GetInt32();
            Assert.Equal(end > at ? end : null, found.Extension?.End.Index);
        }
        Assert.Equal(Indexes(expected.GetProperty("pullbacks")), found.Pullbacks.Select(p => p.Index));
        Assert.Equal(Index(expected.GetProperty("ratee")), found.Failure?.Index);

        var support = expected.GetProperty("support");
        if (support.ValueKind == JsonValueKind.Null)
        {
            Assert.Null(found.Support);
            Assert.Empty(found.SupportContacts);
            return;
        }
        Assert.NotNull(found.Support);
        Assert.Equal(support.GetProperty("x0").GetInt32(), found.Support.Start.Index);
        AssertClose(support.GetProperty("y0").GetDouble(), found.Support.Start.Price, figure);
        Assert.Equal(support.GetProperty("x1").GetInt32(), found.Support.End.Index);
        AssertClose(support.GetProperty("y1").GetDouble(), found.Support.End.Price, figure);
        Assert.Equal(Indexes(support.GetProperty("contacts")), found.SupportContacts.Select(p => p.Index));
    }

    private static void AssertClose(double expected, double actual, string figure) =>
        Assert.True(Math.Abs(expected - actual) <= 1e-9 * Math.Max(1, Math.Abs(expected)), $"{figure}: {actual} instead of {expected}");

    private static int? Index(JsonElement value) => value.ValueKind == JsonValueKind.Null ? null : value.GetInt32();

    private static IEnumerable<int> Indexes(JsonElement values) => values.EnumerateArray().Select(v => v.GetInt32());

    internal static List<Bar> LoadBars(string fixture) => LoadBars(fixture, out _);

    private static List<Bar> LoadBars(string fixture, out string interval)
    {
        using var json = JsonDocument.Parse(File.ReadAllText(Path.Combine(Fixtures, $"{fixture}.json")));
        interval = json.RootElement.GetProperty("interval").GetString()!;
        return json.RootElement.GetProperty("bars").EnumerateArray()
            .Select(b => new Bar(DateTimeOffset.FromUnixTimeSeconds(b[0].GetInt64()),
                b[1].GetDecimal(), b[2].GetDecimal(), b[3].GetDecimal(), b[4].GetDecimal(), 0m))
            .ToList();
    }
}
