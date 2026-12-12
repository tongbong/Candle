import { ChartPatternOptions, IndicatorDefinition, IndicatorType } from './candle-api';

export type LineDash = 'solid' | 'dotted' | 'dashed' | 'largeDashed' | 'sparseDotted';

export const LINE_DASHES: { value: LineDash, label: string }[] = [
    { value: 'solid', label: 'Plein' },
    { value: 'dashed', label: 'Tirets' },
    { value: 'largeDashed', label: 'Longs tirets' },
    { value: 'dotted', label: 'Pointillés' },
    { value: 'sparseDotted', label: 'Points espacés' }
];

export interface LineStyle {
    color: string;
    /** Line width, or point radius for point lines. */
    width: number;
    dash: LineDash;
    /** Color of histogram bars below zero. */
    negativeColor?: string;
}

/**
 * Horizontal lines are drawn by the chart only; chart patterns are found by the server but are not
 * indicator lines; everything else is an indicator computed by the server.
 */
export type ItemType = IndicatorType | 'hline' | 'patterns';

/** Items that are not indicators computed by the server, and have no series of their own. */
export const NON_INDICATOR_TYPES: ItemType[] = ['hline', 'patterns'];

export type LineKind = 'line' | 'histogram' | 'points';

export interface LineDef {
    name: string;
    label: string;
    kind: LineKind;
    style: LineStyle;
    /** Checkbox parameter that shows the line; always shown without one. */
    when?: string;
}

export interface IndicatorParam {
    name: string;
    label: string;
    default: number;
    step?: number;
    /** Whether this parameter is a number of bars, which the history must cover. */
    period?: boolean;
    /** A yes / no choice, 1 or 0, edited with a checkbox. */
    checkbox?: boolean;
}

export interface ItemKind {
    type: ItemType;
    label: string;
    /** Opens a pane of its own under the price chart. */
    pane: boolean;
    params: IndicatorParam[];
    lines: LineDef[];
    /** Lines of the server drawn as markers on the bars rather than as series. */
    markers?: string[];
}

const line = (name: string, label: string, color: string, width = 2, dash: LineDash = 'solid'): LineDef =>
    ({ name, label, kind: 'line', style: { color, width, dash } });

export const ITEM_KINDS: ItemKind[] = [
    { type: 'sma', label: 'MM', pane: false, params: [{ name: 'period', label: 'Période', default: 30, period: true }], lines: [line('value', 'MM', '#f5a623')] },
    { type: 'ema', label: 'EMA', pane: false, params: [{ name: 'period', label: 'Période', default: 20, period: true }], lines: [line('value', 'EMA', '#4fc3f7')] },
    {
        type: 'bollinger', label: 'Bollinger', pane: false,
        params: [{ name: 'period', label: 'Période', default: 20, period: true }, { name: 'stdDev', label: 'Écarts-types', default: 2, step: 0.1 }],
        lines: [line('upper', 'Haute', '#ab47bc', 1), line('middle', 'Moyenne', '#ab47bc', 1, 'dashed'), line('lower', 'Basse', '#ab47bc', 1)]
    },
    {
        type: 'sar', label: 'SAR', pane: false,
        params: [{ name: 'step', label: 'Pas', default: 0.02, step: 0.01 }, { name: 'max', label: 'Max', default: 0.2, step: 0.01 }],
        lines: [{ name: 'value', label: 'SAR', kind: 'points', style: { color: '#e0e0e0', width: 2, dash: 'solid' } }]
    },
    {
        type: 'supertrend', label: 'Supertrend', pane: false,
        params: [{ name: 'period', label: 'Période', default: 10, period: true }, { name: 'multiplier', label: 'Multiplicateur', default: 3, step: 0.1 }],
        lines: [line('up', 'Haussier', '#26a69a'), line('down', 'Baissier', '#ef5350')]
    },
    { type: 'rsi', label: 'RSI', pane: true, params: [{ name: 'period', label: 'Période', default: 14, period: true }], lines: [line('value', 'RSI', '#7e57c2')] },
    {
        type: 'macd', label: 'MACD', pane: true,
        params: [
            { name: 'fast', label: 'Rapide', default: 12, period: true },
            { name: 'slow', label: 'Lente', default: 26, period: true },
            { name: 'signal', label: 'Signal', default: 9, period: true }
        ],
        lines: [
            { name: 'histogram', label: 'Histogramme', kind: 'histogram', style: { color: '#26a69a', width: 1, dash: 'solid', negativeColor: '#ef5350' } },
            line('macd', 'MACD', '#2962ff', 1),
            line('signal', 'Signal', '#ff9800', 1)
        ]
    },
    {
        type: 'relativeStrength', label: 'Force relative', pane: true,
        params: [{ name: 'period', label: 'Moyenne', default: 52, period: true }],
        lines: [line('value', 'Force relative', '#ffca28')]
    },
    {
        type: 'patterns', label: 'Figures chartistes', pane: false,
        params: [{ name: 'all', label: 'Tout l\'historique', default: 1, checkbox: true }],
        lines: [line('resistance', 'Résistance', '#ff9800', 2), line('support', 'Support', '#4fc3f7', 2)]
    },
    {
        type: 'breakouts', label: 'Cassures', pane: false,
        params: [
            { name: 'resistance', label: 'Résistance 26', default: 1, checkbox: true },
            { name: 'mm', label: 'MM30', default: 0, checkbox: true },
            { name: 'sos', label: 'Signes de force', default: 1, checkbox: true }
        ],
        lines: [
            { ...line('resistance', 'Résistance 26', '#9e9e9e', 1, 'dotted'), when: 'resistance' },
            { ...line('average', 'MM30', '#146eeb', 2), when: 'mm' }
        ],
        markers: ['signal', 'level', 'volume', 'strengthAge', 'strength', 'sustained', 'late', 'waiting']
    },
    {
        type: 'hline', label: 'Ligne horizontale', pane: false,
        params: [{ name: 'value', label: 'Niveau', default: 0, step: 0.01 }],
        lines: [line('value', 'Ligne', '#9e9e9e', 1, 'dashed')]
    }
];

