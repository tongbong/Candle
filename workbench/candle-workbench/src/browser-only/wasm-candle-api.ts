import { injectable } from '@theia/core/shared/inversify';
import {
    Account, CandleApi, CandleApiError, ChartPattern, ChartPatternOptions, CreateSessionRequest, IntervalRequest, IndicatorDefinition, IndicatorValues, OrderRequest,
    ProviderInfo, Session, StepResult, SymbolInfo
} from '../browser/candle-api';

/**
 * Where the engine fetches market data. Binance answers pages directly; Yahoo does not send CORS headers,
 * so its address must be a relay that adds them (a Cloudflare worker). Paths are Yahoo's own.
 */
export const MARKET_DATA_URLS = {
    binance: 'https://data-api.binance.vision/',
    // Cloudflare worker relaying Yahoo's search and chart routes, with CORS headers for this site.
    yahoo: 'https://candle.francois-tanguy.workers.dev/',
};

/** The functions Candle.Wasm exports (server/Candle.Wasm/CandleExports.cs). Arguments and results are JSON. */
interface CandleExports {
    Configure(binanceUrl: string, yahooUrl: string): void;
    Providers(): string;
    SearchSymbols(provider: string, query: string): Promise<string>;
    CreateSession(request: string): Promise<string>;
    DeleteSession(id: string): void;
    SetIndicators(id: string, indicators: string): Promise<string>;
    ChangeInterval(id: string, request: string): Promise<string>;
    SetPatterns(id: string, options: string): string;
    Step(id: string, count: number): string;
    PlaceOrder(id: string, order: string): string;
    CancelPendingOrder(id: string): string;
    ClosePosition(id: string): string;
    SetStops(id: string, stops: string): string;
}

/**
 * The Candle engine compiled to WebAssembly and run in the page, for the browser-only build. The .NET
 * runtime is in _framework/ next to the application and is loaded on first use.
 */
@injectable()
export class WasmCandleApi implements CandleApi {

    protected engine: Promise<CandleExports> | undefined;

    providers(): Promise<ProviderInfo[]> {
        return this.call(e => e.Providers());
    }

    searchSymbols(provider: string, query: string): Promise<SymbolInfo[]> {
        return this.call(e => e.SearchSymbols(provider, query));
    }

    createSession(request: CreateSessionRequest): Promise<Session> {
        return this.call(e => e.CreateSession(JSON.stringify(request)));
    }

    deleteSession(id: string): Promise<void> {
        return this.call(e => e.DeleteSession(id));
    }

    setIndicators(id: string, indicators: IndicatorDefinition[]): Promise<IndicatorValues[]> {
        return this.call(e => e.SetIndicators(id, JSON.stringify(indicators)));
    }

    changeInterval(id: string, request: IntervalRequest): Promise<Session> {
        return this.call(e => e.ChangeInterval(id, JSON.stringify(request)));
    }

    setPatterns(id: string, options: ChartPatternOptions): Promise<ChartPattern[]> {
        return this.call(e => e.SetPatterns(id, JSON.stringify(options)));
    }

    step(id: string, count = 1): Promise<StepResult> {
        return this.call(e => e.Step(id, count));
    }

    placeOrder(id: string, order: OrderRequest): Promise<Account> {
        return this.call(e => e.PlaceOrder(id, JSON.stringify(order)));
    }

    cancelPendingOrder(id: string): Promise<Account> {
        return this.call(e => e.CancelPendingOrder(id));
    }

    closePosition(id: string): Promise<Account> {
        return this.call(e => e.ClosePosition(id));
    }

    setStops(id: string, stopLoss?: number, takeProfit?: number): Promise<Account> {
        return this.call(e => e.SetStops(id, JSON.stringify({ stopLoss, takeProfit })));
    }

    protected async call<T>(action: (engine: CandleExports) => string | Promise<string> | void): Promise<T> {
        const engine = await this.load();
        let result: string | void;
        try {
            result = await action(engine);
        } catch (e) {
            throw new CandleApiError(this.describe(e));
        }
        return result === undefined ? undefined as T : JSON.parse(result);
    }

    protected load(): Promise<CandleExports> {
        if (!this.engine) {
            this.engine = this.start();
            // Let a later call try again, e.g. once the network is back.
            this.engine.catch(() => this.engine = undefined);
        }
        return this.engine;
    }

    protected async start(): Promise<CandleExports> {
        try {
            const url = new URL('_framework/dotnet.js', document.baseURI).href;
            const { dotnet } = await import(/* webpackIgnore: true */ url);
            const runtime = await dotnet.create();
            const assembly = await runtime.getAssemblyExports('Candle.Wasm.dll');
            const engine: CandleExports = assembly.Candle.Wasm.CandleExports;
            engine.Configure(MARKET_DATA_URLS.binance, MARKET_DATA_URLS.yahoo);
            return engine;
        } catch (e) {
            console.error('Candle engine failed to start', e);
            throw new CandleApiError(`Le moteur Candle n'a pas pu démarrer : ${e instanceof Error ? e.message : e}`);
        }
    }

    /** The engine's message, as the server would send it; network failures get a clearer one. */
    protected describe(error: unknown): string {
        const message = error instanceof Error ? error.message : String(error);
        return /Failed to fetch|NetworkError|Load failed/i.test(message)
            ? 'Données de marché injoignables : vérifiez la connexion (ou, pour Yahoo, le relais CORS).'
            : message;
    }
}
