import { inject, injectable } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { MenuContribution, MenuModelRegistry } from '@theia/core/lib/common/menu';
import { CommonMenus } from '@theia/core/lib/browser/common-menus';
import { KeybindingContribution, KeybindingRegistry } from '@theia/core/lib/browser/keybinding';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { TabBarToolbarContribution, TabBarToolbarRegistry } from '@theia/core/lib/browser/shell/tab-bar-toolbar';
import { WidgetManager } from '@theia/core/lib/browser/widget-manager';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { FrontendApplication } from '@theia/core/lib/browser/frontend-application';
import { Widget } from '@theia/core/lib/browser/widgets/widget';
import { CandleChartOptions, CandleWorkbenchWidget } from './candle-workbench-widget';

export const NEW_CHART_COMMAND: Command = { id: 'candle.chart.new', label: 'Nouveau graphique', iconClass: 'codicon codicon-add' };

/** Opens charts in tabs of the main area, each with its own symbol and replay. */
@injectable()
export class CandleWorkbenchContribution implements CommandContribution, MenuContribution, KeybindingContribution,
    TabBarToolbarContribution, FrontendApplicationContribution {

    @inject(WidgetManager) protected readonly widgetManager: WidgetManager;
    @inject(ApplicationShell) protected readonly shell: ApplicationShell;

    /** Opens a chart on first launch, when there is no saved layout to restore. */
    async initializeLayout(_app: FrontendApplication): Promise<void> {
        await this.openNewChart();
    }

    registerCommands(commands: CommandRegistry): void {
        commands.registerCommand(NEW_CHART_COMMAND, {
            execute: () => this.openNewChart(),
            // In the tab bar, the + only shows next to the charts.
            isVisible: (widget?: Widget) => !(widget instanceof Widget) || widget instanceof CandleWorkbenchWidget
        });
    }

    registerMenus(menus: MenuModelRegistry): void {
        menus.registerMenuAction(CommonMenus.FILE_NEW, { commandId: NEW_CHART_COMMAND.id, order: '0' });
    }

    registerKeybindings(keybindings: KeybindingRegistry): void {
        keybindings.registerKeybinding({ command: NEW_CHART_COMMAND.id, keybinding: 'ctrlcmd+t' });
    }

    registerToolbarItems(toolbar: TabBarToolbarRegistry): void {
        toolbar.registerItem({ id: NEW_CHART_COMMAND.id, command: NEW_CHART_COMMAND.id, icon: 'codicon codicon-add', tooltip: 'Nouveau graphique (Ctrl+T)' });
    }

    async openNewChart(): Promise<CandleWorkbenchWidget> {
        const charts = this.widgetManager.getWidgets(CandleWorkbenchWidget.ID) as CandleWorkbenchWidget[];
        const options: CandleChartOptions = { index: Math.max(-1, ...charts.map(c => c.index)) + 1 };
        const widget = await this.widgetManager.getOrCreateWidget<CandleWorkbenchWidget>(CandleWorkbenchWidget.ID, options);
        await this.shell.addWidget(widget, { area: 'main' });
        await this.shell.activateWidget(widget.id);
        return widget;
    }
}
