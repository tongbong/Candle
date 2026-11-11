import {
    IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, ISeriesPrimitiveAxisView,
    SeriesAttachedParameter, SeriesType, Time
} from 'lightweight-charts';

/** A horizontal line (support, resistance) or a trend line through two points. */
export type DrawingKind = 'horizontal' | 'trend';

/** What the next click on the chart does: start a line, or measure a move with the ruler. */
export type ChartTool = DrawingKind | 'measure';

export interface DrawingPoint {
    /** Time of the bar the point is on, which keeps it in place across intervals and sessions. */
    time: number;
    price: number;
}

export interface Drawing {
    id: string;
    kind: DrawingKind;
    /** Id of the layout pane the drawing is on. */
    paneId: string;
    /** One point for a horizontal line; two for a trend line, which extends to the right of them. */
    points: DrawingPoint[];
    color: string;
}

export const DRAWING_COLOR = '#f06292';

/** A move measured with the ruler, shown until the next click. */
export interface Measure {
    from: DrawingPoint;
    to: DrawingPoint;
    /** Lines of the label. */
    label: string[];
    color: string;
}

export function newDrawing(kind: DrawingKind, paneId: string, point: DrawingPoint): Drawing {
    return {
        id: `drawing-${Math.random().toString(36).slice(2, 8)}`,
        kind,
        paneId,
        points: kind === 'trend' ? [point, { ...point }] : [point],
        color: DRAWING_COLOR
    };
}

/** Accepts saved drawings only if they still have the expected shape. */
export function isDrawingList(value: unknown): value is Drawing[] {
    return Array.isArray(value) && value.every(d => (d?.kind === 'horizontal' || d?.kind === 'trend')
        && typeof d.paneId === 'string' && Array.isArray(d.points) && d.points.length === (d.kind === 'trend' ? 2 : 1));
}

/** Point of a drawing under the mouse: a trend line's end, or the line itself to move it whole. */
export interface DrawingHit {
    drawing: Drawing;
    /** Index of the point grabbed, if any. */
    handle?: number;
}

/** A drawing in pane coordinates, from (x1, y1) to (x2, y2), with its defining points. */
interface ScreenLine {
    drawing: Drawing;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    handles: { x: number, y: number }[];
}

/** Pixels within which the mouse grabs a line or a handle. */
const HIT_DISTANCE = 6;
const HANDLE_RADIUS = 4;

/** Draws the lines of one pane, attached to a series of that pane for its price scale. */
export class DrawingsPrimitive implements ISeriesPrimitive<Time> {

    protected drawings: Drawing[] = [];
    protected selectedId?: string;
    protected chart?: IChartApi;
    protected series?: ISeriesApi<SeriesType>;
    protected requestUpdate?: () => void;
    protected lines: ScreenLine[] = [];
    protected axisViews: ISeriesPrimitiveAxisView[] = [];
    protected measure?: Measure;
    protected measureBox?: { x1: number, y1: number, x2: number, y2: number };
    protected readonly views: IPrimitivePaneView[];

    /** @param timeToX x coordinate of a time, also between or beyond the loaded bars */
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

    setDrawings(drawings: Drawing[], selectedId: string | undefined): void {
        this.drawings = drawings;
        this.selectedId = selectedId;
        this.updateAllViews();
        this.requestUpdate?.();
    }

    setMeasure(measure: Measure | undefined): void {
        this.measure = measure;
        this.updateAllViews();
        this.requestUpdate?.();
    }

    /** Price at a vertical position of the pane. */
    priceAt(y: number): number | undefined {
        return this.series?.coordinateToPrice(y) ?? undefined;
    }

    /** The drawing under a point of the pane, the last drawn first. */
    drawingAt(x: number, y: number): DrawingHit | undefined {
        for (const line of [...this.lines].reverse()) {
            const handle = line.handles.findIndex(h => Math.hypot(h.x - x, h.y - y) <= HIT_DISTANCE + 2);
            if (handle >= 0 && line.drawing.kind === 'trend') {
                return { drawing: line.drawing, handle };
            }
            if (distanceToSegment(x, y, line) <= HIT_DISTANCE) {
                return { drawing: line.drawing };
            }
        }
        return undefined;
    }

