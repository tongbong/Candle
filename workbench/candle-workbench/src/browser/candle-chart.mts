import {
    CandlestickSeries, createChart, CrosshairMode, createSeriesMarkers, HistogramSeries, IChartApi, IPriceLine, ISeriesApi,
    ISeriesMarkersPluginApi, LineSeries, LineStyle as ChartLineStyle, LineType, LineWidth, Logical, MouseEventParams, PriceFormat, SeriesMarker,
    SeriesType, TickMarkType, Time, UTCTimestamp
} from 'lightweight-charts';
import { Disposable } from '@theia/core/lib/common/disposable';
import { Bar, ChartPattern, IndicatorValues, TradingEvent } from './candle-api.js';
import { ChartTool, Drawing, DRAWING_COLORS, DrawingPoint, DrawingsPrimitive, Measure, newDrawing, TWO_POINT_KINDS } from './drawings.mjs';
import {
    ChartLayout, itemUnit, kindOf, LayoutItem, LineDash, LineDef, lineStyle, LineStyle, NON_INDICATOR_TYPES, PaneLayout,
    patternsItem, shownLines
} from './indicators.js';
import { PatternsPrimitive, PatternStyle } from './patterns.mjs';
import { breakoutMarks, BreakoutSignals, BreakoutsPrimitive } from './breakouts.mjs';

export const UP_COLOR = '#26a69a';
export const DOWN_COLOR = '#ef5350';

/** Height of the price pane relative to each indicator pane. */
const MAIN_PANE_STRETCH = 3;

/** Bars shown when a session is loaded. */
const INITIAL_VISIBLE_BARS = 250;

/** Empty bars left on the right of the last one. */
const RIGHT_OFFSET = 8;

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
    /** The eye of an item in a legend was clicked: the item is now hidden, or shown again. */
    onItemHiddenChange(itemId: string, hidden: boolean): void;
    /** Lines were drawn, moved or deleted. */
    onDrawingsChange(drawings: Drawing[]): void;
    /** The drawing tool was left with a right click. */
    onDrawingToolChange(tool: ChartTool | undefined): void;
    /** A drawing was selected, or none. */
    onDrawingSelect(drawing: Drawing | undefined): void;
}

interface RenderedItem {
    item: LayoutItem;
    label: string;
    /** One series per line shown, keyed like the server's lines. */
    series: Record<string, ISeriesApi<SeriesType>>;
    /** Values of the lines drawn as markers on the bars (see {@link ItemKind.markers}), one per bar shown. */
    signals?: BreakoutSignals;
    /** Decimals shown, or 'volume' for compact volume figures. */
    precision: number | 'volume';
}

interface RenderedPane {
    layoutIndex: number;
    paneId: string;
    /** Index of the pane in the chart, which skips layout panes left without series. */
    chartIndex: number;
    items: RenderedItem[];
    legend: HTMLElement;
    /** Lines drawn by the trader, missing when the pane has no series to attach them to. */
    drawings?: DrawingsPrimitive;
}

/** A drawing moved with the mouse. */
interface DrawingDrag {
    drawing: Drawing;
    pane: RenderedPane;
    /** Point being moved (see {@link DrawingHit}); the whole drawing moves when undefined. */
    handle?: number;
    start: { x: number, y: number };
    original: DrawingPoint[];
    /** A two-point drawing just started: a click leaves its second point following the mouse until the next click. */
    creating?: boolean;
}

/** Bars over which the spacing of future times is averaged. */
const SPACING_BARS = 20;

/** Candlestick + volume chart with indicator panes, backed by lightweight-charts. */
export class CandleChart implements Disposable {

    protected readonly chart: IChartApi;
    protected readonly candles: ISeriesApi<'Candlestick'>;
    protected readonly volume: ISeriesApi<'Histogram'>;
    protected readonly markers: ISeriesMarkersPluginApi<Time>;
    /** Trades of the session. */
    protected tradeMarkers: SeriesMarker<Time>[] = [];
    /** Marks of the breakouts indicator, drawn over every series. */
    protected readonly breakouts: BreakoutsPrimitive;
    /** Background of the chart, from the theme. */
    protected background = '#1e1e1e';
    /** Chart patterns found by the server, drawn over the candles. */
    protected readonly patterns: PatternsPrimitive;
    protected patternList: ChartPattern[] = [];
    /** Style of the figures, from the price pane's layout; undefined when they are not shown. */
    protected patternStyle?: PatternStyle;
    /** The chart patterns item of the layout, whose eye hides the figures. */
    protected patternItem?: LayoutItem;
    protected readonly resizeObserver: ResizeObserver;
    protected readonly tooltip: HTMLElement;
    /** Mouse position in the container, where the tooltip follows the crosshair. */
    protected pointer?: { x: number, y: number };
    protected tradeLines: IPriceLine[] = [];
    /** Horizontal lines, with the series they are attached to. */
    protected levelLines: { series: ISeriesApi<SeriesType>, line: IPriceLine }[] = [];
    protected panes: RenderedPane[] = [];
    /** Decimals of the prices, from their magnitude. */
    protected pricePrecision = 2;
    protected title = '';
    /** Unit of the bars, which sets how their dates read. */
    protected interval = '1d';

