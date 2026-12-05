using Candle.Core.Indicators;
using Candle.Engine.Sessions;

namespace Candle.Api;

/// <summary>HTTP routes over <see cref="CandleService"/>.</summary>
public static class CandleEndpoints
{
    public static void MapCandleApi(this IEndpointRouteBuilder app)
    {
        var api = app.MapGroup("/api");

        api.MapGet("/providers", (CandleService candle) => candle.Providers());

        api.MapGet("/providers/{name}/symbols", (string name, string? q, CandleService candle, CancellationToken ct) =>
            candle.SearchSymbolsAsync(name, q, ct));

        api.MapPost("/sessions", (CreateSessionRequest request, CandleService candle, CancellationToken ct) =>
            candle.CreateSessionAsync(request, ct));

        api.MapGet("/sessions/{id:guid}", (Guid id, CandleService candle) => candle.GetSession(id));

        api.MapDelete("/sessions/{id:guid}", (Guid id, CandleService candle) =>
            candle.DeleteSession(id) ? Results.NoContent() : Results.NotFound());

        api.MapPost("/sessions/{id:guid}/step", (Guid id, int? count, CandleService candle) => candle.Step(id, count ?? 1));

        api.MapPut("/sessions/{id:guid}/indicators", (Guid id, IndicatorDefinition[] indicators, CandleService candle, CancellationToken ct) =>
            candle.SetIndicatorsAsync(id, indicators, ct));

        api.MapPut("/sessions/{id:guid}/interval", (Guid id, IntervalRequest request, CandleService candle, CancellationToken ct) =>
            candle.ChangeIntervalAsync(id, request, ct));

        api.MapPut("/sessions/{id:guid}/patterns", (Guid id, ChartPatternOptions options, CandleService candle) =>
            candle.SetPatterns(id, options));

        api.MapPost("/sessions/{id:guid}/orders", (Guid id, OrderRequest order, CandleService candle) => candle.PlaceOrder(id, order));

        api.MapDelete("/sessions/{id:guid}/orders/pending", (Guid id, CandleService candle) => candle.CancelPendingOrder(id));

        api.MapPost("/sessions/{id:guid}/close", (Guid id, CandleService candle) => candle.ClosePosition(id));

        api.MapPut("/sessions/{id:guid}/stops", (Guid id, StopsRequest stops, CandleService candle) => candle.SetStops(id, stops));
    }
}
