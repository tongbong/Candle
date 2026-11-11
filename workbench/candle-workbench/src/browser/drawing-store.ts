import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { Emitter } from '@theia/core/lib/common/event';
import { StorageService } from '@theia/core/lib/browser/storage-service';
import { Drawing, isDrawingList } from './drawings.mjs';

/** Lines drawn on the charts, by symbol. */
const DRAWINGS_STORAGE_KEY = 'candle.drawings';

export interface DrawingsChange {
    key: string;
    /** Chart that made the change, which already shows it. */
    source: object;
}

/**
 * Drawings of every symbol, shared by the chart tabs: a tab saving its drawings must not overwrite
 * those another tab made meanwhile, and tabs on the same symbol show the same drawings.
 */
@injectable()
export class DrawingStore {

    @inject(StorageService) protected readonly storage: StorageService;

    protected bySymbol: Record<string, Drawing[]> = {};
    protected loaded: Promise<void>;
    protected readonly onDidChangeEmitter = new Emitter<DrawingsChange>();
    readonly onDidChange = this.onDidChangeEmitter.event;

    @postConstruct()
    protected init(): void {
        this.loaded = this.storage.getData<Record<string, unknown>>(DRAWINGS_STORAGE_KEY).then(saved => {
            for (const [key, drawings] of Object.entries(saved ?? {})) {
                if (isDrawingList(drawings)) {
                    this.bySymbol[key] = drawings;
                }
            }
        });
    }

    async get(provider: string, symbol: string): Promise<Drawing[]> {
        await this.loaded;
        return this.bySymbol[drawingsKey(provider, symbol)] ?? [];
    }

    async set(provider: string, symbol: string, drawings: Drawing[], source: object): Promise<void> {
        await this.loaded;
        const key = drawingsKey(provider, symbol);
        this.bySymbol[key] = drawings;
        this.onDidChangeEmitter.fire({ key, source });
        await this.storage.setData(DRAWINGS_STORAGE_KEY, this.bySymbol);
    }
}

/** Drawings belong to a symbol, whatever the interval and the start date. */
export function drawingsKey(provider: string, symbol: string): string {
    return `${provider}:${symbol}`.toUpperCase();
}
