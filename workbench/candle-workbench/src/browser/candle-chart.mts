import {
    CandlestickSeries, createChart, createSeriesMarkers, HistogramSeries, IChartApi, IPriceLine, ISeriesApi,
    ISeriesMarkersPluginApi, LineSeries, LineStyle as ChartLineStyle, LineWidth, MouseEventParams, PriceFormat, SeriesMarker,
    SeriesType, TickMarkType, Time, UTCTimestamp
} from 'lightweight-charts';
import { Disposable } from '@theia/core/lib/common/disposable';
import { Bar, IndicatorValues, TradingEvent } from './candle-api.js';
import { ChartLayout, kindOf, LayoutItem, LineDash, LineDef, lineStyle, LineStyle, PaneLayout } from './indicators.js';

export const UP_COLOR = '#26a69a';
export const DOWN_COLOR = '#ef5350';

/** Height of the price pane relative to each indicator pane. */
const MAIN_PANE_STRETCH = 3;

const DASHES: Record<LineDash, ChartLineStyle> = {
    solid: ChartLineStyle.Solid,
    dotted: ChartLineStyle.Dotted,
    dashed: ChartLineStyle.Dashed,
    largeDashed: ChartLineStyle.LargeDashed,
    sparseDotted: ChartLineStyle.SparseDotted
};

export interface PriceLevel {
    price: number;
    title: string;
    color: string;
    dashed?: boolean;
}

export interface CandleChartCallbacks {
    /** The ⚙ button of a pane legend was clicked; the index is the pane's position in the layout. */
    onConfigurePane(layoutIndex: number): void;
}

interface RenderedItem {
    item: LayoutItem;
    label: string;
    /** One series per line, keyed like the server's lines. */
    series: Record<string, ISeriesApi<SeriesType>>;
    /** Decimals shown, or 'volume' for compact volume figures. */
    precision: number | 'volume';
}

interface RenderedPane {
    layoutIndex: number;
    /** Index of the pane in the chart, which skips layout panes left without series. */
    chartIndex: number;
    items: RenderedItem[];
    legend: HTMLElement;
}

/** Candlestick + volume chart with indicator panes, backed by lightweight-charts. */
export class CandleChart implements Disposable {

    protected readonly chart: IChartApi;
    protected readonly candles: ISeriesApi<'Candlestick'>;
    protected readonly volume: ISeriesApi<'Histogram'>;
    protected readonly markers: ISeriesMarkersPluginApi<Time>;
    protected readonly resizeObserver: ResizeObserver;
    protected readonly tooltip: HTMLElement;
    /** Mouse position in the container, where the tooltip follows the crosshair. */
    protected pointer?: { x: number, y: number };
    protected interval = '1d';
    protected tradeLines: IPriceLine[] = [];
    /** Horizontal lines, with the series they are attached to. */
    protected levelLines: { series: ISeriesApi<SeriesType>, line: IPriceLine }[] = [];
    protected panes: RenderedPane[] = [];
    protected priceFormat: PriceFormat = { type: 'price', precision: 2, minMove: 0.01 };
    protected title = '';

    protected bars: Bar[] = [];
    protected barIndex = new Map<number, number>();
    /** Latest value of every indicator series, shown when the mouse is not over the chart. */
    protected lastValues = new Map<ISeriesApi<SeriesType>, number | undefined>();

