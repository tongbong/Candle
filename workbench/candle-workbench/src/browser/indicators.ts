import { IndicatorDefinition, IndicatorType } from './candle-api';

export interface IndicatorParam {
    name: string;
    label: string;
    default: number;
    step?: number;
    /** Whether this parameter is a number of bars, which the history must cover. */
    period?: boolean;
}

export interface IndicatorKind {
    type: IndicatorType;
    label: string;
    /** Drawn over the candles rather than in its own pane below. */
    overlay: boolean;
    color: string;
    params: IndicatorParam[];
}

export const INDICATOR_KINDS: IndicatorKind[] = [
    { type: 'sma', label: 'MM', overlay: true, color: '#f5a623', params: [{ name: 'period', label: 'Période', default: 30, period: true }] },
    { type: 'ema', label: 'EMA', overlay: true, color: '#4fc3f7', params: [{ name: 'period', label: 'Période', default: 20, period: true }] },
    {
        type: 'bollinger', label: 'Bollinger', overlay: true, color: '#ab47bc', params: [
            { name: 'period', label: 'Période', default: 20, period: true },
            { name: 'stdDev', label: 'Écarts-types', default: 2, step: 0.1 }
        ]
    },
    {
        type: 'sar', label: 'SAR', overlay: true, color: '#e0e0e0', params: [
            { name: 'step', label: 'Pas', default: 0.02, step: 0.01 },
            { name: 'max', label: 'Max', default: 0.2, step: 0.01 }
        ]
    },
    {
        type: 'supertrend', label: 'Supertrend', overlay: true, color: '#26a69a', params: [
            { name: 'period', label: 'Période', default: 10, period: true },
            { name: 'multiplier', label: 'Multiplicateur', default: 3, step: 0.1 }
        ]
    },
    { type: 'rsi', label: 'RSI', overlay: false, color: '#7e57c2', params: [{ name: 'period', label: 'Période', default: 14, period: true }] },
    {
        type: 'macd', label: 'MACD', overlay: false, color: '#2962ff', params: [
            { name: 'fast', label: 'Rapide', default: 12, period: true },
            { name: 'slow', label: 'Lente', default: 26, period: true },
            { name: 'signal', label: 'Signal', default: 9, period: true }
        ]
    },
    {
        type: 'relativeStrength', label: 'Force relative', overlay: false, color: '#ffca28', params: [
            { name: 'period', label: 'Moyenne', default: 52, period: true }
        ]
    }
];

/** An indicator as configured in the workbench, saved between sessions. */
export interface IndicatorConfig {
    id: string;
    type: IndicatorType;
    params: Record<string, number>;
    color: string;
    /** Index for relative strength; empty means chosen from the symbol's market. */
    benchmark?: string;
}

export const DEFAULT_INDICATORS: IndicatorConfig[] = [
    newIndicator('sma'),
    newIndicator('relativeStrength')
];

export function kindOf(type: IndicatorType): IndicatorKind {
    return INDICATOR_KINDS.find(k => k.type === type)!;
}

export function newIndicator(type: IndicatorType): IndicatorConfig {
    const kind = kindOf(type);
    return {
        id: `${type}-${Math.random().toString(36).slice(2, 8)}`,
        type,
        params: Object.fromEntries(kind.params.map(p => [p.name, p.default])),
        color: kind.color,
        benchmark: type === 'relativeStrength' ? '' : undefined
    };
}

/** Short label such as « MM 30 » or « MACD 12 26 9 ». */
export function indicatorLabel(config: IndicatorConfig, benchmark?: string): string {
    const kind = kindOf(config.type);
    const values = kind.params.map(p => config.params[p.name] ?? p.default).join(' ');
    return config.type === 'relativeStrength' ? `${kind.label} / ${benchmark ?? config.benchmark}` : `${kind.label} ${values}`;
}

/** Longest look-back among the indicators, which the loaded history should cover. */
export function longestPeriod(configs: IndicatorConfig[]): number {
    return Math.max(0, ...configs.flatMap(c => kindOf(c.type).params.filter(p => p.period).map(p => c.params[p.name] ?? p.default)));
}

/** Main index of the symbol's market, guessed from the Yahoo exchange suffix. */
export function defaultBenchmark(provider: string, symbol: string): string {
    if (provider === 'binance') {
        return symbol.toUpperCase().startsWith('BTC') ? 'ETHUSDT' : 'BTCUSDT';
    }
    const suffix = symbol.toUpperCase().match(/\.([A-Z]+)$/)?.[1];
    const indices: Record<string, string> = {
        PA: '^FCHI', DE: '^GDAXI', F: '^GDAXI', L: '^FTSE', MI: 'FTSEMIB.MI', AS: '^AEX', BR: '^BFX', MC: '^IBEX',
        SW: '^SSMI', T: '^N225', HK: '^HSI', TO: '^GSPTSE', AX: '^AXJO'
    };
    return (suffix && indices[suffix]) || '^GSPC';
}

export function toDefinitions(configs: IndicatorConfig[], provider: string, symbol: string): IndicatorDefinition[] {
    return configs.map(c => ({
        id: c.id,
        type: c.type,
        parameters: c.params,
        benchmark: c.type === 'relativeStrength' ? (c.benchmark?.trim() || defaultBenchmark(provider, symbol)) : undefined
    }));
}
