import {
    IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, SeriesAttachedParameter, SeriesType, Time
} from 'lightweight-charts';
import { ChartPattern, ChartPatternKind, PatternPoint, PatternSegment } from './candle-api.js';
import { LineDash, LineStyle } from './indicators.js';

export const PATTERN_LABELS: Record<ChartPatternKind, string> = {
    descendingLine: 'Oblique descendante',
    rectangle: 'Rectangle',
    ascendingTriangle: 'Triangle ascendant',
    descendingTriangle: 'Triangle descendant',
    symmetricalTriangle: 'Triangle symétrique',
    descendingChannel: 'Canal descendant',
    fallingWedge: 'Biseau descendant',
    broadening: 'Élargissement'
};

export interface PatternStyle {
    resistance: LineStyle;
    support: LineStyle;
    /** Colors of the breakout and of the failure. */
    up: string;
    down: string;
}

const PULLBACK_COLOR = '#ffd54f';

const DASH_PATTERNS: Record<LineDash, number[]> = {
    solid: [],
    dotted: [1, 2],
    dashed: [4, 4],
    largeDashed: [8, 6],
    sparseDotted: [1, 5]
};

type XY = { x: number, y: number };

/** A figure in pane coordinates; points off the pane's scale are left out. */
interface Shape {
    pattern: ChartPattern;
    resistance?: [XY, XY];
    support?: [XY, XY];
    extension?: [XY, XY];
    highs: XY[];
    lows: XY[];
    breakout?: XY;
    pullbacks: XY[];
    failure?: XY;
}

/**
 * Draws the chart patterns found by the server on the price pane: the line of highs and the support with their
 * contacts and the area between them, then after the breakout the line carried on, the pullbacks and the failure.
 * A figure still forming has its line of highs projected to the right, where the price would break it.
 */
export class PatternsPrimitive implements ISeriesPrimitive<Time> {

    protected patterns: ChartPattern[] = [];
    protected style?: PatternStyle;
    protected chart?: IChartApi;
    protected series?: ISeriesApi<SeriesType>;
    protected requestUpdate?: () => void;
    protected shapes: Shape[] = [];
    protected readonly views: IPrimitivePaneView[];

    /** @param timeToX x coordinate of a bar's time */
    constructor(protected readonly timeToX: (time: number) => number | null) {
        const renderer: IPrimitivePaneRenderer = { draw: target => this.draw(target) };
        this.views = [{ renderer: () => renderer }];
    }

    attached({ chart, series, requestUpdate }: SeriesAttachedParameter<Time>): void {
        this.chart = chart;
        this.series = series;
        this.requestUpdate = requestUpdate;
        this.updateAllViews();
    }

    detached(): void {
        this.chart = this.series = this.requestUpdate = undefined;
    }

    /** @param style undefined hides the figures */
    setPatterns(patterns: ChartPattern[], style: PatternStyle | undefined): void {
        this.patterns = patterns;
        this.style = style;
        this.updateAllViews();
        this.requestUpdate?.();
    }

    paneViews(): readonly IPrimitivePaneView[] {
        return this.views;
    }

    updateAllViews(): void {
        const series = this.series;
        this.shapes = series && this.style ? this.patterns.map(p => this.shapeOf(p, series)) : [];
    }

    protected shapeOf(pattern: ChartPattern, series: ISeriesApi<SeriesType>): Shape {
        const at = (point: PatternPoint): XY | undefined => {
            const x = this.timeToX(point.time);
            const y = series.priceToCoordinate(point.price);
            return x === null || y === null ? undefined : { x, y };
        };
        const segment = (s: PatternSegment | null): [XY, XY] | undefined => {
            const start = s && at(s.start);
            const end = s && at(s.end);
            return start && end ? [start, end] : undefined;
        };
        const points = (list: PatternPoint[]) => list.map(at).filter((p): p is XY => !!p);
        return {
            pattern,
            resistance: segment(pattern.resistance),
            support: segment(pattern.support),
            extension: segment(pattern.extension),
            highs: points(pattern.resistanceContacts),
            lows: points(pattern.supportContacts),
            breakout: pattern.breakout ? at(pattern.breakout) : undefined,
            pullbacks: points(pattern.pullbacks),
            failure: pattern.failure ? at(pattern.failure) : undefined
        };
    }

    protected draw(target: Parameters<IPrimitivePaneRenderer['draw']>[0]): void {
        const style = this.style;
        if (!style) {
            return;
        }
        const width = this.chart?.timeScale().width() ?? 0;
        target.useMediaCoordinateSpace(({ context }) => {
            for (const shape of this.shapes) {
                this.drawShape(context, shape, style, width);
            }
        });
    }