    constructor(protected readonly container: HTMLElement, protected readonly callbacks: CandleChartCallbacks) {
        this.chart = createChart(container, {
            autoSize: true,
            timeScale: { timeVisible: true, secondsVisible: false, rightOffset: 8 },
            crosshair: { mode: 0 },
            localization: { locale: 'fr-FR' }
        });
        this.candles = this.chart.addSeries(CandlestickSeries, {
            upColor: UP_COLOR, downColor: DOWN_COLOR,
            wickUpColor: UP_COLOR, wickDownColor: DOWN_COLOR,
            borderVisible: false
        });
        this.volume = this.chart.addSeries(HistogramSeries, {
            priceScaleId: 'volume',
            priceFormat: { type: 'volume' },
            lastValueVisible: false,
            priceLineVisible: false
        });
        this.chart.priceScale('volume').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
        this.candles.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.22 } });
        this.markers = createSeriesMarkers(this.candles, []);
        this.chart.subscribeCrosshairMove(this.onCrosshairMove);
        this.tooltip = element('div', 'candle-tooltip');
        container.appendChild(this.tooltip);
        container.addEventListener('pointermove', this.onPointerMove);
        container.addEventListener('pointerleave', this.onPointerLeave);
        this.resizeObserver = new ResizeObserver(() => this.positionLegends());
        this.resizeObserver.observe(container);
        this.applyTheme();
    }

    /**
     * @param title shown at the start of the price pane legend
     * @param interval bar duration; daily and weekly bars are labelled with their date only
     */
    setBars(bars: Bar[], title: string, interval: string): void {
        const precision = pricePrecision(bars.at(-1)?.close ?? 1);
        this.priceFormat = { type: 'price', precision, minMove: 10 ** -precision };
        this.title = title;
        this.interval = interval;
        const dateOnly = isDateOnly(interval);
        this.chart.applyOptions({
            localization: { timeFormatter: (time: Time) => formatBarTime(time as number, interval) },
            timeScale: {
                timeVisible: !dateOnly,
                tickMarkFormatter: dateOnly ? dayTickMark : () => null
            }
        });
        this.bars = [...bars];
        this.barIndex = new Map(bars.map((b, i) => [b.time, i]));
        this.candles.applyOptions({ priceFormat: this.priceFormat });
        this.candles.setData(bars.map(toCandle));
        this.volume.setData(bars.map(toVolume));
        this.markers.setMarkers([]);
        this.setLevels([]);
        this.chart.timeScale().fitContent();
    }

    appendBars(bars: Bar[]): void {
        for (const bar of bars) {
            this.barIndex.set(bar.time, this.bars.length);
            this.bars.push(bar);
            this.candles.update(toCandle(bar));
            this.volume.update(toVolume(bar));
        }
        this.updateLegends();
    }

    /**
     * Rebuilds every pane from the layout: indicator series styled line by line, horizontal
     * lines, and a legend with a settings button for each pane.
     * @param values computed by the server, aligned with `times`
     * @param labels display name of each item, by id
     */
    setLayout(layout: ChartLayout, values: IndicatorValues[], times: number[], labels: Record<string, string>): void {
        this.clearLayout();

        let chartIndex = 0;
        layout.forEach((pane, layoutIndex) => {
            const hasSeries = pane.items.some(i => i.type !== 'hline');
            if (layoutIndex > 0 && !hasSeries) {
                return;
            }
            const index = layoutIndex === 0 ? 0 : ++chartIndex;
            const items = pane.items.filter(i => i.type !== 'hline').map(item => this.renderItem(item, index, labels[item.id] ?? '',
                pane.items.find(i => i.id === item.source?.id)?.type === 'macd'));
            const anchor = index === 0 ? this.candles : Object.values(items[0]?.series ?? {})[0];
            if (anchor) {
                this.addLevels(pane, anchor);
            }
            this.panes.push({ layoutIndex, chartIndex: index, items, legend: this.createLegend(layoutIndex) });
        });
        this.chart.panes().forEach((p, index) => p.setStretchFactor(index === 0 ? MAIN_PANE_STRETCH : 1));

        for (const value of values) {
            const rendered = this.findItem(value.id);
            for (const [lineName, series] of Object.entries(rendered?.series ?? {})) {
                const def = kindOf(rendered!.item.type).lines.find(l => l.name === lineName)!;
                const points = (value.lines[lineName] ?? []).map((v, i) => toPoint(def, lineStyle(rendered!.item, def), times[i], v));
                series.setData(points);
                this.lastValues.set(series, value.lines[lineName]?.at(-1) ?? undefined);
            }
        }
        this.updateLegends();
        requestAnimationFrame(() => this.positionLegends());
    }

    /** Extends the indicators with the values of newly revealed bars. */
    appendValues(values: IndicatorValues[], times: number[]): void {
        for (const value of values) {
            const rendered = this.findItem(value.id);
            for (const [lineName, series] of Object.entries(rendered?.series ?? {})) {
                const def = kindOf(rendered!.item.type).lines.find(l => l.name === lineName)!;
                const lineValues = value.lines[lineName] ?? [];
                lineValues.forEach((v, i) => series.update(toPoint(def, lineStyle(rendered!.item, def), times[i], v)));
                if (lineValues.length) {
                    this.lastValues.set(series, lineValues.at(-1) ?? undefined);
                }
            }
        }
        this.updateLegends();
    }

    setEvents(events: TradingEvent[]): void {
        this.markers.setMarkers(events.map(toMarker));
    }

    /** Replaces the trade lines (entry, stop, target). */
    setLevels(levels: PriceLevel[]): void {
        this.tradeLines.forEach(line => this.candles.removePriceLine(line));
        this.tradeLines = levels.map(level => this.candles.createPriceLine({
            price: level.price,
            title: level.title,
            color: level.color,
            lineWidth: 1,
            lineStyle: level.dashed ? ChartLineStyle.Dashed : ChartLineStyle.Solid,
            axisLabelVisible: true
        }));
    }

    /** Last value of the first line of a pane, used as the default level of a new horizontal line. */
    lastValueOfPane(layoutIndex: number): number | undefined {
        if (layoutIndex === 0) {
            return this.bars.at(-1)?.close;
        }
        const first = this.panes.find(p => p.layoutIndex === layoutIndex)?.items[0];
        return first ? this.lastValues.get(Object.values(first.series)[0]) : undefined;
    }

    /** Picks up colors from the active Theia theme. */
    applyTheme(): void {
        const style = getComputedStyle(document.body);
        const color = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
        const grid = color('--theia-editorIndentGuide-background', 'rgba(128, 128, 128, 0.15)');
        this.chart.applyOptions({
            layout: {
                background: { color: color('--theia-editor-background', '#1e1e1e') },
                textColor: color('--theia-foreground', '#cccccc'),
                fontFamily: color('--theia-ui-font-family', 'sans-serif'),
                panes: { separatorColor: color('--theia-panel-border', '#444') }
            },
            grid: { vertLines: { color: grid }, horzLines: { color: grid } },
            rightPriceScale: { borderColor: color('--theia-panel-border', '#444') },
            timeScale: { borderColor: color('--theia-panel-border', '#444') }
        });
    }

    dispose(): void {
        this.resizeObserver.disconnect();
        this.container.removeEventListener('pointermove', this.onPointerMove);
        this.container.removeEventListener('pointerleave', this.onPointerLeave);
        this.chart.unsubscribeCrosshairMove(this.onCrosshairMove);
        this.chart.remove();
    }

    // ---- Series ---------------------------------------------------------------------------------

    /** @param onPriceUnits whether the item averages a line expressed in price units (MACD) */
    protected renderItem(item: LayoutItem, paneIndex: number, label: string, onPriceUnits: boolean): RenderedItem {
        const kind = kindOf(item.type);
        if (item.onVolume) {
            // Drawn on the volume bars' own scale.
            const style = lineStyle(item, kind.lines[0]);
            const series = this.chart.addSeries(LineSeries, {
                priceScaleId: 'volume',
                priceFormat: { type: 'volume' },
                color: style.color,
                lineWidth: clampWidth(style.width),
                lineStyle: DASHES[style.dash],
                priceLineVisible: false,
                lastValueVisible: false,
                crosshairMarkerVisible: false
            }, paneIndex);
            return { item, label, series: { [kind.lines[0].name]: series }, precision: 'volume' };
        }
        // Indicators in price units share the price pane's precision; oscillators use 2 decimals.
        const priceUnits = paneIndex === 0 || item.type === 'macd' || onPriceUnits;
        const priceFormat: PriceFormat = priceUnits ? this.priceFormat : { type: 'price', precision: 2, minMove: 0.01 };
        const series: Record<string, ISeriesApi<SeriesType>> = {};
        for (const def of kind.lines) {
            const style = lineStyle(item, def);
            series[def.name] = def.kind === 'histogram'
                ? this.chart.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false, priceFormat }, paneIndex)
                : this.chart.addSeries(LineSeries, {
                    color: style.color,
                    lineWidth: clampWidth(style.width),
                    lineStyle: DASHES[style.dash],
                    lineVisible: def.kind === 'line',
                    pointMarkersVisible: def.kind === 'points',
                    pointMarkersRadius: def.kind === 'points' ? style.width : undefined,
                    priceLineVisible: false,
                    lastValueVisible: paneIndex > 0,
                    crosshairMarkerVisible: false,
                    priceFormat
                }, paneIndex);
        }
        return { item, label, series, precision: priceFormat.type === 'price' ? priceFormat.precision ?? 2 : 2 };
    }

    protected addLevels(pane: PaneLayout, anchor: ISeriesApi<SeriesType>): void {
        for (const item of pane.items.filter(i => i.type === 'hline')) {
            const style = lineStyle(item, kindOf('hline').lines[0]);
            this.levelLines.push({
                series: anchor,
                line: anchor.createPriceLine({
                    price: item.params.value ?? 0,
                    color: style.color,
                    lineWidth: clampWidth(style.width),
                    lineStyle: DASHES[style.dash],
                    axisLabelVisible: true,
                    title: ''
                })
            });
        }
    }

    protected clearLayout(): void {
        // Lines on the candles must go explicitly; those on removed series go with them.
        this.levelLines.filter(l => l.series === this.candles).forEach(l => this.candles.removePriceLine(l.line));
        this.levelLines = [];
        this.panes.forEach(pane => {
            pane.legend.remove();
            pane.items.forEach(item => Object.values(item.series).forEach(series => this.chart.removeSeries(series)));
        });
        this.panes = [];
        this.lastValues.clear();
        while (this.chart.panes().length > 1) {
            this.chart.removePane(this.chart.panes().length - 1);
        }
    }

    protected findItem(id: string): RenderedItem | undefined {
        for (const pane of this.panes) {
            const found = pane.items.find(i => i.item.id === id);
            if (found) {
                return found;
            }
        }
        return undefined;
    }

    // ---- Legends --------------------------------------------------------------------------------

    protected readonly onCrosshairMove = (param: MouseEventParams<Time>): void => {
        const hover = param.time === undefined ? undefined : param;
        this.updateLegends(hover);
        this.updateTooltip(hover);
    };

    protected readonly onPointerMove = (event: PointerEvent): void => {
        const origin = this.container.getBoundingClientRect();
        this.pointer = { x: event.clientX - origin.left, y: event.clientY - origin.top };
    };

    protected readonly onPointerLeave = (): void => {
        this.pointer = undefined;
        this.tooltip.style.display = 'none';
    };

    /**
     * Floating tooltip next to the cursor with the hovered bar and the values of the pane under
     * the mouse, flipped to the other side when it would leave the chart.
     */
    protected updateTooltip(hover: MouseEventParams<Time> | undefined): void {
        const index = hover ? this.barIndex.get(hover.time as number) : undefined;
        const bar = index === undefined ? undefined : this.bars[index];
        if (!hover?.point || !this.pointer || !bar) {
            this.tooltip.style.display = 'none';
            return;
        }
        const previous = this.bars[index! - 1];
        const change = previous ? (bar.close / previous.close - 1) * 100 : undefined;
        const precision = this.pricePrecision;
        const row = (label: string, value: string, color?: string) => {
            const line = element('div', 'candle-tooltip-row');
            line.append(element('span', 'candle-tooltip-label', label), element('span', 'candle-tooltip-value', value, color));
            return line;
        };
        const rows = [
            element('div', 'candle-tooltip-date', formatBarTime(bar.time, this.interval)),
            row('Ouverture', formatNumber(bar.open, precision)),
            row('Plus haut', formatNumber(bar.high, precision)),
            row('Plus bas', formatNumber(bar.low, precision)),
            row('Clôture', formatNumber(bar.close, precision)),
            row('Variation', change === undefined ? '—' : `${change >= 0 ? '+' : ''}${formatNumber(change, 2)} %`,
                change === undefined ? undefined : change >= 0 ? UP_COLOR : DOWN_COLOR),
            row('Volume', formatVolume(bar.volume))
        ];
        const pane = this.panes.find(p => p.chartIndex === (hover.paneIndex ?? 0));
        for (const rendered of pane?.items ?? []) {
            const lines = kindOf(rendered.item.type).lines;
            lines.forEach((def, i) => {
                const value = valueOf(hover.seriesData.get(rendered.series[def.name]));
                const label = lines.length > 1 ? `${i === 0 ? rendered.label + ' · ' : ''}${def.label}` : rendered.label;
                rows.push(row(label, formatValue(value, rendered.precision), lineStyle(rendered.item, def).color));
            });
        }
        this.tooltip.replaceChildren(...rows);
        this.tooltip.style.display = 'block';

        const margin = 16;
        const { offsetWidth: width, offsetHeight: height } = this.tooltip;
        const { clientWidth, clientHeight } = this.container;
        let left = this.pointer.x + margin;
        if (left + width > clientWidth - 70) {
            left = this.pointer.x - margin - width;
        }
        let top = this.pointer.y + margin;
        if (top + height > clientHeight - 30) {
            top = this.pointer.y - margin - height;
        }
        this.tooltip.style.left = `${Math.max(0, left)}px`;
        this.tooltip.style.top = `${Math.max(0, top)}px`;
    }

    protected get pricePrecision(): number {
        return this.priceFormat.type === 'price' ? this.priceFormat.precision ?? 2 : 2;
    }

    protected createLegend(layoutIndex: number): HTMLElement {
        const legend = element('div', 'candle-pane-legend');
        const settings = element('button', 'candle-pane-settings');
        settings.title = layoutIndex === 0 ? 'Paramètres du graphique des cours' : 'Paramètres du panneau';
        settings.appendChild(element('i', 'codicon codicon-settings-gear'));
        settings.addEventListener('click', () => this.callbacks.onConfigurePane(layoutIndex));
        legend.append(settings, element('span', 'candle-pane-values'));
        this.container.appendChild(legend);
        return legend;
    }

    /** Shows the values under the mouse, or the latest ones when the mouse is elsewhere. */
    protected updateLegends(hover?: MouseEventParams<Time>): void {
        const time = hover?.time as number | undefined;
        for (const pane of this.panes) {
            const values = pane.legend.querySelector('.candle-pane-values')!;
            values.replaceChildren();
            if (pane.layoutIndex === 0) {
                values.append(...this.priceLegend(time));
            }
            for (const rendered of pane.items) {
                const group = element('span', 'candle-legend-item');
                const color = lineStyle(rendered.item, kindOf(rendered.item.type).lines.find(l => l.kind !== 'histogram')
                    ?? kindOf(rendered.item.type).lines[0]).color;
                group.append(element('span', 'candle-legend-label', rendered.label, color));
                for (const def of kindOf(rendered.item.type).lines) {
                    const series = rendered.series[def.name];
                    const value = hover ? valueOf(hover.seriesData.get(series)) : this.lastValues.get(series);
                    group.append(element('span', 'candle-legend-value', formatValue(value, rendered.precision),
                        lineStyle(rendered.item, def).color));
                }
                values.appendChild(group);
            }
        }
        this.positionLegends();
    }

    protected priceLegend(time: number | undefined): HTMLElement[] {
        const index = time === undefined ? this.bars.length - 1 : this.barIndex.get(time);
        const bar = index === undefined ? undefined : this.bars[index];
        if (!bar) {
            return [element('span', 'candle-legend-title', this.title)];
        }
        const previous = this.bars[index! - 1];
        const change = previous ? (bar.close / previous.close - 1) * 100 : undefined;
        const precision = this.pricePrecision;
        const field = (label: string, value: number) =>
            [element('span', 'candle-legend-field', label), element('span', 'candle-legend-value', formatNumber(value, precision))];
        return [
            element('span', 'candle-legend-title', this.title),
            element('span', 'candle-legend-field', formatBarTime(bar.time, this.interval)),
            ...field('O', bar.open), ...field('H', bar.high), ...field('B', bar.low), ...field('C', bar.close),
            element('span', 'candle-legend-value', change === undefined ? '' : `${change >= 0 ? '+' : ''}${formatNumber(change, 2)} %`,
                change === undefined ? undefined : change >= 0 ? UP_COLOR : DOWN_COLOR),
            element('span', 'candle-legend-field', 'Vol'),
            element('span', 'candle-legend-value', formatVolume(bar.volume))
        ];
    }

    /** Pins each legend to the top of its pane, which moves when panes are added or resized. */
    protected positionLegends(): void {
        const origin = this.container.getBoundingClientRect();
        const chartPanes = this.chart.panes();
        for (const pane of this.panes) {
            const paneElement = chartPanes[pane.chartIndex]?.getHTMLElement();
            if (paneElement) {
                pane.legend.style.top = `${paneElement.getBoundingClientRect().top - origin.top + 4}px`;
            }
        }
    }
}