/** Units from the shortest, with their names. */
export const UNITS: { value: string, label: string }[] = [
    { value: '1d', label: 'Jour' },
    { value: '1w', label: 'Semaine' },
    { value: '1mo', label: 'Mois' }
];

export function unitLabel(unit: string): string {
    return UNITS.find(u => u.value === unit)?.label ?? unit;
}

/** Units an indicator can be computed in on a chart of `unit`: the longer ones, as a day says little on a week. */
export function higherUnits(unit: string): string[] {
    const index = UNITS.findIndex(u => u.value === unit);
    return index < 0 ? [] : UNITS.slice(index + 1).map(u => u.value);
}

/**
 * Whether an item can be computed in another unit: not lines, nor averages of the volume or of another indicator, nor
 * the breakouts, whose marks go on the bars of their own unit.
 */
export function hasOwnUnit(item: LayoutItem): boolean {
    return item.type !== 'hline' && item.type !== 'breakouts' && !item.source && !item.onVolume;
}

/** Unit an item is computed in, when not the chart's: its own, or that of the indicator it averages. */
export function itemUnit(item: LayoutItem, layout: ChartLayout): string | undefined {
    return item.source ? layout.flatMap(p => p.items).find(i => i.id === item.source!.id)?.interval : item.interval;
}

/** Indicators that open a pane, offered by « Ajouter un panneau ». */
export const PANE_TYPES: ItemType[] = ['rsi', 'macd', 'relativeStrength'];
/** What the price pane's settings can add. */
export const PRICE_ITEM_TYPES: ItemType[] = ['sma', 'ema', 'bollinger', 'sar', 'supertrend', 'patterns', 'breakouts', 'hline'];

/** Items a chart needs only once. */
export const SINGLE_ITEM_TYPES: ItemType[] = ['patterns', 'breakouts'];

/** An item of a pane as configured by the trader. */
export interface LayoutItem {
    id: string;
    type: ItemType;
    params: Record<string, number>;
    /** Style of each line, by line name; missing lines use the kind's default. */
    lines: Record<string, LineStyle>;
    /** Symbol compared against by relative strength; empty means chosen from the symbol's market. */
    benchmark?: string;
    /** Provider of the benchmark; empty means the session's. */
    benchmarkProvider?: string;
    /** For a moving average of another indicator: the indicator and line averaged. */
    source?: { id: string, line: string };
    /** For a moving average of the volume, drawn over the volume bars. */
    onVolume?: boolean;
    /**
     * Unit the item is computed in, longer than the chart's: each bar then shows the value of its week or month.
     * Undefined for the chart's own unit; a moving average of an indicator is in that indicator's unit.
     */
    interval?: string;
    /** Hidden from the chart with the eye of its legend, still computed so that it shows again at once. */
    hidden?: boolean;
}

/** The price pane comes first; in the others the first item is the pane's indicator. */
export interface PaneLayout {
    id: string;
    items: LayoutItem[];
}

export type ChartLayout = PaneLayout[];

export const PRICE_PANE_ID = 'price';

export function kindOf(type: ItemType): ItemKind {
    return ITEM_KINDS.find(k => k.type === type)!;
}

export function lineStyle(item: LayoutItem, def: LineDef): LineStyle {
    return item.lines[def.name] ?? def.style;
}

/** Lines of an item drawn on the chart: those not turned off by their parameter. */
export function shownLines(item: LayoutItem): LineDef[] {
    return kindOf(item.type).lines.filter(def => !def.when || (item.params[def.when] ?? 1) !== 0);
}