    protected drawShape(context: CanvasRenderingContext2D, shape: Shape, style: PatternStyle, width: number): void {
        const { resistance, support } = shape;
        if (resistance && support) {
            // Between the lines where both exist: the support may start well before the first high.
            const left = Math.max(resistance[0].x, support[0].x);
            context.fillStyle = withAlpha(style.resistance.color, 0.08);
            context.beginPath();
            context.moveTo(left, yAt(resistance, left));
            context.lineTo(resistance[1].x, resistance[1].y);
            context.lineTo(support[1].x, support[1].y);
            context.lineTo(left, yAt(support, left));
            context.closePath();
            context.fill();
        }
        if (resistance) {
            stroke(context, resistance, style.resistance);
            if (shape.pattern.isForming) {
                // Where the price would break the line, up to the right edge.
                stroke(context, extend(resistance, width), { ...style.resistance, width: 1, dash: 'dotted' });
            }
        }
        if (shape.extension) {
            stroke(context, shape.extension, { ...style.resistance, width: 1, dash: 'dashed' });
        }
        if (support) {
            stroke(context, support, style.support);
        }
        shape.highs.forEach(p => dot(context, p, 3, style.resistance.color));
        shape.lows.forEach(p => dot(context, p, 3, style.support.color));
        shape.pullbacks.forEach(p => ring(context, p, 5, PULLBACK_COLOR));
        if (shape.breakout) {
            triangle(context, shape.breakout, style.up);
        }
        if (shape.failure) {
            cross(context, shape.failure, style.down);
        }
        if (resistance) {
            const label = PATTERN_LABELS[shape.pattern.kind] + (shape.pattern.isForming ? ' (en formation)' : '');
            context.font = '11px sans-serif';
            context.fillStyle = style.resistance.color;
            context.textBaseline = 'bottom';
            context.fillText(label, resistance[0].x, resistance[0].y - 8);
        }
    }
}

function stroke(context: CanvasRenderingContext2D, [from, to]: [XY, XY], style: LineStyle): void {
    context.strokeStyle = style.color;
    context.lineWidth = style.width;
    context.setLineDash(DASH_PATTERNS[style.dash] ?? []);
    context.beginPath();
    context.moveTo(from.x, from.y);
    context.lineTo(to.x, to.y);
    context.stroke();
    context.setLineDash([]);
}

function yAt([from, to]: [XY, XY], x: number): number {
    return to.x === from.x ? from.y : from.y + (to.y - from.y) * (x - from.x) / (to.x - from.x);
}

/** The segment from its end to the right edge, along the same slope. */
function extend([from, to]: [XY, XY], width: number): [XY, XY] {
    if (to.x >= width || to.x <= from.x) {
        return [to, to];
    }
    return [to, { x: width, y: to.y + (to.y - from.y) * (width - to.x) / (to.x - from.x) }];
}

function dot(context: CanvasRenderingContext2D, { x, y }: XY, radius: number, color: string): void {
    context.fillStyle = color;
    context.beginPath();
    context.arc(x, y, radius, 0, 2 * Math.PI);
    context.fill();
}

function ring(context: CanvasRenderingContext2D, { x, y }: XY, radius: number, color: string): void {
    context.strokeStyle = color;
    context.lineWidth = 1.5;
    context.beginPath();
    context.arc(x, y, radius, 0, 2 * Math.PI);
    context.stroke();
}

/** Points up, under the breakout close. */
function triangle(context: CanvasRenderingContext2D, { x, y }: XY, color: string): void {
    context.fillStyle = color;
    context.beginPath();
    context.moveTo(x, y + 4);
    context.lineTo(x - 6, y + 14);
    context.lineTo(x + 6, y + 14);
    context.closePath();
    context.fill();
}

function cross(context: CanvasRenderingContext2D, { x, y }: XY, color: string): void {
    context.strokeStyle = color;
    context.lineWidth = 2;
    context.beginPath();
    context.moveTo(x - 5, y - 5);
    context.lineTo(x + 5, y + 5);
    context.moveTo(x + 5, y - 5);
    context.lineTo(x - 5, y + 5);
    context.stroke();
}

function withAlpha(hex: string, alpha: number): string {
    const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
    return match ? `rgba(${parseInt(match[1], 16)}, ${parseInt(match[2], 16)}, ${parseInt(match[3], 16)}, ${alpha})` : hex;
}