/** Enough decimals for both BTC (60000.00) and forex (1.08450). */
export function pricePrecision(price: number): number {
    return Math.min(8, Math.max(2, Math.ceil(-Math.log10(Math.abs(price) || 1)) + 4));
}

function clampWidth(width: number): LineWidth {
    return Math.min(4, Math.max(1, Math.round(width))) as LineWidth;
}

/** A null value becomes whitespace, which leaves a gap (warm-up, or the inactive supertrend band). */
function toPoint(def: LineDef, style: LineStyle, time: number, value: number | null) {
    const t = time as UTCTimestamp;
    if (value === null || value === undefined) {
        return { time: t };
    }
    if (def.kind === 'histogram') {
        return { time: t, value, color: withAlpha(value >= 0 ? style.color : style.negativeColor ?? DOWN_COLOR, 0.6) };
    }
    return { time: t, value };
}

function valueOf(data: unknown): number | undefined {
    return data && typeof (data as { value?: unknown }).value === 'number' ? (data as { value: number }).value : undefined;
}

function withAlpha(hex: string, alpha: number): string {
    const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
    return match ? `rgba(${parseInt(match[1], 16)}, ${parseInt(match[2], 16)}, ${parseInt(match[3], 16)}, ${alpha})` : hex;
}

function formatNumber(value: number | null | undefined, precision: number): string {
    return value === null || value === undefined
        ? '—'
        : value.toLocaleString('fr-FR', { minimumFractionDigits: precision, maximumFractionDigits: precision });
}

