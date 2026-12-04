using Candle.Core.Market;

namespace Candle.Core.Patterns;

/// <summary>
/// Finds the figures of classical charting: a falling line through the highs, its support, the breakout
/// and what follows it. Port of the ProRealTime indicator figures_chartisme and of figures.py
/// (detecter_toutes), which the tests compare it with:
/// <list type="number">
/// <item>highs from a zigzag on the highs and lows;</item>
/// <item>a line through 2 falling highs at most <c>MaxAge</c> bars apart, with no close above it (+1 %) in
/// between; its breakout is the first close above it within <c>MaxAge</c> bars of the first high, and without
/// one the figure is forming if that high is recent enough; at least <c>MinContacts</c> highs within 2 %;</item>
/// <item>the lines with the most contacts, then the longest, without overlapping in time;</item>
/// <item>a support through 2 local lows (the lowest of the 2 bars on each side) with no close under it (-1 %),
/// contacts within 2.5 %, starting up to 26 bars before the first high; kept with 3 lows or more;</item>
/// <item>the kind of figure from the slopes, in % per bar, "flat" within ±0.15;</item>
/// <item>after the breakout, pullbacks (a low within 4 % of the line after moving 6 % above it) and failure
/// (a close 3 % under the line).</item>
/// </list>
/// Only the bars given are read: in a replay, the figures are those visible at the current bar.
/// </summary>
public static class ChartPatternDetector
{
    private const double CloseTolerance = 0.01;
    private const double HighTolerance = 0.02;
    private const double LowTolerance = 0.025;
    private const double FlatSlope = 0.15;
    private const double ParallelSlopes = 0.2;
    private const int SupportLead = 26;
    private const int MinBars = 25;

    private const double FailureMargin = 0.97;
    private const double PullbackArming = 1.06;
    private const double PullbackZone = 1.04;

    private readonly record struct High(int Index, double Price, int ConfirmedAt);

    private readonly record struct Low(int Index, double Price);

    private sealed record Candidate(int Contacts, int Span, int Start, double StartPrice, double Slope, int End, int BreakoutAt,
        IReadOnlyList<int> ContactIndexes)
    {
        public double At(int index) => StartPrice + Slope * (index - Start);
    }

    public static IReadOnlyList<ChartPattern> Detect(IReadOnlyList<Bar> bars, ChartPatternSettings? settings = null)
    {
        settings ??= new ChartPatternSettings();
        settings.Validate();
        if (bars.Count < MinBars)
            return [];

        var high = bars.Select(b => (double)b.High).ToArray();
        var low = bars.Select(b => (double)b.Low).ToArray();
        var close = bars.Select(b => (double)b.Close).ToArray();
        var last = bars.Count - 1;
        var first = settings.Lookback is { } lookback ? Math.Max(2, last - lookback) : 2;

        var highs = ZigzagHighs(high, low, first, settings.ZigzagThreshold);
        var lows = LocalLows(low, first, last);
        var candidates = Candidates(highs, close, last, settings);

        // Most contacts first, then the longest; the order is stable, so earlier lines win ties.
        var selected = new List<Candidate>();
        foreach (var candidate in candidates.OrderByDescending(c => c.Contacts).ThenByDescending(c => c.Span))
        {
            if (selected.Count >= (settings.AllPatterns ? settings.MaxPatterns : 1))
                break;
            if (selected.Any(s => candidate.End >= s.Start && candidate.Start <= s.End))
                continue;
            selected.Add(candidate);
        }

        return selected
            .OrderBy(c => c.Start)
            .Select(c => Describe(c, bars, high, low, close, highs, lows, last, settings.Recent))
            .ToList();
    }

