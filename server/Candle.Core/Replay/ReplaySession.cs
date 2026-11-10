using Candle.Core.Market;
using Candle.Core.Trading;

namespace Candle.Core.Replay;

public sealed record StepResult(IReadOnlyList<Bar> Bars, IReadOnlyList<TradingEvent> Events, bool Finished);

/// <summary>
/// Replays a fixed series of bars one at a time. Only bars up to the cursor are ever exposed,
/// so the future stays hidden from the trader.
/// </summary>
public sealed class ReplaySession
{
    private readonly IReadOnlyList<Bar> _bars;
    private int _cursor;

    public ReplaySession(string provider, string symbol, string interval, IReadOnlyList<Bar> bars, int startIndex, TradingAccount account)
    {
        if (startIndex < 0 || startIndex >= bars.Count)
            throw new ArgumentOutOfRangeException(nameof(startIndex), "Start index must point inside the bar series.");

        Provider = provider;
        Symbol = symbol;
        Interval = interval;
        Account = account;
        _bars = bars;
        _cursor = startIndex;
    }

    public Guid Id { get; } = Guid.NewGuid();
    public string Provider { get; }
    public string Symbol { get; }
    public string Interval { get; }
    public TradingAccount Account { get; }

    /// <summary>Guards concurrent requests on the same session.</summary>
    public Lock Gate { get; } = new();

    public Bar Current => _bars[_cursor];
    public bool IsFinished => _cursor >= _bars.Count - 1;
    public int RemainingBars => _bars.Count - 1 - _cursor;
    public IEnumerable<Bar> VisibleBars => _bars.Take(_cursor + 1);

    public StepResult Step(int count = 1)
    {
        if (count < 1)
            throw new ArgumentOutOfRangeException(nameof(count), "Step count must be at least 1.");

        var revealed = new List<Bar>();
        var events = new List<TradingEvent>();
        while (revealed.Count < count && !IsFinished)
        {
            _cursor++;
            revealed.Add(Current);
            events.AddRange(Account.OnBar(Current));
        }

        if (IsFinished && Account.CloseAtEndOfData(Current) is { } closed)
            events.Add(closed);

        return new StepResult(revealed, events, IsFinished);
    }

    public void PlaceMarketOrder(Side side, decimal quantity, decimal? stopLoss, decimal? takeProfit)
    {
        EnsureNotFinished();
        Account.PlaceMarketOrder(side, quantity, stopLoss, takeProfit, Current.Close);
    }

    public void ClosePosition()
    {
        EnsureNotFinished();
        Account.ClosePosition();
    }

    public void SetStops(decimal? stopLoss, decimal? takeProfit) => Account.SetStops(stopLoss, takeProfit, Current.Close);

    private void EnsureNotFinished()
    {
        if (IsFinished)
            throw new TradingException("Le replay est terminé.");
    }
}
