namespace Candle.Core.Market;

public static class Intervals
{
    private static readonly Dictionary<string, TimeSpan> Durations = new()
    {
        ["1d"] = TimeSpan.FromDays(1),
        ["1w"] = TimeSpan.FromDays(7),
    };

    public static IReadOnlyCollection<string> All => Durations.Keys;

    public static TimeSpan Duration(string interval) =>
        Durations.TryGetValue(interval, out var duration)
            ? duration
            : throw new ArgumentException($"Unknown interval '{interval}'.", nameof(interval));
}