function formatValue(value: number | null | undefined, precision: number | 'volume'): string {
    return precision === 'volume' ? (value === null || value === undefined ? '—' : formatVolume(value)) : formatNumber(value, precision);
}

function formatVolume(value: number): string {
    return value.toLocaleString('fr-FR', { notation: 'compact', maximumFractionDigits: 2 });
}

function isDateOnly(interval: string): boolean {
    return interval === '1d' || interval === '1w';
}

/**
 * Date of a daily or weekly bar. Yahoo stamps them at midnight on the exchange's clock, e.g.
 * 22:00 UTC the day before in Paris; shifting by 12 hours lands on the right day for any market.
 */
function barDate(unixSeconds: number): Date {
    return new Date((unixSeconds + 12 * 3600) * 1000);
}

/** « 05/01/2015 » for daily and weekly bars, « 05/01/2015 14:30 » (UTC) otherwise. */
export function formatBarTime(unixSeconds: number, interval: string): string {
    return isDateOnly(interval)
        ? barDate(unixSeconds).toLocaleDateString('fr-FR', { timeZone: 'UTC' })
        : new Date(unixSeconds * 1000).toLocaleString('fr-FR', { timeZone: 'UTC', dateStyle: 'short', timeStyle: 'short' });
}

/** Axis labels of daily and weekly charts, from the same corrected date as the bars. */
function dayTickMark(time: Time, type: TickMarkType): string | null {
    const date = barDate(time as number);
    switch (type) {
        case TickMarkType.Year: return String(date.getUTCFullYear());
        case TickMarkType.Month: return date.toLocaleDateString('fr-FR', { timeZone: 'UTC', month: 'short' });
        case TickMarkType.DayOfMonth: return String(date.getUTCDate());
        default: return null;
    }
}

