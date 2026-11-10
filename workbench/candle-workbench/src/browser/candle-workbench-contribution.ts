import { injectable } from '@theia/core/shared/inversify';
import { AbstractViewContribution } from '@theia/core/lib/browser/shell/view-contribution';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { FrontendApplication } from '@theia/core/lib/browser/frontend-application';
import { CandleWorkbenchWidget } from './candle-workbench-widget';

export const OPEN_REPLAY_COMMAND_ID = 'candle.replay.open';

@injectable()
export class CandleWorkbenchContribution extends AbstractViewContribution<CandleWorkbenchWidget> implements FrontendApplicationContribution {

    constructor() {
        super({
            widgetId: CandleWorkbenchWidget.ID,
            widgetName: CandleWorkbenchWidget.LABEL,
            defaultWidgetOptions: { area: 'main' },
            toggleCommandId: OPEN_REPLAY_COMMAND_ID
        });
    }

    /** Opens the replay on first launch, when there is no saved layout to restore. */
    async initializeLayout(_app: FrontendApplication): Promise<void> {
        await this.openView({ activate: true });
    }
}
