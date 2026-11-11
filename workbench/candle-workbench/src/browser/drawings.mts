import {
    IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, ISeriesPrimitiveAxisView,
    SeriesAttachedParameter, SeriesType, Time
} from 'lightweight-charts';

/** Supports and resistances, vertical marks, trend lines through two points, and zones between two corners. */
export type DrawingKind = 'horizontal' | 'vertical' | 'trend' | 'rectangle';

/** What a click on the chart does: draw, or measure a move with the ruler. */
export type ChartTool = DrawingKind | 'measure';

/** Drawings defined by two points, drawn with a press and a drag or with two clicks. */
export const TWO_POINT_KINDS: DrawingKind[] = ['trend', 'rectangle'];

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
    /**
     * One point for horizontal and vertical lines (only its price, or its time, matters); two for a trend
     * line, which extends to the right of them, and for the opposite corners of a rectangle.
     */
    points: DrawingPoint[];
    color: string;
}

export const DRAWING_COLORS = ['#f06292', '#ffd54f', '#ff9800', '#ef5350', '#81c784', '#4fc3f7', '#ba68c8', '#ffffff'];

/** A move measured with the ruler, shown until the next click. */
export interface Measure {
    from: DrawingPoint;
    to: DrawingPoint;
    /** Lines of the label. */
    label: string[];
    color: string;
}

export function newDrawing(kind: DrawingKind, paneId: string, point: DrawingPoint, color: string): Drawing {
    return {
        id: `drawing-${Math.random().toString(36).slice(2, 8)}`,
        kind,
        paneId,
        points: TWO_POINT_KINDS.includes(kind) ? [point, { ...point }] : [point],
        color
    };
}

/** Accepts saved drawings only if they still have the expected shape. */
export function isDrawingList(value: unknown): value is Drawing[] {
    return Array.isArray(value) && value.every(d => ['horizontal', 'vertical', 'trend', 'rectangle'].includes(d?.kind)
        && typeof d.paneId === 'string' && Array.isArray(d.points) && d.points.length === (TWO_POINT_KINDS.includes(d.kind) ? 2 : 1));
}

/** Part of a drawing under the mouse: a point, or the drawing itself to move it whole. */
export interface DrawingHit {
    drawing: Drawing;
    /**
     * Index of the point grabbed. For a rectangle, 2 and 3 are the other corners: the first point's time
     * with the second's price, and the reverse.
     */
    handle?: number;
}

type Segment = [number, number, number, number];

/** A drawing in pane coordinates. */
interface Shape {
    drawing: Drawing;
    segments: Segment[];
    /** Area of a rectangle, which can be grabbed anywhere. */
    area?: { left: number, top: number, right: number, bottom: number };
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
    protected shapes: Shape[] = [];
    protected axisViews: ISeriesPrimitiveAxisView[] = [];
    protected timeViews: ISeriesPrimitiveAxisView[] = [];
    protected measure?: Measure;
    protected measureBox?: { x1: number, y1: number, x2: number, y2: number };
    protected readonly views: IPrimitivePaneView[];

    /**
     * @param timeToX x coordinate of a time, also between or beyond the loaded bars
     * @param formatTime label of a vertical line on the time axis
     */
    constructor(protected readonly timeToX: (time: number) => number | null, protected readonly formatTime: (time: number) => string) {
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

    /** Vertical position of a price in the pane. */
    yOf(price: number): number | undefined {
        return this.series?.priceToCoordinate(price) ?? undefined;
    }

    /** The drawing under a point of the pane, the last drawn first. */
    drawingAt(x: number, y: number): DrawingHit | undefined {
        for (const shape of [...this.shapes].reverse()) {
            const handle = shape.handles.findIndex(h => Math.hypot(h.x - x, h.y - y) <= HIT_DISTANCE + 2);
            if (handle >= 0) {
                return { drawing: shape.drawing, handle };
            }
            const area = shape.area;
            if (shape.segments.some(s => distanceToSegment(x, y, s) <= HIT_DISTANCE)
                || (area && x >= area.left && x <= area.right && y >= area.top && y <= area.bottom)) {
                return { drawing: shape.drawing };
            }
        }
        return undefined;
    }

    updateAllViews(): void {
        const series = this.series;
        const width = this.chart?.timeScale().width() ?? 0;
        this.shapes = [];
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
            const shape = this.shapeOf(drawing, series, width);
            if (shape) {
                this.shapes.push(shape);
            }
        }
        this.axisViews = this.shapes.filter(s => s.drawing.kind === 'horizontal').map(shape => ({
            coordinate: () => shape.segments[0][1],
            text: () => series.priceFormatter().format(shape.drawing.points[0].price),
            textColor: () => '#ffffff',
            backColor: () => shape.drawing.color
        }));
        this.timeViews = this.shapes.filter(s => s.drawing.kind === 'vertical').map(shape => ({
            coordinate: () => shape.segments[0][0],
            text: () => this.formatTime(shape.drawing.points[0].time),
            textColor: () => '#ffffff',
            backColor: () => shape.drawing.color
        }));
    }