    updateAllViews(): void {
        const series = this.series;
        const width = this.chart?.timeScale().width() ?? 0;
        this.lines = [];
        this.measureBox = undefined;
        if (!series) {
            return;
        }
        if (this.measure) {
            const x1 = this.timeToX(this.measure.from.time);
            const x2 = this.timeToX(this.measure.to.time);
            const y1 = series.priceToCoordinate(this.measure.from.price);
            const y2 = series.priceToCoordinate(this.measure.to.price);
            if (x1 !== null && x2 !== null && y1 !== null && y2 !== null) {
                this.measureBox = { x1, y1, x2, y2 };
            }
        }
        for (const drawing of this.drawings) {
            const points = drawing.points.map(p => ({ x: this.timeToX(p.time), y: series.priceToCoordinate(p.price) }));
            if (points.some(p => p.y === null) || (drawing.kind === 'trend' && points.some(p => p.x === null))) {
                continue;
            }
            const handles = points.map(p => ({ x: p.x ?? 0, y: p.y! }));
            if (drawing.kind === 'horizontal') {
                this.lines.push({ drawing, x1: 0, y1: handles[0].y, x2: width, y2: handles[0].y, handles: [] });
                continue;
            }
            const [left, right] = handles[0].x <= handles[1].x ? handles : [handles[1], handles[0]];
            // Extended up to the right edge, where the price will meet it during the replay.
            const extend = right.x > left.x;
            const x2 = extend ? Math.max(width, right.x) : right.x;
            const y2 = extend ? left.y + (right.y - left.y) * (x2 - left.x) / (right.x - left.x) : right.y;
            this.lines.push({ drawing, x1: left.x, y1: left.y, x2, y2, handles });
        }
        this.axisViews = this.lines.filter(l => l.drawing.kind === 'horizontal').map(line => ({
            coordinate: () => line.y1,
            text: () => series.priceFormatter().format(line.drawing.points[0].price),
            textColor: () => '#ffffff',
            backColor: () => line.drawing.color
        }));
    }

    paneViews(): readonly IPrimitivePaneView[] {
        return this.views;
    }

    priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
        return this.axisViews;
    }

    protected draw(target: Parameters<IPrimitivePaneRenderer['draw']>[0]): void {
        target.useBitmapCoordinateSpace(({ context, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
            for (const line of this.lines) {
                const selected = line.drawing.id === this.selectedId;
                context.strokeStyle = line.drawing.color;
                context.lineWidth = (selected ? 2 : 1) * hr;
                context.beginPath();
                context.moveTo(line.x1 * hr, line.y1 * vr);
                context.lineTo(line.x2 * hr, line.y2 * vr);
                context.stroke();
                if (selected) {
                    context.fillStyle = line.drawing.color;
                    for (const handle of line.handles) {
                        context.beginPath();
                        context.arc(handle.x * hr, handle.y * vr, HANDLE_RADIUS * hr, 0, 2 * Math.PI);
                        context.fill();
                    }
                }
            }
        });
        target.useMediaCoordinateSpace(({ context, mediaSize }) => this.drawMeasure(context, mediaSize.height));
    }

    /** Shaded box between the two points, an arrow from the first to the second, and the label. */
    protected drawMeasure(context: CanvasRenderingContext2D, height: number): void {
        const box = this.measureBox;
        const measure = this.measure;
        if (!box || !measure) {
            return;
        }
        const left = Math.min(box.x1, box.x2);
        const top = Math.min(box.y1, box.y2);
        const width = Math.abs(box.x2 - box.x1);
        const boxHeight = Math.abs(box.y2 - box.y1);
        context.fillStyle = withAlpha(measure.color, 0.15);
        context.fillRect(left, top, width, boxHeight);
        context.strokeStyle = measure.color;
        context.lineWidth = 1;
        context.beginPath();
        context.moveTo(box.x1, box.y1);
        context.lineTo(box.x2, box.y2);
        context.stroke();
        const angle = Math.atan2(box.y2 - box.y1, box.x2 - box.x1);
        context.beginPath();
        for (const side of [-1, 1]) {
            context.moveTo(box.x2, box.y2);
            context.lineTo(box.x2 - 8 * Math.cos(angle + side * 0.4), box.y2 - 8 * Math.sin(angle + side * 0.4));
        }
        context.stroke();

        context.font = '12px sans-serif';
        const lineHeight = 16;
        const padding = 6;
        const labelWidth = Math.max(...measure.label.map(l => context.measureText(l).width)) + 2 * padding;
        const labelHeight = measure.label.length * lineHeight + padding;
        // Beyond the end of the move: above a rise, below a fall, kept inside the pane.
        const up = box.y2 <= box.y1;
        const wanted = up ? top - labelHeight - 6 : top + boxHeight + 6;
        const labelTop = Math.min(Math.max(0, wanted), height - labelHeight);
        const labelLeft = Math.max(0, left + width / 2 - labelWidth / 2);
        context.fillStyle = withAlpha(measure.color, 0.9);
        context.fillRect(labelLeft, labelTop, labelWidth, labelHeight);
        context.fillStyle = '#ffffff';
        context.textBaseline = 'top';
        measure.label.forEach((line, i) => context.fillText(line, labelLeft + padding, labelTop + padding / 2 + 2 + i * lineHeight));
    }
}

function withAlpha(hex: string, alpha: number): string {
    const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
    return match ? `rgba(${parseInt(match[1], 16)}, ${parseInt(match[2], 16)}, ${parseInt(match[3], 16)}, ${alpha})` : hex;
}

function distanceToSegment(x: number, y: number, { x1, y1, x2, y2 }: ScreenLine): number {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lengthSquared = dx * dx + dy * dy;
    const t = lengthSquared ? Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / lengthSquared)) : 0;
    return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
}