function newId(prefix: string): string {
    return `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
}

export function newItem(type: ItemType, options: { params?: Record<string, number>, source?: LayoutItem['source'], onVolume?: boolean, lines?: Record<string, LineStyle> } = {}): LayoutItem {
    const kind = kindOf(type);
    return {
        id: newId(type),
        type,
        params: { ...Object.fromEntries(kind.params.map(p => [p.name, p.default])), ...options.params },
        lines: { ...Object.fromEntries(kind.lines.map(l => [l.name, { ...l.style }])), ...options.lines },
        benchmark: type === 'relativeStrength' ? '' : undefined,
        source: options.source,
        onVolume: options.onVolume
    };
}

const DEFAULT_LEVELS: Partial<Record<ItemType, number[]>> = { rsi: [70, 30], macd: [0], relativeStrength: [0] };

/** A pane for the given indicator, with its customary reference levels. */
export function newPane(type: ItemType): PaneLayout {
    const levels = (DEFAULT_LEVELS[type] ?? []).map(value => newItem('hline', { params: { value } }));
    return { id: newId('pane'), items: [newItem(type), ...levels] };
}

export const DEFAULT_LAYOUT: ChartLayout = [
    { id: PRICE_PANE_ID, items: [newItem('sma')] },
    newPane('relativeStrength')
];

/** Accepts a saved layout only if it still has the expected shape. */
export function isChartLayout(value: unknown): value is ChartLayout {
    return Array.isArray(value) && value.length > 0 && value[0]?.id === PRICE_PANE_ID
        && value.every(p => Array.isArray(p?.items) && p.items.every((i: LayoutItem) => ITEM_KINDS.some(k => k.type === i?.type)));
}

/** Display names such as « MM 30 », « MM 9 de RSI 14 » or « Force relative / ^FCHI ». */
export function layoutLabels(layout: ChartLayout, provider: string, symbol: string): Record<string, string> {
    const labels: Record<string, string> = {};
    for (const item of layout.flatMap(p => p.items)) {
        const kind = kindOf(item.type);
        const values = kind.params.map(p => formatParam(item.params[p.name] ?? p.default)).join(' ');
        // « MM 30 · Mois »; an average of an indicator shows the unit through the indicator's name.
        const unit = item.interval && hasOwnUnit(item) ? ` · ${unitLabel(item.interval)}` : '';
        if (item.type === 'relativeStrength') {
            labels[item.id] = `${kind.label} / ${resolveBenchmark(item, provider, symbol)}${unit}`;
        } else if (item.type === 'hline') {
            labels[item.id] = `Niveau ${values}`;
        } else if (item.type === 'breakouts') {
            labels[item.id] = kind.label;
        } else if (item.type === 'patterns') {
            labels[item.id] = `${kind.label}${unit}`;
        } else if (item.onVolume) {
            labels[item.id] = `${kind.label} ${values} du volume`;
        } else if (item.source) {
            const source = layout.flatMap(p => p.items).find(i => i.id === item.source!.id);
            const sourceKind = source && kindOf(source.type);
            const lineLabel = sourceKind && sourceKind.lines.length > 1
                ? ` · ${sourceKind.lines.find(l => l.name === item.source!.line)?.label}` : '';
            labels[item.id] = `${kind.label} ${values} de ${source ? labels[source.id] : '?'}${lineLabel}`;
        } else {
            labels[item.id] = `${kind.label} ${values}${unit}`;
        }
    }
    return labels;
}

function formatParam(value: number): string {
    return value.toLocaleString('fr-FR', { maximumFractionDigits: 4 });
}

/** Longest look-back among the indicators, which the loaded history should cover. */
export function longestPeriod(items: LayoutItem[]): number {
    return Math.max(0, ...items.flatMap(i => kindOf(i.type).params.filter(p => p.period).map(p => i.params[p.name] ?? p.default)));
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

export function resolveBenchmark(item: LayoutItem, provider: string, symbol: string): string {
    return item.benchmark?.trim() || defaultBenchmark(item.benchmarkProvider || provider, symbol);
}

/** The chart patterns item of the price pane, if the trader added one. */
export function patternsItem(layout: ChartLayout): LayoutItem | undefined {
    return layout[0]?.items.find(i => i.type === 'patterns');
}

/** Whether the server should look for chart patterns, and which. */
export function toPatternOptions(layout: ChartLayout): ChartPatternOptions {
    const item = patternsItem(layout);
    return { enabled: !!item, allPatterns: (item?.params.all ?? 1) !== 0, interval: item?.interval };
}

/** What the server computes: every indicator, in pane order. */
export function toDefinitions(layout: ChartLayout, provider: string, symbol: string): IndicatorDefinition[] {
    return layout.flatMap(p => p.items).filter(i => !NON_INDICATOR_TYPES.includes(i.type)).map(i => ({
        id: i.id,
        type: i.type as IndicatorType,
        parameters: i.params,
        benchmark: i.type === 'relativeStrength' ? resolveBenchmark(i, provider, symbol) : undefined,
        benchmarkProvider: i.type === 'relativeStrength' ? i.benchmarkProvider || undefined : undefined,
        sourceId: i.source?.id,
        sourceLine: i.onVolume ? 'volume' : i.source?.line,
        interval: hasOwnUnit(i) ? i.interval : undefined
    }));
}