    protected shapeOf(drawing: Drawing, series: ISeriesApi<SeriesType>, width: number): Shape | undefined {
        const xs = drawing.points.map(p => this.timeToX(p.time));
        const ys = drawing.points.map(p => series.priceToCoordinate(p.price));
        switch (drawing.kind) {
            case 'horizontal':
                return ys[0] === null ? undefined : { drawing, segments: [[0, ys[0], width, ys[0]]], handles: [] };
            case 'vertical':
                // The canvas clips the line to the pane.
                return xs[0] === null ? undefined : { drawing, segments: [[xs[0], 0, xs[0], 10000]], handles: [] };
        }
        if (xs.some(x => x === null) || ys.some(y => y === null)) {
            return undefined;
        }
        const [x0, x1] = xs as number[];
        const [y0, y1] = ys as number[];
        if (drawing.kind === 'rectangle') {
            const area = { left: Math.min(x0, x1), top: Math.min(y0, y1), right: Math.max(x0, x1), bottom: Math.max(y0, y1) };
            return {
                drawing, area,
                segments: [
                    [area.left, area.top, area.right, area.top], [area.right, area.top, area.right, area.bottom],
                    [area.right, area.bottom, area.left, area.bottom], [area.left, area.bottom, area.left, area.top]
                ],
                handles: [{ x: x0, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }, { x: x1, y: y0 }]
            };
        }
        const [left, right] = x0 <= x1 ? [{ x: x0, y: y0 }, { x: x1, y: y1 }] : [{ x: x1, y: y1 }, { x: x0, y: y0 }];
        // Extended up to the right edge, where the price will meet it during the replay.
        const extend = right.x > left.x;
        const endX = extend ? Math.max(width, right.x) : right.x;
        const endY = extend ? left.y + (right.y - left.y) * (endX - left.x) / (right.x - left.x) : right.y;
        return { drawing, segments: [[left.x, left.y, endX, endY]], handles: [{ x: x0, y: y0 }, { x: x1, y: y1 }] };
    }

    paneViews(): readonly IPrimitivePaneView[] {
        return this.views;
    }

    priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
        return this.axisViews;
    }

    timeAxisViews(): readonly ISeriesPrimitiveAxisView[] {
        return this.timeViews;
    }

    protected draw(target: Parameters<IPrimitivePaneRenderer['draw']>[0]): void {
        target.useBitmapCoordinateSpace(({ context, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
            for (const shape of this.shapes) {
                const selected = shape.drawing.id === this.selectedId;
                if (shape.area) {
                    const { left, top, right, bottom } = shape.area;
                    context.fillStyle = withAlpha(shape.drawing.color, 0.15);
                    context.fillRect(left * hr, top * vr, (right - left) * hr, (bottom - top) * vr);
                }
                context.strokeStyle = shape.drawing.color;
                context.lineWidth = (selected ? 2 : 1) * hr;
                context.beginPath();
                for (const [x1, y1, x2, y2] of shape.segments) {
                    context.moveTo(x1 * hr, y1 * vr);
                    context.lineTo(x2 * hr, y2 * vr);
                }
                context.stroke();
                if (selected) {
                    context.fillStyle = shape.drawing.color;
                    for (const handle of shape.handles) {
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

function distanceToSegment(x: number, y: number, [x1, y1, x2, y2]: Segment): number {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lengthSquared = dx * dx + dy * dy;
    const t = lengthSquared ? Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / lengthSquared)) : 0;
    return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
}
