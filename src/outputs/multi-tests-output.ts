import { Logger } from '../loggers/logger';
import { TaskModel } from '../models/outputs/task-model';
import { ActuatorModel } from '../models/inputs/actuator-model';
import { Actuator } from '../actuators/actuator';
import { ReportFormatter } from './formatters/report-formatter';
import { DynamicModulesManager } from '../plugins/dynamic-modules-manager';

export class MultiTestsOutput {
  private outputs: Actuator[] = [];

  public constructor(outputs: ActuatorModel[]) {
    (outputs || []).forEach((output: ActuatorModel) => {
      Logger.debug(`Instantiating output '${output.type}' and format '${output.format}'`);
      const actuator = DynamicModulesManager.getInstance().getProtocolManager().createActuator(output);
      actuator.formatter = DynamicModulesManager.getInstance()
        .getReportFormatterManager()
        .createReportFormatter(output.format);
      actuator.format = output.format;
      this.outputs.push(actuator);
    });
  }

  public async publishReport(report: TaskModel) {
    const results = await Promise.all(
      this.outputs.map(async actuator => {
        try {
          const formatter = actuator.formatter as ReportFormatter;
          Logger.trace(`Formatting as ${actuator.format}`);
          actuator.payload = formatter.format(report);
          await actuator.act();
          return [];
        } catch (error) {
          return [error];
        }
      })
    );
    const errors = results.reduce((all, failed) => all.concat(failed), []);
    if (errors.length > 0) {
      throw Object.assign(new Error(`Failed to publish report '${report.name}'`), { causes: errors });
    }
  }
}
