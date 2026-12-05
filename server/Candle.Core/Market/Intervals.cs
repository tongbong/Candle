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
}