function element(tag: string, className: string, text?: string, color?: string): HTMLElement {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) {
        node.textContent = text;
    }
    if (color) {
        node.style.color = color;
    }
    return node;
}

function toCandle(bar: Bar) {
    return { time: bar.time as UTCTimestamp, open: bar.open, high: bar.high, low: bar.low, close: bar.close };
}

function toVolume(bar: Bar) {
    return {
        time: bar.time as UTCTimestamp,
        value: bar.volume,
        color: bar.close >= bar.open ? 'rgba(38, 166, 154, 0.35)' : 'rgba(239, 83, 80, 0.35)'
    };
}

function toMarker(event: TradingEvent): SeriesMarker<Time> {
    const time = event.time as UTCTimestamp;
    if (event.kind === 'opened') {
        return event.side === 'long'
            ? { time, position: 'belowBar', shape: 'arrowUp', color: UP_COLOR, text: 'Achat' }
            : { time, position: 'aboveBar', shape: 'arrowDown', color: DOWN_COLOR, text: 'Vente' };
    }
    const pnl = event.pnl ?? 0;
    return {
        time,
        position: event.side === 'long' ? 'aboveBar' : 'belowBar',
        shape: 'circle',
        color: pnl >= 0 ? UP_COLOR : DOWN_COLOR,
        text: `${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)}`
    };
}