    /// <summary>Highs confirmed by a fall of <paramref name="threshold"/>, with the bar that confirmed them.</summary>
    private static List<High> ZigzagHighs(double[] high, double[] low, int first, double threshold)
    {
        var highs = new List<High>();
        var mode = 0; // 0: undecided, 1: rising, -1: falling
        double highestPrice = high[first], lowestPrice = low[first];
        int highestAt = first, lowestAt = first;
        var extremePrice = highestPrice;
        var extremeAt = first;

        for (var b = first + 1; b < high.Length; b++)
        {
            double h = high[b], l = low[b];
            if (mode == 0)
            {
                if (h > highestPrice) (highestPrice, highestAt) = (h, b);
                if (l < lowestPrice) (lowestPrice, lowestAt) = (l, b);
                if (l <= highestPrice * (1 - threshold) && highestAt < b)
                {
                    highs.Add(new High(highestAt, highestPrice, b));
                    (mode, extremeAt, extremePrice) = (-1, b, l);
                }
                else if (h >= lowestPrice * (1 + threshold) && lowestAt < b)
                    (mode, extremeAt, extremePrice) = (1, b, h);
            }
            else if (mode == 1)
            {
                if (h > extremePrice)
                    (extremePrice, extremeAt) = (h, b);
                else if (l <= extremePrice * (1 - threshold))
                {
                    highs.Add(new High(extremeAt, extremePrice, b));
                    (mode, extremeAt, extremePrice) = (-1, b, l);
                }
            }
            else
            {
                if (l < extremePrice)
                    (extremePrice, extremeAt) = (l, b);
                else if (h >= extremePrice * (1 + threshold))
                    (mode, extremeAt, extremePrice) = (1, b, h);
            }
        }

        return highs;
    }

    /// <summary>Bars whose low is the lowest of the 2 bars on each side.</summary>
    private static List<Low> LocalLows(double[] low, int first, int last)
    {
        var lows = new List<Low>();
        for (var b = first + 2; b <= last - 2; b++)
        {
            var lowest = true;
            for (var k = b - 2; k <= b + 2 && lowest; k++)
                lowest = low[b] <= low[k];
            if (lowest)
                lows.Add(new Low(b, low[b]));
        }
        return lows;
    }

    /// <summary>Lines through 2 falling highs, broken in time or still forming, with enough contacts.</summary>
    private static List<Candidate> Candidates(List<High> highs, double[] close, int last, ChartPatternSettings settings)
    {
        var candidates = new List<Candidate>();
        for (var a = 0; a < highs.Count - 1; a++)
        {
            var (start, startPrice, _) = highs[a];
            for (var q = a + 1; q < highs.Count; q++)
            {
                var (next, nextPrice, nextConfirmedAt) = highs[q];
                if (next - start > settings.MaxAge)
                    break;
                if (nextPrice >= startPrice)
                    continue;

                var slope = (nextPrice - startPrice) / (next - start);
                double Line(int x) => startPrice + slope * (x - start);

                var crossed = false;
                for (var x = start; x <= next && !crossed; x++)
                    crossed = close[x] > Line(x) * (1 + CloseTolerance);
                if (crossed)
                    continue;

                var breakout = -1;
                for (var x = next + 1; x <= Math.Min(last, start + settings.MaxAge); x++)
                    if (close[x] > Line(x))
                    {
                        breakout = x;
                        break;
                    }

                int end;
                if (breakout == -1)
                {
                    if (last - start > settings.MaxAge)
                        continue;
                    end = last;
                }
                else
                {
                    // Broken before the second high was even confirmed: not a figure.
                    if (breakout <= nextConfirmedAt)
                        continue;
                    if (!settings.AllPatterns && last - breakout > settings.Recent)
                        continue;
                    end = breakout;
                }

                var contacts = highs
                    .Where(h => h.Index >= start && h.Index < end && Math.Abs(h.Price / Line(h.Index) - 1) <= HighTolerance)
                    .Select(h => h.Index)
                    .ToList();
                if (contacts.Count >= settings.MinContacts)
                    candidates.Add(new Candidate(contacts.Count, contacts.Max() - start, start, startPrice, slope, end, breakout, contacts));
            }
        }
        return candidates;
    }

