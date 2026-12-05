using System.Text.Json;
using System.Text.Json.Serialization;
using Candle.Core.Indicators;
using Candle.Core.Market;
using Candle.Core.Patterns;
using Candle.Core.Trading;
using Candle.Engine.MarketData;
using Candle.Engine.Sessions;

namespace Candle.Engine.Json;

/// <summary>Enums as camelCase strings ("long", "stopLoss"), as the workbench expects them.</summary>
public sealed class CamelCaseEnumConverter<T>() : JsonStringEnumConverter<T>(JsonNamingPolicy.CamelCase)
    where T : struct, Enum;

/// <summary>
/// Serialisation generated at compile time, so it survives the trimming of the WebAssembly build.
/// The HTTP API uses the same options.
/// </summary>
[JsonSourceGenerationOptions(JsonSerializerDefaults.Web,
    Converters =
    [
        typeof(UnixTimeConverter),
        typeof(CamelCaseEnumConverter<Side>),
        typeof(CamelCaseEnumConverter<ExitReason>),
        typeof(CamelCaseEnumConverter<PendingOrderKind>),
        typeof(CamelCaseEnumConverter<TradingEventKind>),
        typeof(CamelCaseEnumConverter<IndicatorType>),
        typeof(CamelCaseEnumConverter<ChartPatternKind>),
    ])]
[JsonSerializable(typeof(List<Bar>))]
[JsonSerializable(typeof(IReadOnlyList<ProviderInfo>))]
[JsonSerializable(typeof(IReadOnlyList<SymbolInfo>))]
[JsonSerializable(typeof(CreateSessionRequest))]
[JsonSerializable(typeof(SessionDto))]
[JsonSerializable(typeof(StepDto))]
[JsonSerializable(typeof(AccountDto))]
[JsonSerializable(typeof(IndicatorDefinition[]))]
[JsonSerializable(typeof(IReadOnlyList<IndicatorValues>))]
[JsonSerializable(typeof(ChartPatternOptions))]
[JsonSerializable(typeof(IntervalRequest))]
[JsonSerializable(typeof(IReadOnlyList<ChartPattern>))]
[JsonSerializable(typeof(OrderRequest))]
[JsonSerializable(typeof(StopsRequest))]
public sealed partial class CandleJsonContext : JsonSerializerContext;
