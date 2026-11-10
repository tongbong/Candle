import '../../src/browser/style/index.css';

import { ContainerModule } from '@theia/core/shared/inversify';
import { bindViewContribution } from '@theia/core/lib/browser/shell/view-contribution';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { WidgetFactory } from '@theia/core/lib/browser/widget-manager';
import { CandleApi } from './candle-api';
import { CandleWorkbenchContribution } from './candle-workbench-contribution';
import { CandleWorkbenchWidget } from './candle-workbench-widget';

export default new ContainerModule(bind => {
    bind(CandleApi).toSelf().inSingletonScope();
    bind(CandleWorkbenchWidget).toSelf();
    bind(WidgetFactory).toDynamicValue(ctx => ({
        id: CandleWorkbenchWidget.ID,
        createWidget: () => ctx.container.get(CandleWorkbenchWidget)
    })).inSingletonScope();
    bindViewContribution(bind, CandleWorkbenchContribution);
    bind(FrontendApplicationContribution).toService(CandleWorkbenchContribution);
});
