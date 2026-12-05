namespace Candle.Core.Market;

public static class Intervals
{
    /// <summary>Average length of a bar, enough to size a window of bars; a month is not a fixed duration.</summary>
    private static readonly Dictionary<string, TimeSpan> Durations = new()
    {
        ["1d"] = TimeSpan.FromDays(1),
        ["1w"] = TimeSpan.FromDays(7),
        ["1mo"] = TimeSpan.FromDays(365.25 / 12),
    };

    public static IReadOnlyCollection<string> All => Durations.Keys;

    public static TimeSpan Duration(string interval) =>
        Durations.TryGetValue(interval, out var duration)
            ? duration
            : throw new ArgumentException($"Unknown interval '{interval}'.", nameof(interval));

    /// <summary>
    /// When the bar opened at <paramref name="time"/> ends. A month ends at the start of the next one; as bars are
    /// stamped at midnight on the exchange's clock, possibly the evening before in UTC, it ends 12 hours early so that
    /// next month's bars of every market fall after it.
    /// </summary>
    public static DateTimeOffset BarEnd(string interval, DateTimeOffset time)
    {
        if (interval != "1mo")
            return time + Duration(interval);
        var day = Day(time);
        return new DateTimeOffset(day.Year, day.Month, 1, 0, 0, 0, TimeSpan.Zero).AddMonths(1).AddHours(-12);
    }

    /// <summary>
    /// Calendar day of a daily or longer bar. Bars are stamped at midnight or at the opening on the exchange's clock,
    /// so their day is taken 12 hours later in UTC.
    /// </summary>
    public static DateOnly Day(DateTimeOffset time) => DateOnly.FromDateTime(time.UtcDateTime.AddHours(12));

    /// <summary>First day of the period a bar falls in: its day, the Monday of its week, or the 1st of its month.</summary>
    public static DateOnly PeriodStart(string interval, DateTimeOffset time)
    {
        var day = Day(time);
        return interval switch
        {
            "1d" => day,
            "1w" => day.AddDays(-(((int)day.DayOfWeek + 6) % 7)),
            "1mo" => new DateOnly(day.Year, day.Month, 1),
            _ => throw new ArgumentException($"Unknown interval '{interval}'.", nameof(interval)),
        };
    }

    /// <summary>
    /// One bar per period of <paramref name="interval"/>: the open of its first day, the close of its last, dated by its
    /// first day. The last period may be incomplete: it shows the days given so far.
    /// </summary>
    public static List<Bar> Aggregate(IEnumerable<Bar> days, string interval)
    {
        var bars = new List<Bar>();
        DateOnly? period = null;
        foreach (var day in days)
        {
            var start = PeriodStart(interval, day.Time);
            if (start == period)
                bars[^1] = Merge(bars[^1], day);
            else
                bars.Add(day);
            period = start;
        }
        return bars;
    }

    /// <summary>A bar extended by the next one.</summary>
    public static Bar Merge(Bar bar, Bar next) =>
        new(bar.Time, bar.Open, Math.Max(bar.High, next.High), Math.Min(bar.Low, next.Low), next.Close, bar.Volume + next.Volume);
}