    protected bars: Bar[] = [];
    protected barIndex = new Map<number, number>();
    /** Latest value of every indicator series, shown when the mouse is not over the chart. */
    protected lastValues = new Map<ISeriesApi<SeriesType>, number | undefined>();
    /** Points of every indicator series, one per bar shown, kept to rewrite the values of a period under way. */
    protected points = new Map<ISeriesApi<SeriesType>, ReturnType<typeof toPoint>[]>();

    protected drawings: Drawing[] = [];
    protected selectedDrawingId?: string;
    protected drawingTool?: ChartTool;
    protected drag?: DrawingDrag;
    protected drawingColor = DRAWING_COLORS[0];
    protected magnet = false;
    /** Two-point drawing whose second point follows the mouse. */
    protected pending?: { drawing: Drawing, pane: RenderedPane };
    /** Ruler being drawn: its end follows the mouse while dragging, or until the next click. */
    protected measuring?: { pane: RenderedPane, from: DrawingPoint, start: { x: number, y: number }, dragging: boolean };
    /** Pane showing the ruler, which stays until the next click. */
    protected measuredPane?: RenderedPane;

    constructor(protected readonly container: HTMLElement, protected readonly callbacks: CandleChartCallbacks) {
        this.chart = createChart(container, {
            autoSize: true,
            // Daily and weekly bars only: labelled with their date, without time.
            timeScale: { timeVisible: false, rightOffset: RIGHT_OFFSET, tickMarkFormatter: dayTickMark },
            // On the nearest open, high, low or close of the bar, or value of the indicator, wherever the mouse is.
            crosshair: { mode: CrosshairMode.MagnetOHLC },
            localization: { locale: 'fr-FR', timeFormatter: (time: Time) => this.formatTime(time as number) }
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
        this.patterns = new PatternsPrimitive(time => this.timeToX(time));
        this.candles.attachPrimitive(this.patterns);
        this.breakouts = new BreakoutsPrimitive(time => this.timeToX(time), () => this.background);
        this.candles.attachPrimitive(this.breakouts);
        this.chart.subscribeCrosshairMove(this.onCrosshairMove);
        this.tooltip = element('div', 'candle-tooltip');
        container.appendChild(this.tooltip);
        container.addEventListener('pointermove', this.onPointerMove);
        container.addEventListener('pointerleave', this.onPointerLeave);
        // Captured before the chart's own handlers, so that grabbing a line does not scroll the chart.
        container.addEventListener('mousedown', this.onMouseDown, true);
        container.addEventListener('mousemove', this.onMouseMove);
        container.addEventListener('contextmenu', this.onContextMenu);
        this.resizeObserver = new ResizeObserver(() => this.positionLegends());
        this.resizeObserver.observe(container);
        this.applyTheme();
    }

    /**
     * @param title shown at the start of the price pane legend
     * @param interval unit of the bars: months read « janvier 2020 », other bars by their day
     */
    setBars(bars: Bar[], title: string, interval: string): void {
        this.pricePrecision = pricePrecision(bars.at(-1)?.close ?? 1);
        this.title = title;
        this.interval = interval;
        this.bars = [...bars];
        this.barIndex = new Map(bars.map((b, i) => [b.time, i]));
        this.candles.applyOptions({ priceFormat: frenchFormat(this.pricePrecision) });
        this.candles.setData(bars.map(toCandle));
        this.volume.setData(bars.map(toVolume));
        this.tradeMarkers = [];
        // Marks of the previous bars, until the layout gives the values of these ones.
        this.panes.flatMap(p => p.items).forEach(item => item.signals && (item.signals = {}));
        this.refreshMarkers();
        this.setLevels([]);
        this.setPatterns([]);
        // The whole history is loaded, but only the latest bars are readable: scroll left for the rest.
        this.chart.timeScale().setVisibleLogicalRange({ from: bars.length - INITIAL_VISIBLE_BARS, to: bars.length - 1 + RIGHT_OFFSET });
    }

    /** Adds bars after the last one, or replaces the last one when a bar has its time (a week or month extended). */
    appendBars(bars: Bar[]): void {
        for (const bar of bars) {
            if (bar.time === this.bars.at(-1)?.time) {
                this.bars[this.bars.length - 1] = bar;
            } else {
                this.barIndex.set(bar.time, this.bars.length);
                this.bars.push(bar);
            }
            this.candles.update(toCandle(bar));
            this.volume.update(toVolume(bar));
        }
        this.refreshMarkers();
        this.updateLegends();
    }

    /**
     * Rebuilds every pane from the layout: indicator series styled line by line, horizontal
     * lines, and a legend with a settings button for each pane.
     * @param values computed by the server, from the bar `start` of `times`
     * @param times of the bars shown
     * @param labels display name of each item, by id
     */
    setLayout(layout: ChartLayout, values: IndicatorValues[], times: number[], labels: Record<string, string>): void {
        this.clearLayout();
        // A copy of its own, whose items the eyes of the legends hide.
        layout = structuredClone(layout);

        let chartIndex = 0;
        layout.forEach((pane, layoutIndex) => {
            const hasSeries = pane.items.some(i => !NON_INDICATOR_TYPES.includes(i.type));
            if (layoutIndex > 0 && !hasSeries) {
                return;
            }
            const index = layoutIndex === 0 ? 0 : ++chartIndex;
            const items = pane.items.filter(i => !NON_INDICATOR_TYPES.includes(i.type)).map(item => this.renderItem(item, index, labels[item.id] ?? '',
                pane.items.find(i => i.id === item.source?.id)?.type === 'macd', !!itemUnit(item, layout)));
            const anchor = index === 0 ? this.candles : Object.values(items[0]?.series ?? {})[0];
            let drawings: DrawingsPrimitive | undefined;
            if (anchor) {
                this.addLevels(pane, anchor);
                drawings = new DrawingsPrimitive(time => this.timeToX(time), time => this.formatTime(time));
                anchor.attachPrimitive(drawings);
            }
            this.panes.push({ layoutIndex, paneId: pane.id, chartIndex: index, items, legend: this.createLegend(layoutIndex), drawings });
        });
        this.refreshDrawings();
        const patterns = patternsItem(layout);
        this.patternItem = patterns;
        this.patternStyle = patterns && {
            resistance: lineStyle(patterns, kindOf('patterns').lines[0]),
            support: lineStyle(patterns, kindOf('patterns').lines[1]),
            up: UP_COLOR,
            down: DOWN_COLOR
        };
        this.patterns.setPatterns(this.patternList, this.shownPatternStyle);
        this.chart.panes().forEach((p, index) => p.setStretchFactor(index === 0 ? MAIN_PANE_STRETCH : 1));

        this.points.clear();
        this.appendValues(values, times);
        requestAnimationFrame(() => this.positionLegends());
    }

    /**
     * Sets the values from the bar `start` of each: those of newly revealed bars, and for an indicator of a higher unit
     * those of the bars of its period under way, which all show its latest value.
     * @param times of the bars shown
     */
    appendValues(values: IndicatorValues[], times: number[]): void {
        for (const value of values) {
            const rendered = this.findItem(value.id);
            for (const [lineName, series] of Object.entries(rendered?.series ?? {})) {
                const def = kindOf(rendered!.item.type).lines.find(l => l.name === lineName)!;
                const style = lineStyle(rendered!.item, def);
                const lineValues = value.lines[lineName] ?? [];
                const points = this.points.get(series) ?? [];
                const fresh = lineValues.map((v, i) => toPoint(def, style, times[value.start + i], v));
                // The chart only updates its last point: earlier ones mean setting the whole line again.
                const rewrite = value.start < points.length - 1;
                points.length = Math.min(points.length, value.start);
                points.push(...fresh);
                this.points.set(series, points);
                if (rewrite || points.length === fresh.length) {
                    series.setData(points);
                } else {
                    fresh.forEach(point => series.update(point));
                }
                if (lineValues.length) {
                    this.lastValues.set(series, lineValues.at(-1) ?? undefined);
                }
            }
            if (rendered?.signals) {
                for (const name of kindOf(rendered.item.type).markers ?? []) {
                    const signal = rendered.signals[name] ?? [];
                    signal.length = Math.min(signal.length, value.start);
                    signal.push(...value.lines[name] ?? []);
                    rendered.signals[name] = signal;
                }
            }
        }
        this.refreshMarkers();
        this.updateLegends();
    }

    /** Replaces the chart patterns, all of them at once: each bar may change them. */
    setPatterns(patterns: ChartPattern[] | null): void {
        this.patternList = patterns ?? [];
        this.patterns.setPatterns(this.patternList, this.shownPatternStyle);
        this.updateLegends();
    }

    /** Style the figures are drawn with: none while their eye hides them. */
    protected get shownPatternStyle(): PatternStyle | undefined {
        return this.patternItem?.hidden ? undefined : this.patternStyle;
    }

    /** Hides an item, or shows it again: its lines, its marks or the figures. */
    protected toggleHidden(itemId: string): void {
        const rendered = this.findItem(itemId);
        const item = rendered?.item ?? (this.patternItem?.id === itemId ? this.patternItem : undefined);
        if (!item) {
            return;
        }
        item.hidden = !item.hidden;
        Object.values(rendered?.series ?? {}).forEach(series => series.applyOptions({ visible: !item.hidden }));
        this.patterns.setPatterns(this.patternList, this.shownPatternStyle);
        this.refreshMarkers();
        this.updateLegends();
        this.callbacks.onItemHiddenChange(itemId, item.hidden);
    }

    /** Trades are filled on days: each marker goes on the bar, maybe a week or a month, that holds its day. */
    setEvents(events: TradingEvent[]): void {
        this.tradeMarkers = events.map(event => toMarker(event, this.barTimeOf(event.time)));
        this.refreshMarkers();
    }

    /** Draws the trades, and the marks of the indicators that have some. */
    protected refreshMarkers(): void {
        this.markers.setMarkers(this.tradeMarkers);
        const marks = this.panes.flatMap(p => p.items).filter(rendered => !rendered.item.hidden).flatMap(rendered => rendered.signals
            ? breakoutMarks(rendered.signals, this.bars, (rendered.item.params.sos ?? 1) !== 0, this.interval)
            : []);
        this.breakouts.setMarks(marks, this.bars);
    }

    /** Time of the last bar opened at or before a time. */
    protected barTimeOf(time: number): number {
        const logical = this.timeToLogical(time);
        const index = logical === undefined ? undefined : Math.max(0, Math.min(this.bars.length - 1, Math.floor(logical + 1e-9)));
        return index === undefined ? time : this.bars[index].time;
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

    protected formatTime(unixSeconds: number): string {
        return formatBarTime(unixSeconds, this.interval);
    }

    /** Picks up colors from the active Theia theme. */
    applyTheme(): void {
        const style = getComputedStyle(document.body);
        const color = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
        this.background = color('--theia-editor-background', '#1e1e1e');
        this.chart.applyOptions({
            layout: {
                background: { color: this.background },
                textColor: color('--theia-foreground', '#cccccc'),
                fontFamily: color('--theia-ui-font-family', 'sans-serif'),
                panes: { separatorColor: color('--theia-panel-border', '#444') }
            },
            grid: { vertLines: { visible: false }, horzLines: { visible: false } },
            rightPriceScale: { borderColor: color('--theia-panel-border', '#444') },
            timeScale: { borderColor: color('--theia-panel-border', '#444') }
        });
    }

    dispose(): void {
        this.resizeObserver.disconnect();
        this.container.removeEventListener('pointermove', this.onPointerMove);
        this.container.removeEventListener('pointerleave', this.onPointerLeave);
        this.container.removeEventListener('mousedown', this.onMouseDown, true);
        this.container.removeEventListener('mousemove', this.onMouseMove);
        this.container.removeEventListener('contextmenu', this.onContextMenu);
        this.endDrag();
        this.chart.unsubscribeCrosshairMove(this.onCrosshairMove);
        this.chart.remove();
    }

    // ---- Drawings -------------------------------------------------------------------------------

    /** Shows the drawings of the symbol; those of panes not in the layout are kept but hidden. */
    setDrawings(drawings: Drawing[]): void {
        this.cancelPending();
        this.drawings = structuredClone(drawings);
        this.select(undefined);
    }

    /** Tool used by every click in a pane until another is chosen; undefined selects and moves drawings. */
    setDrawingTool(tool: ChartTool | undefined): void {
        this.cancelPending();
        this.clearMeasure();
        // Otherwise the color picked for the new tool would go to the last drawing.
        this.select(undefined);
        this.drawingTool = tool;
        this.container.classList.toggle('candle-drawing-mode', !!tool);
    }

    /** Color of the next drawings, also given to the selected one. */
    setDrawingColor(color: string): void {
        this.drawingColor = color;
        const selected = this.drawings.find(d => d.id === this.selectedDrawingId);
        if (selected && selected.color !== color) {
            selected.color = color;
            this.refreshDrawings();
            this.saveDrawings();
        }
    }

    /** Snaps the points drawn or moved to the nearest price of the bar, or indicator value, under the mouse. */
    setMagnet(on: boolean): void {
        this.magnet = on;
    }

    /** @returns whether a drawing was selected */
    deleteSelectedDrawing(): boolean {
        const selected = this.drawings.find(d => d.id === this.selectedDrawingId);
        if (selected) {
            this.removeDrawing(selected);
        }
        return !!selected;
    }

    /** @returns whether a ruler was shown */
    clearMeasure(): boolean {
        const pane = this.measuredPane;
        pane?.drawings?.setMeasure(undefined);
        this.measuredPane = this.measuring = undefined;
        return !!pane;
    }

    protected select(drawing: Drawing | undefined): void {
        this.selectedDrawingId = drawing?.id;
        this.refreshDrawings();
        this.callbacks.onDrawingSelect(drawing);
    }

    protected removeDrawing(drawing: Drawing): void {
        this.drawings = this.drawings.filter(d => d !== drawing);
        this.select(undefined);
        this.saveDrawings();
    }

    protected saveDrawings(): void {
        this.callbacks.onDrawingsChange(structuredClone(this.drawings));
    }

    protected refreshDrawings(): void {
        for (const pane of this.panes) {
            pane.drawings?.setDrawings(this.drawings.filter(d => d.paneId === pane.paneId), this.selectedDrawingId);
        }
    }

    protected cancelPending(): void {
        if (this.pending) {
            this.drawings = this.drawings.filter(d => d !== this.pending!.drawing);
            this.pending = undefined;
            this.select(undefined);
        }
    }

    protected readonly onMouseDown = (event: MouseEvent): void => {
        if (event.button !== 0 || (event.target as HTMLElement).tagName !== 'CANVAS') {
            return;
        }
        if (this.pending) {
            // Second click of a trend line or a rectangle.
            this.finishPending();
            event.stopPropagation();
            return;
        }
        if (this.measuring) {
            // Second click of the ruler, which stays until the next click.
            this.measuring = undefined;
            event.stopPropagation();
            return;
        }
        this.clearMeasure();
        const at = this.paneAt(event);
        const primitive = at?.pane.drawings;
        if (!at || !primitive) {
            return;
        }
        const start = { x: at.x, y: at.y };
        if (this.drawingTool === 'measure' || event.shiftKey) {
            const from = this.pointAt(at.pane, at.x, at.y);
            if (!from) {
                return;
            }
            this.measuring = { pane: at.pane, from, start, dragging: true };
            this.measuredPane = at.pane;
            this.updateMeasure(event);
        } else if (this.drawingTool) {
            const point = this.pointAt(at.pane, at.x, at.y);
            if (!point) {
                return;
            }
            const drawing = newDrawing(this.drawingTool, at.pane.paneId, point, this.drawingColor);
            this.drawings.push(drawing);
            this.select(drawing);
            if (TWO_POINT_KINDS.includes(drawing.kind)) {
                this.pending = { drawing, pane: at.pane };
                this.drag = { drawing, pane: at.pane, handle: 1, start, original: [], creating: true };
            } else {
                this.drag = { drawing, pane: at.pane, handle: 0, start, original: [] };
            }
        } else {
            const hit = primitive.drawingAt(at.x, at.y);
            this.select(hit?.drawing);
            if (!hit) {
                return;
            }
            // A line through one point moves by that point, which the magnet can then snap.
            const handle = hit.handle ?? (TWO_POINT_KINDS.includes(hit.drawing.kind) ? undefined : 0);
            this.drag = { drawing: hit.drawing, pane: at.pane, handle, start, original: structuredClone(hit.drawing.points) };
        }
        event.preventDefault();
        event.stopPropagation();
        window.addEventListener('mousemove', this.onDragMove);
        window.addEventListener('mouseup', this.onDragEnd);
    };

    /** Follows the mouse with the second point of a drawing between its two clicks, and shows what can be grabbed. */
    protected readonly onMouseMove = (event: MouseEvent): void => {
        if (this.measuring) {
            this.updateMeasure(event);
            return;
        }
        if (this.drag) {
            return;
        }
        if (this.pending) {
            this.moveDrawing({ ...this.pending, handle: 1, start: { x: 0, y: 0 }, original: [] }, event);
            return;
        }
        const at = this.paneAt(event);
        const hovering = !this.drawingTool && !!at && !!at.pane.drawings?.drawingAt(at.x, at.y);
        this.container.classList.toggle('candle-drawing-hover', hovering);
    };

    protected readonly onDragMove = (event: MouseEvent): void => {
        if (this.measuring) {
            this.updateMeasure(event);
        } else if (this.drag) {
            this.moveDrawing(this.drag, event);
        }
    };

    protected readonly onDragEnd = (event: MouseEvent): void => {
        const drag = this.drag;
        this.endDrag();
        if (this.measuring?.dragging) {
            const end = this.pointIn(this.measuring.pane, event);
            this.measuring.dragging = false;
            // A simple click: the end keeps following the mouse until the next click.
            if (Math.hypot(end.x - this.measuring.start.x, end.y - this.measuring.start.y) >= 4) {
                this.measuring = undefined;
            }
            return;
        }
        if (!drag) {
            return;
        }
        if (drag.creating) {
            const end = this.pointIn(drag.pane, event);
            // A simple click: the second point keeps following the mouse until the next click.
            if (Math.hypot(end.x - drag.start.x, end.y - drag.start.y) >= 4) {
                this.finishPending();
            }
            return;
        }
        this.saveDrawings();
    };

    protected endDrag(): void {
        this.drag = undefined;
        window.removeEventListener('mousemove', this.onDragMove);
        window.removeEventListener('mouseup', this.onDragEnd);
    }

    protected finishPending(): void {
        this.pending = undefined;
        this.saveDrawings();
    }

    protected updateMeasure(event: MouseEvent): void {
        const { pane, from } = this.measuring!;
        const { x, y } = this.pointIn(pane, event);
        const to = this.pointAt(pane, x, y);
        if (to) {
            pane.drawings!.setMeasure(this.measureOf(pane, from, to));
        }
    }

    /** « +1,23 (+4,56 %) » and « 12 bougies · 17 j »; percentages only make sense for prices. */
    protected measureOf(pane: RenderedPane, from: DrawingPoint, to: DrawingPoint): Measure {
        const change = to.price - from.price;
        const sign = change >= 0 ? '+' : '';
        const precision = pane.layoutIndex === 0 ? this.pricePrecision : 2;
        let first = `${sign}${formatNumber(change, precision)}`;
        if (pane.layoutIndex === 0 && from.price) {
            first += ` (${sign}${formatNumber(change / from.price * 100, 2)} %)`;
        }
        const bars = Math.abs(Math.round((this.timeToLogical(to.time) ?? 0) - (this.timeToLogical(from.time) ?? 0)));
        const days = Math.round(Math.abs(to.time - from.time) / 86400);
        return {
            from, to, color: change >= 0 ? UP_COLOR : DOWN_COLOR,
            label: [first, `${bars} bougie${bars > 1 ? 's' : ''} · ${days} j`]
        };
    }

    protected moveDrawing(drag: DrawingDrag, event: MouseEvent): void {
        const { x, y } = this.pointIn(drag.pane, event);
        const drawing = drag.drawing;
        if (drag.handle !== undefined) {
            const point = this.pointAt(drag.pane, x, y);
            if (!point) {
                return;
            }
            const [first, second] = drawing.points;
            if (drag.handle === 2) {
                first.time = point.time;
                second.price = point.price;
            } else if (drag.handle === 3) {
                second.time = point.time;
                first.price = point.price;
            } else {
                drawing.points[drag.handle] = point;
            }
        } else {
            const primitive = drag.pane.drawings!;
            const price = primitive.priceAt(y);
            const startPrice = primitive.priceAt(drag.start.y);
            if (price === undefined || startPrice === undefined) {
                return;
            }
            const timeScale = this.chart.timeScale();
            const shift = Math.round((timeScale.coordinateToLogical(x) ?? 0) - (timeScale.coordinateToLogical(drag.start.x) ?? 0));
            drawing.points = drag.original.map(p => ({ time: this.shiftTime(p.time, shift), price: p.price + price - startPrice }));
        }
        this.refreshDrawings();
    }

    /**
     * Point under the mouse, on the nearest bar. With the magnet, its price is the bar's open, high, low or
     * close nearest to the mouse, or in an indicator pane the nearest indicator value.
     */
    protected pointAt(pane: RenderedPane, x: number, y: number): DrawingPoint | undefined {
        const primitive = pane.drawings;
        const price = primitive?.priceAt(y);
        if (!primitive || price === undefined) {
            return undefined;
        }
        const time = this.xToTime(x);
        const index = this.magnet ? this.barIndex.get(time) : undefined;
        if (index === undefined) {
            return { time, price };
        }
        const bar = this.bars[index];
        const candidates = pane.layoutIndex === 0
            ? [bar.open, bar.high, bar.low, bar.close]
            : pane.items.filter(i => !i.item.hidden).flatMap(i => Object.values(i.series)).map(s => valueOf(s.dataByIndex(index)));
        let snapped = price;
        let distance = Infinity;
        for (const candidate of candidates) {
            const candidateY = candidate === undefined ? undefined : primitive.yOf(candidate);
            if (candidateY !== undefined && Math.abs(candidateY - y) < distance) {
                snapped = candidate!;
                distance = Math.abs(candidateY - y);
            }
        }
        return { time, price: snapped };
    }

    /** Right click: leaves the tool, else deletes the drawing under the mouse. */
    protected readonly onContextMenu = (event: MouseEvent): void => {
        if (this.drawingTool || this.pending || this.measuring) {
            event.preventDefault();
            this.setDrawingTool(undefined);
            this.callbacks.onDrawingToolChange(undefined);
            return;
        }
        const at = this.paneAt(event);
        const hit = at && at.pane.drawings?.drawingAt(at.x, at.y);
        if (hit) {
            event.preventDefault();
            this.removeDrawing(hit.drawing);
        }
    };

    /** The pane under the mouse, with the mouse position in it; undefined over the price axis. */
    protected paneAt(event: MouseEvent): { pane: RenderedPane, x: number, y: number } | undefined {
        for (const pane of this.panes) {
            const { x, y } = this.pointIn(pane, event);
            const height = this.chart.panes()[pane.chartIndex]?.getHTMLElement()?.clientHeight ?? 0;
            if (y >= 0 && y < height && x >= 0 && x < this.chart.timeScale().width()) {
                return { pane, x, y };
            }
        }
        return undefined;
    }

    protected pointIn(pane: RenderedPane, event: MouseEvent): { x: number, y: number } {
        const top = this.chart.panes()[pane.chartIndex]?.getHTMLElement()?.getBoundingClientRect().top ?? 0;
        return { x: event.clientX - this.container.getBoundingClientRect().left, y: event.clientY - top };
    }

    // ---- Time coordinates ------------------------------------------------------------------------
    // Drawings keep times rather than bar indexes, which change with the interval and the history
    // loaded. Times between bars are interpolated, those beyond them extrapolated.

    protected timeToX(time: number): number | null {
        const logical = this.timeToLogical(time);
        return logical === undefined ? null : this.chart.timeScale().logicalToCoordinate(logical as Logical);
    }

    /** Time of the bar nearest to a position, or of a future bar right of the last one. */
    protected xToTime(x: number): number {
        return this.logicalToTime(Math.round(this.chart.timeScale().coordinateToLogical(x) ?? this.bars.length - 1));
    }

    protected shiftTime(time: number, bars: number): number {
        return this.logicalToTime(Math.round(this.timeToLogical(time) ?? 0) + bars);
    }

    protected timeToLogical(time: number): number | undefined {
        const bars = this.bars;
        const last = bars.length - 1;
        if (last < 0) {
            return undefined;
        }
        if (time <= bars[0].time) {
            return (time - bars[0].time) / this.barSpacing;
        }
        if (time >= bars[last].time) {
            return last + (time - bars[last].time) / this.barSpacing;
        }
        let low = 0;
        let high = last;
        while (high - low > 1) {
            const middle = (low + high) >> 1;
            if (bars[middle].time <= time) {
                low = middle;
            } else {
                high = middle;
            }
        }
        return low + (time - bars[low].time) / (bars[high].time - bars[low].time);
    }

    protected logicalToTime(index: number): number {
        const last = this.bars.length - 1;
        if (index < 0) {
            return this.bars[0].time + index * this.barSpacing;
        }
        if (index > last) {
            return this.bars[last].time + (index - last) * this.barSpacing;
        }
        return this.bars[index].time;
    }

    /** Average seconds between recent bars, for times beyond the loaded ones. */
    protected get barSpacing(): number {
        const last = this.bars.length - 1;
        const from = Math.max(0, last - SPACING_BARS);
        return last > from ? (this.bars[last].time - this.bars[from].time) / (last - from) : 86400;
    }

    // ---- Series ---------------------------------------------------------------------------------

    /**
     * @param onPriceUnits whether the item averages a line expressed in price units (MACD)
     * @param stepped whether the item is in a higher unit, whose value holds over the bars of each period
     */
    protected renderItem(item: LayoutItem, paneIndex: number, label: string, onPriceUnits: boolean, stepped: boolean): RenderedItem {
        const kind = kindOf(item.type);
        if (item.onVolume) {
            // Drawn on the volume bars' own scale.
            const style = lineStyle(item, kind.lines[0]);
            const series = this.chart.addSeries(LineSeries, {
                visible: !item.hidden,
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
        const precision = priceUnits ? this.pricePrecision : 2;
        const priceFormat = frenchFormat(precision);
        const series: Record<string, ISeriesApi<SeriesType>> = {};
        for (const def of shownLines(item)) {
            const style = lineStyle(item, def);
            series[def.name] = def.kind === 'histogram'
                ? this.chart.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false, priceFormat, visible: !item.hidden }, paneIndex)
                : this.chart.addSeries(LineSeries, {
                    visible: !item.hidden,
                    color: style.color,
                    lineWidth: clampWidth(style.width),
                    lineStyle: DASHES[style.dash],
                    lineVisible: def.kind === 'line',
                    lineType: stepped ? LineType.WithSteps : LineType.Simple,
                    pointMarkersVisible: def.kind === 'points',
                    pointMarkersRadius: def.kind === 'points' ? style.width : undefined,
                    priceLineVisible: false,
                    lastValueVisible: paneIndex > 0,
                    crosshairMarkerVisible: false,
                    priceFormat
                }, paneIndex);
        }
        return { item, label, series, precision, signals: kind.markers ? {} : undefined };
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
        this.clearMeasure();
        this.cancelPending();
        this.panes.filter(p => p.chartIndex === 0 && p.drawings).forEach(p => this.candles.detachPrimitive(p.drawings!));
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
        // Hidden while the ruler is shown, whose label it would cover.
        if (!hover?.point || !this.pointer || !bar || this.measuredPane) {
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
            element('div', 'candle-tooltip-date', this.formatTime(bar.time)),
            row('Ouverture', formatNumber(bar.open, precision)),
            row('Plus haut', formatNumber(bar.high, precision)),
            row('Plus bas', formatNumber(bar.low, precision)),
            row('Clôture', formatNumber(bar.close, precision)),
            row('Variation', change === undefined ? '—' : `${change >= 0 ? '+' : ''}${formatNumber(change, 2)} %`,
                change === undefined ? undefined : change >= 0 ? UP_COLOR : DOWN_COLOR),
            row('Volume', formatVolume(bar.volume))
        ];
        const pane = this.panes.find(p => p.chartIndex === (hover.paneIndex ?? 0));
        for (const rendered of pane?.items.filter(i => !i.item.hidden) ?? []) {
            const lines = kindOf(rendered.item.type).lines.filter(def => rendered.series[def.name]);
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

    protected createLegend(layoutIndex: number): HTMLElement {
        const legend = element('div', 'candle-pane-legend');
        const settings = element('button', 'candle-pane-settings');
        settings.title = layoutIndex === 0 ? 'Paramètres du graphique des cours' : 'Paramètres du panneau';
        settings.appendChild(element('i', 'codicon codicon-settings-gear'));
        settings.addEventListener('click', () => this.callbacks.onConfigurePane(layoutIndex));
        const values = element('span', 'candle-pane-values');
        // The legend is rebuilt as the mouse moves: one listener for the eyes of all its items.
        values.addEventListener('click', event => {
            const eye = (event.target as HTMLElement).closest<HTMLElement>('.candle-legend-eye');
            if (eye?.dataset.item) {
                this.toggleHidden(eye.dataset.item);
            }
        });
        legend.append(settings, values);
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
                if (this.patternStyle && this.patternItem) {
                    const group = legendItem(this.patternItem);
                    const count = this.patternList.length;
                    group.append(element('span', 'candle-legend-label', 'Figures', this.patternStyle.resistance.color));
                    if (!this.patternItem.hidden) {
                        group.append(element('span', 'candle-legend-value', count ? String(count) : 'aucune'));
                    }
                    values.appendChild(group);
                }
            }
            for (const rendered of pane.items) {
                const group = legendItem(rendered.item);
                const color = lineStyle(rendered.item, kindOf(rendered.item.type).lines.find(l => l.kind !== 'histogram')
                    ?? kindOf(rendered.item.type).lines[0]).color;
                group.append(element('span', 'candle-legend-label', rendered.label, color));
                if (rendered.item.hidden) {
                    values.appendChild(group);
                    continue;
                }
                for (const def of kindOf(rendered.item.type).lines.filter(l => rendered.series[l.name])) {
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
            element('span', 'candle-legend-field', this.formatTime(bar.time)),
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

/** Two decimals from 10 up (stocks, BTC), more below for forex (1.0845) and small coins. */
export function pricePrecision(price: number): number {
    return Math.abs(price) >= 10 ? 2 : Math.min(8, Math.max(2, Math.ceil(-Math.log10(Math.abs(price) || 1)) + 4));
}

/**
 * French number format for the price axis: « 1 234,56 ». The default one writes « 28.000 »,
 * which reads as twenty-eight thousand in French.
 */
function frenchFormat(precision: number): PriceFormat {
    return { type: 'custom', minMove: 10 ** -precision, formatter: (price: number) => formatNumber(price, precision) };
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

/**
 * Date of a daily or weekly bar. Yahoo stamps them at midnight on the exchange's clock, e.g.
 * 22:00 UTC the day before in Paris; shifting by 12 hours lands on the right day for any market.
 */
function barDate(unixSeconds: number): Date {
    return new Date((unixSeconds + 12 * 3600) * 1000);
}

/** « 05/01/2015 », or « janvier 2015 » for a month. */
export function formatBarTime(unixSeconds: number, interval?: string): string {
    return barDate(unixSeconds).toLocaleDateString('fr-FR', interval === '1mo'
        ? { timeZone: 'UTC', month: 'long', year: 'numeric' }
        : { timeZone: 'UTC' });
}

/** Axis labels, from the same corrected date as the bars. */
function dayTickMark(time: Time, type: TickMarkType): string | null {
    const date = barDate(time as number);
    switch (type) {
        case TickMarkType.Year: return String(date.getUTCFullYear());
        case TickMarkType.Month: return date.toLocaleDateString('fr-FR', { timeZone: 'UTC', month: 'short' });
        case TickMarkType.DayOfMonth: return String(date.getUTCDate());
        default: return null;
    }
}

/** An item of a legend, starting with the eye that hides it or shows it again. */
function legendItem(item: LayoutItem): HTMLElement {
    const group = element('span', item.hidden ? 'candle-legend-item candle-legend-hidden' : 'candle-legend-item');
    const eye = element('button', 'candle-legend-eye');
    eye.dataset.item = item.id;
    eye.title = item.hidden ? 'Afficher' : 'Masquer';
    eye.appendChild(element('i', `codicon codicon-${item.hidden ? 'eye-closed' : 'eye'}`));
    group.appendChild(eye);
    return group;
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

function toMarker(event: TradingEvent, barTime: number): SeriesMarker<Time> {
    const time = barTime as UTCTimestamp;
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
