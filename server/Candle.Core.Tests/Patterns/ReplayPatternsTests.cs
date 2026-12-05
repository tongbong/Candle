using Candle.Core.Market;
using Candle.Core.Patterns;
using Candle.Core.Replay;
using Candle.Core.Trading;

namespace Candle.Core.Tests.Patterns;

public class ReplayPatternsTests
{
    private static ReplaySession Session(List<Bar> bars, int startIndex) =>
        new("test", "MC.PA", "1w", bars, startIndex, new TradingAccount(10_000m));

    [Fact]
    public void Patterns_are_hidden_until_asked()
    {
        var session = Session(ChartPatternDetectorTests.LoadBars("MC-PA_1w"), 400);

        Assert.Null(session.DetectPatterns());
    }

    [Fact]
    public void Patterns_come_from_the_visible_bars_only()
    {
        var bars = ChartPatternDetectorTests.LoadBars("MC-PA_1w");
        var session = Session(bars, 400);
        session.SetPatterns(ChartPatternSettings.Weekly);

        foreach (var step in new[] { 0, 1, 25, 60 })
        {
            session.Step(Math.Max(1, step));
            var visible = bars.Take(session.VisibleBars.Count()).ToList();
            var expected = ChartPatternDetector.Detect(visible, ChartPatternSettings.Weekly);

            var found = session.DetectPatterns()!;

            Assert.NotEmpty(found);
            Assert.Equal(expected.Select(Summary), found.Select(Summary));
            Assert.All(found, p => Assert.True(p.Resistance.End.Index < visible.Count));
        }
    }

    [Fact]
    public void Invalid_settings_leave_the_patterns_unchanged()
    {
        var session = Session(ChartPatternDetectorTests.LoadBars("MC-PA_1w"), 400);
        session.SetPatterns(ChartPatternSettings.Weekly);

        Assert.Throws<ArgumentException>(() => session.SetPatterns(new ChartPatternSettings(MaxAge: 0)));

        Assert.Same(ChartPatternSettings.Weekly, session.PatternSettings);
        session.SetPatterns(null);
        Assert.Null(session.DetectPatterns());
    }

    private static string Summary(ChartPattern p) =>
        $"{p.Kind} {p.Resistance} {p.Support} {p.Breakout} {p.Failure} " +
        string.Join(",", p.ResistanceContacts.Concat(p.SupportContacts).Concat(p.Pullbacks).Select(c => c.Index));
}