    /// <summary>Support, kind, pullbacks and failure of a line of highs.</summary>
    private static ChartPattern Describe(Candidate line, IReadOnlyList<Bar> bars, double[] high, double[] low, double[] close,
        List<High> highs, List<Low> lows, int last, int recent)
    {
        PatternPoint Point(int index, double price) => new(index, bars[index].Time, price);

        var end = line.End;
        var resistance = new PatternSegment(Point(line.Start, line.StartPrice), Point(end, line.At(end)));
        var resistanceContacts = line.ContactIndexes
            .Select(i => Point(i, highs.First(h => h.Index == i).Price))
            .ToList();

        // Support: the line through 2 lows with the most contacts, then the longest.
        (int Contacts, int Span, int Start, double Price, double Slope, List<int> Indexes)? best = null;
        for (var a = 0; a < lows.Count - 1; a++)
        {
            var (start, price) = lows[a];
            if (start < line.Start - SupportLead || start >= end - 2)
                continue;
            for (var q = a + 1; q < lows.Count; q++)
            {
                var (next, nextPrice) = lows[q];
                if (next >= end - 2)
                    continue;
                var slope = (nextPrice - price) / (next - start);
                double Support(int x) => price + slope * (x - start);

                var crossed = false;
                for (var x = start; x < end && !crossed; x++)
                    crossed = close[x] < Support(x) * (1 - CloseTolerance);
                if (crossed)
                    continue;

                var contacts = lows
                    .Where(l => l.Index >= start && l.Index < end - 2 && Math.Abs(l.Price / Support(l.Index) - 1) <= LowTolerance)
                    .Select(l => l.Index)
                    .ToList();
                var span = contacts.Max() - start;
                if (best is null || contacts.Count > best.Value.Contacts || (contacts.Count == best.Value.Contacts && span > best.Value.Span))
                    best = (contacts.Count, span, start, price, slope, contacts);
            }
        }

        var kind = ChartPatternKind.DescendingLine;
        PatternSegment? support = null;
        List<PatternPoint> supportContacts = [];
        if (best is { Contacts: >= 3 } s && s.Price + s.Slope * (end - s.Start) is var supportEnd && supportEnd > 0)
        {
            support = new PatternSegment(Point(s.Start, s.Price), Point(end, supportEnd));
            supportContacts = s.Indexes.Select(i => Point(i, low[i])).ToList();
            kind = Classify(line.Slope / line.At(end) * 100, s.Slope / supportEnd * 100);
        }

        // After the breakout: pullbacks to the line carried on, until a close falls back under it.
        PatternPoint? breakout = null, failure = null;
        PatternSegment? extension = null;
        var pullbacks = new List<PatternPoint>();
        if (line.BreakoutAt > 0)
        {
            var at = line.BreakoutAt;
            breakout = Point(at, close[at]);
            var stop = Math.Min(last, at + recent);
            if (stop > at)
                extension = new PatternSegment(Point(at, line.At(at)), Point(stop, line.At(stop)));

            bool armed = false, inPullback = false;
            var pullbackAt = 0;
            for (var x = at + 1; x <= stop; x++)
            {
                var level = line.At(x);
                if (close[x] < level * FailureMargin)
                {
                    failure = Point(x, close[x]);
                    break;
                }
                if (high[x] > level * PullbackArming)
                    armed = true;
                if (low[x] <= level * PullbackZone && (armed || inPullback))
                {
                    if (!inPullback)
                        (inPullback, pullbackAt, armed) = (true, x, false);
                    else if (low[x] < low[pullbackAt])
                        pullbackAt = x;
                }
                else if (inPullback)
                {
                    pullbacks.Add(Point(pullbackAt, low[pullbackAt]));
                    inPullback = false;
                }
            }
            if (inPullback)
                pullbacks.Add(Point(pullbackAt, low[pullbackAt]));
        }

        return new ChartPattern(kind, resistance, resistanceContacts, support, supportContacts, breakout, extension, pullbacks, failure);
    }

    /// <summary>Kind of figure from the slopes of the highs and of the lows, in % per bar.</summary>
    private static ChartPatternKind Classify(double highs, double lows) =>
        (Math.Abs(highs) <= FlatSlope, Math.Abs(lows) <= FlatSlope) switch
        {
            (true, true) => ChartPatternKind.Rectangle,
            (true, false) when lows > FlatSlope => ChartPatternKind.AscendingTriangle,
            (_, true) => ChartPatternKind.DescendingTriangle,
            _ when lows > FlatSlope => ChartPatternKind.SymmetricalTriangle,
            _ when Math.Abs(lows - highs) <= ParallelSlopes => ChartPatternKind.DescendingChannel,
            _ when lows > highs => ChartPatternKind.FallingWedge,
            _ => ChartPatternKind.Broadening,
        };
}
