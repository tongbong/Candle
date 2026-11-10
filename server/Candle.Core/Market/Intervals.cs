namespace Candle.Core.Market;

public static class Intervals
{
    private static readonly Dictionary<string, TimeSpan> Durations = new()
    {
        ["1m"] = TimeSpan.FromMinutes(1),
        ["5m"] = TimeSpan.FromMinutes(5),
        ["15m"] = TimeSpan.FromMinutes(15),
        ["30m"] = TimeSpan.FromMinutes(30),
        ["1h"] = TimeSpan.FromHours(1),
        ["4h"] = TimeSpan.FromHours(4),
        ["1d"] = TimeSpan.FromDays(1),
        ["1w"] = TimeSpan.FromDays(7),
    };

    public static IReadOnlyCollection<string> All => Durations.Keys;

    public static TimeSpan Duration(string interval) =>
        Durations.TryGetValue(interval, out var duration)
            ? duration
            : throw new ArgumentException($"Unknown interval '{interval}'.", nameof(interval));
}
