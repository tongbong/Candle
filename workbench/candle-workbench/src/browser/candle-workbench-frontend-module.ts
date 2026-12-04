import '../../src/browser/style/index.css';

import { ContainerModule } from '@theia/core/shared/inversify';
import { CommandContribution } from '@theia/core/lib/common/command';
import { MenuContribution } from '@theia/core/lib/common/menu';
import { KeybindingContribution } from '@theia/core/lib/browser/keybinding';
import { TabBarToolbarContribution } from '@theia/core/lib/browser/shell/tab-bar-toolbar';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { WidgetFactory } from '@theia/core/lib/browser/widget-manager';
import { CandleApi } from './candle-api';
import { HttpCandleApi } from './http-candle-api';
import { CandleWorkbenchContribution } from './candle-workbench-contribution';
import { CandleChartOptions, CandleWorkbenchWidget } from './candle-workbench-widget';
import { DrawingStore } from './drawing-store';

export default new ContainerModule(bind => {
    bind(HttpCandleApi).toSelf().inSingletonScope();
    bind(CandleApi).toService(HttpCandleApi);
    bind(DrawingStore).toSelf().inSingletonScope();
    bind(WidgetFactory).toDynamicValue(ctx => ({
        id: CandleWorkbenchWidget.ID,
        // Layouts saved before charts had tabs restore without options: that chart is tab 0.
        createWidget: (options?: CandleChartOptions) => {
            const child = ctx.container.createChild();
            child.bind(CandleChartOptions).toConstantValue({ index: options?.index ?? 0 });
            child.bind(CandleWorkbenchWidget).toSelf();
            return child.get(CandleWorkbenchWidget);
        }
    })).inSingletonScope();
    bind(CandleWorkbenchContribution).toSelf().inSingletonScope();
    for (const contribution of [CommandContribution, MenuContribution, KeybindingContribution, TabBarToolbarContribution, FrontendApplicationContribution]) {
        bind(contribution).toService(CandleWorkbenchContribution);
    }
});
