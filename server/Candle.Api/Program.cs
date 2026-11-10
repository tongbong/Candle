using System.Text.Json.Serialization;
using Candle.Api;
using Candle.Api.MarketData;
using Candle.Api.Sessions;
using Candle.Core.Trading;
using Microsoft.AspNetCore.Diagnostics;

var builder = WebApplication.CreateBuilder(args);

builder.Services.ConfigureHttpJsonOptions(options =>
{
    options.SerializerOptions.Converters.Add(new JsonStringEnumConverter(System.Text.Json.JsonNamingPolicy.CamelCase));
    options.SerializerOptions.Converters.Add(new UnixTimeConverter());
});
builder.Services.AddProblemDetails();
builder.Services.AddCors(options => options.AddDefaultPolicy(policy =>
    policy.AllowAnyOrigin().AllowAnyHeader().AllowAnyMethod()));

builder.Services.AddHttpClient<BinanceProvider>(http => http.BaseAddress = new Uri("https://data-api.binance.vision/"));
builder.Services.AddHttpClient<YahooProvider>(http =>
{
    http.BaseAddress = new Uri("https://query1.finance.yahoo.com/");
    // Yahoo rejects requests without a browser-like user agent.
    http.DefaultRequestHeaders.UserAgent.ParseAdd("Mozilla/5.0 (Windows NT 10.0; Win64; x64) CandleWorkbench/0.1");
});
builder.Services.AddTransient<IMarketDataProvider>(sp => sp.GetRequiredService<BinanceProvider>());
builder.Services.AddTransient<IMarketDataProvider>(sp => sp.GetRequiredService<YahooProvider>());
builder.Services.AddSingleton<MarketDataService>();
builder.Services.AddSingleton<SessionService>();

var app = builder.Build();

app.UseExceptionHandler(errors => errors.Run(async context =>
{
    var error = context.Features.Get<IExceptionHandlerFeature>()?.Error;
    var status = error switch
    {
        TradingException or ArgumentException or BadHttpRequestException => StatusCodes.Status400BadRequest,
        KeyNotFoundException => StatusCodes.Status404NotFound,
        MarketDataException or HttpRequestException => StatusCodes.Status502BadGateway,
        _ => StatusCodes.Status500InternalServerError,
    };
    context.Response.StatusCode = status;
    await Results.Problem(statusCode: status,
        detail: status == StatusCodes.Status500InternalServerError ? "Erreur interne du serveur." : error?.Message)
        .ExecuteAsync(context);
}));
app.UseCors();
app.MapCandleApi();

// When launched by the workbench, exit with it so no orphaned server keeps the port.
if (int.TryParse(Environment.GetEnvironmentVariable("CANDLE_PARENT_PID"), out var parentPid))
{
    try
    {
        var parent = System.Diagnostics.Process.GetProcessById(parentPid);
        parent.EnableRaisingEvents = true;
        parent.Exited += (_, _) => app.Lifetime.StopApplication();
    }
    catch (ArgumentException)
    {
        // The parent is already gone.
        return;
    }
}

app.Run();
