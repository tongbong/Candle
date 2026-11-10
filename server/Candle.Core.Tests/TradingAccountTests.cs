using Candle.Core.Market;
using Candle.Core.Trading;

namespace Candle.Core.Tests;

public class TradingAccountTests
{
    private static readonly DateTimeOffset T0 = new(2024, 1, 1, 0, 0, 0, TimeSpan.Zero);

    private static Bar Bar(int index, decimal open, decimal high, decimal low, decimal close) =>
        new(T0.AddHours(index), open, high, low, close, 0m);

    [Fact]
    public void Market_order_fills_at_next_bar_open()
    {
        var account = new TradingAccount(10_000m);
        account.PlaceMarketOrder(Side.Long, 2m, null, null, referencePrice: 100m);

        var events = account.OnBar(Bar(1, 101m, 105m, 99m, 104m));

        var opened = Assert.Single(events);
        Assert.Equal(TradingEventKind.Opened, opened.Kind);
        Assert.Equal(101m, account.Position!.EntryPrice);
        Assert.Null(account.PendingOrder);
        Assert.Equal(10_000m + 2m * (104m - 101m), account.Equity(104m));
    }

    [Fact]
    public void Long_stop_loss_closes_at_stop_level()
    {
        var account = new TradingAccount(10_000m);
        account.PlaceMarketOrder(Side.Long, 1m, stopLoss: 95m, takeProfit: null, referencePrice: 100m);
        account.OnBar(Bar(1, 100m, 102m, 98m, 99m));

        var events = account.OnBar(Bar(2, 99m, 100m, 94m, 96m));

        var closed = Assert.Single(events);
        Assert.Equal(ExitReason.StopLoss, closed.ExitReason);
        Assert.Equal(95m, closed.Price);
        Assert.Equal(-5m, account.Trades.Single().Pnl);
        Assert.Equal(9_995m, account.Balance);
    }

    [Fact]
    public void Gap_through_stop_fills_at_open()
    {
        var account = new TradingAccount(10_000m);
        account.PlaceMarketOrder(Side.Long, 1m, stopLoss: 95m, takeProfit: null, referencePrice: 100m);
        account.OnBar(Bar(1, 100m, 101m, 99m, 100m));

        account.OnBar(Bar(2, 90m, 92m, 88m, 91m));

        Assert.Equal(90m, account.Trades.Single().ExitPrice);
    }

    [Fact]
    public void Stop_wins_when_bar_touches_both_levels()
    {
        var account = new TradingAccount(10_000m);
        account.PlaceMarketOrder(Side.Long, 1m, stopLoss: 95m, takeProfit: 110m, referencePrice: 100m);
        account.OnBar(Bar(1, 100m, 101m, 99m, 100m));

        account.OnBar(Bar(2, 100m, 111m, 94m, 105m));

        Assert.Equal(ExitReason.StopLoss, account.Trades.Single().ExitReason);
    }

    [Fact]
    public void Short_take_profit_realises_gain()
    {
        var account = new TradingAccount(10_000m);
        account.PlaceMarketOrder(Side.Short, 3m, stopLoss: 105m, takeProfit: 90m, referencePrice: 100m);
        account.OnBar(Bar(1, 100m, 101m, 97m, 98m));

        account.OnBar(Bar(2, 98m, 99m, 89m, 92m));

        var trade = account.Trades.Single();
        Assert.Equal(ExitReason.TakeProfit, trade.ExitReason);
        Assert.Equal(30m, trade.Pnl);
    }

    [Fact]
    public void Manual_close_fills_at_next_open_and_charges_fees()
    {
        var account = new TradingAccount(10_000m, feeRate: 0.001m);
        account.PlaceMarketOrder(Side.Long, 10m, null, null, referencePrice: 100m);
        account.OnBar(Bar(1, 100m, 101m, 99m, 100m));
        account.ClosePosition();

        account.OnBar(Bar(2, 110m, 111m, 109m, 110m));

        var trade = account.Trades.Single();
        Assert.Equal(ExitReason.Manual, trade.ExitReason);
        Assert.Equal(1m + 1.1m, trade.Fees);
        Assert.Equal(100m - 2.1m, trade.Pnl);
        Assert.Equal(10_000m + trade.Pnl, account.Balance);
        Assert.Null(account.Position);
    }

    [Theory]
    [InlineData(Side.Long, 101, null)]
    [InlineData(Side.Long, null, 99)]
    [InlineData(Side.Short, 99, null)]
    [InlineData(Side.Short, null, 101)]
    public void Rejects_stops_on_the_wrong_side_of_price(Side side, int? stop, int? target)
    {
        var account = new TradingAccount(10_000m);

        Assert.Throws<TradingException>(() => account.PlaceMarketOrder(side, 1m, stop, target, referencePrice: 100m));
    }

    [Fact]
    public void Rejects_second_order_while_one_is_pending()
    {
        var account = new TradingAccount(10_000m);
        account.PlaceMarketOrder(Side.Long, 1m, null, null, 100m);

        Assert.Throws<TradingException>(() => account.PlaceMarketOrder(Side.Short, 1m, null, null, 100m));
    }

    [Fact]
    public void Set_stops_updates_open_position()
    {
        var account = new TradingAccount(10_000m);
        account.PlaceMarketOrder(Side.Long, 1m, null, null, 100m);
        account.OnBar(Bar(1, 100m, 101m, 99m, 100m));

        account.SetStops(98m, 120m, referencePrice: 100m);

        Assert.Equal(98m, account.Position!.StopLoss);
        Assert.Equal(120m, account.Position.TakeProfit);
    }
}
