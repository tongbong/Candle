using Candle.Core.Market;
using Candle.Core.Replay;
using Candle.Core.Trading;

namespace Candle.Core.Tests;

public class ReplaySessionTests
{
    private static readonly DateTimeOffset T0 = new(2024, 1, 1, 0, 0, 0, TimeSpan.Zero);

    private static ReplaySession CreateSession(int barCount, int startIndex)
    {
        var bars = Enumerable.Range(0, barCount)
            .Select(i => new Bar(T0.AddHours(i), 100m + i, 101m + i, 99m + i, 100.5m + i, 1m))
            .ToList();
        return new ReplaySession("test", "TEST", "1h", bars, startIndex, new TradingAccount(1_000m));
    }

    [Fact]
    public void Exposes_only_bars_up_to_cursor()
    {
        var session = CreateSession(10, startIndex: 3);

        Assert.Equal(4, session.VisibleBars.Count());

        var result = session.Step();

        Assert.Equal(T0.AddHours(4), Assert.Single(result.Bars).Time);
        Assert.Equal(5, session.VisibleBars.Count());
        Assert.Equal(5, session.RemainingBars);
    }

    [Fact]
    public void Step_stops_at_end_of_data()
    {
        var session = CreateSession(5, startIndex: 2);

        var result = session.Step(10);

        Assert.Equal(2, result.Bars.Count);
        Assert.True(result.Finished);
        Assert.Empty(session.Step().Bars);
    }

    [Fact]
    public void End_of_data_closes_open_position()
    {
        var session = CreateSession(4, startIndex: 1);
        session.PlaceMarketOrder(Side.Long, 1m, null, null);

        var result = session.Step(5);

        Assert.Equal([TradingEventKind.Opened, TradingEventKind.Closed], result.Events.Select(e => e.Kind));
        Assert.Equal(ExitReason.EndOfData, session.Account.Trades.Single().ExitReason);
        Assert.Throws<TradingException>(() => session.PlaceMarketOrder(Side.Long, 1m, null, null));
    }
}
