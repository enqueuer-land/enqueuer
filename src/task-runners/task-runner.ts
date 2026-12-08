import { Logger } from '../loggers/logger';
import { TaskReporter } from '../reporters/task-reporter';
import * as input from '../models/inputs/task-model';
import * as output from '../models/outputs/task-model';
import { JsonPlaceholderReplacer } from 'json-placeholder-replacer';
import { Store } from '../configurations/store';
import { TaskDefaultReports } from '../models-defaults/outputs/task-default-reports';
import { FileContentMapCreator } from '../configurations/file-content-map-creator';
import { IterationsEvaluator } from './iterations-evaluator';
import { ComponentParentBackupper } from '../components/component-parent-backupper';
import { ComponentImporter } from './component-importer';
import { TaskAdopter } from '../components/task-adopter';
import { NotificationEmitter } from '../notifications/notification-emitter';
import { testModelIsNotFailing } from '../models/outputs/test-model';
import { Notifications } from '../notifications/notifications';

type StopReason = 'timeout' | 'interrupted';
type ChildRun = { runner: TaskRunner; reports: Promise<output.TaskModel[]> };

export class TaskRunner {
  private task: input.TaskModel;
  private interrupted = false;
  private interruptIteration?: () => void;

  public constructor(task: input.TaskModel) {
    this.task = new TaskAdopter(task).getTask();
  }

  public async run(): Promise<output.TaskModel[]> {
    NotificationEmitter.emit(Notifications.REQUISITION_STARTED, {
      task: this.task
    });
    Logger.info(`Running task '${this.task.name}'`);
    try {
      this.importTask();
    } catch (err) {
      Logger.error(`Error importing task`);
      const report = TaskDefaultReports.createRunningError(this.task, err);
      this.emitOnFinishNotification(report);
      return [report];
    }
    this.replaceVariables();
    const evaluatedIterations: number = new IterationsEvaluator().iterations(this.task.iterations);
    if (evaluatedIterations <= 0) {
      Logger.info(`Task will be skipped duo to no iterations`);
      const report = TaskDefaultReports.createSkippedReport(this.task);
      this.emitOnFinishNotification(report);
      return [report];
    } else if (this.task.ignore) {
      Logger.info(`Task will be ignored`);
      const report = TaskDefaultReports.createIgnoredReport(this.task);
      this.emitOnFinishNotification(report);
      return [report];
    }
    return await this.iterateTask(evaluatedIterations);
  }

  private async iterateTask(iterations: number): Promise<output.TaskModel[]> {
    const reports = [];
    for (let iterationCounter = 0; iterationCounter < iterations && !this.interrupted; ++iterationCounter) {
      try {
        this.replaceVariables();
        this.task.iteration = iterationCounter;
        this.task.totalIterations = iterations;
        const iterationSuffix: string = iterations > 1 ? ` [${iterationCounter}]` : '';
        Logger.trace(`Task runner starting task reporter for '${this.task.name + iterationSuffix}'`);
        const report = await this.startTaskReporter();
        reports.push(report);
        this.emitOnFinishNotification(report);
      } catch (err) {
        reports.push(TaskDefaultReports.createRunningError(this.task, '' + err));
        Logger.error('' + err);
      }
    }
    return reports;
  }

  private importTask() {
    if (this.task.import) {
      this.task = new ComponentImporter().importTask(this.task);
    }
  }

  private interrupt(): void {
    this.interrupted = true;
    this.interruptIteration?.();
  }

  private emitOnFinishNotification(report: output.TaskModel) {
    NotificationEmitter.emit(Notifications.REQUISITION_FINISHED, {
      task: report
    });
  }

  private replaceVariables(): void {
    Logger.debug(`Evaluating variables of task '${this.task.name}'`);
    const componentParentBackupper = new ComponentParentBackupper();
    componentParentBackupper.removeParents(this.task);
    const fileMapCreator = new FileContentMapCreator(this.task);
    const fileReplaced = new JsonPlaceholderReplacer({ defaultValueSeparator: '->' })
      .addVariableMap(fileMapCreator.getMap())
      .replace(this.task);
    this.task = new JsonPlaceholderReplacer({ defaultValueSeparator: '->' })
      .addVariableMap(Store.getData())
      .replace(fileReplaced) as input.TaskModel;
    componentParentBackupper.putParentsBack(this.task);
  }

  private async startTaskReporter(): Promise<output.TaskModel> {
    const reporter = new TaskReporter(this.task);
    const cancellation = new AbortController();
    const signal = cancellation.signal;
    const children: ChildRun[] = [];
    let resolveStopped!: (report: Promise<output.TaskModel>) => void;
    const stopped = new Promise<output.TaskModel>(resolve => {
      resolveStopped = resolve;
    });
    const stop = (reason: StopReason) => {
      if (signal.aborted) {
        return;
      }
      cancellation.abort();
      children.forEach(child => child.runner.interrupt());
      resolveStopped(this.finishStoppedIteration(reporter, reason, children));
    };
    this.interruptIteration = () => stop('interrupted');
    const deadline = reporter.timeout === undefined ? undefined : setTimeout(() => stop('timeout'), reporter.timeout);
    let report: output.TaskModel;
    try {
      report = await Promise.race([this.happyPath(reporter, signal, children, stopped), stopped]);
    } catch (error) {
      stop('interrupted');
      await stopped;
      throw error;
    } finally {
      clearTimeout(deadline);
      this.interruptIteration = undefined;
    }

    const iterationCounter: string = +report.totalIterations! > 1 ? ` [${report.iteration}]` : '';
    Logger.info(
      `Task '${report.name + iterationCounter}' is over (status: ${report.valid ? 'OK' : 'Errored'}) - ${report.time ? report.time.totalTime : 0}ms`
    );
    Logger.trace(`Store keys: ${Object.keys(Store.getData()).join('; ')}`);

    return report;
  }

  private async finishStoppedIteration(
    reporter: TaskReporter,
    reason: StopReason,
    children: ChildRun[]
  ): Promise<output.TaskModel> {
    const [report, childResults] = await Promise.all([
      reporter.finish(reason),
      Promise.all(children.map(child => child.reports.catch(() => [])))
    ]);
    report.tasks = [];
    childResults.forEach(childReports => report.tasks!.push(...childReports));
    return report;
  }

  private async happyPath(
    reporter: TaskReporter,
    signal: AbortSignal,
    children: ChildRun[],
    stopped: Promise<output.TaskModel>
  ): Promise<output.TaskModel> {
    await reporter.delay(signal);
    if (signal.aborted) {
      return stopped;
    }
    Logger.debug(`Handling tasks children of '${this.task.name}'`);
    const childrenReport = await this.executeChildren(signal, children);
    if (signal.aborted) {
      return stopped;
    }
    const report = await reporter.execute(signal);
    if (signal.aborted) {
      return stopped;
    }
    report.tasks = childrenReport;
    report.valid =
      report.valid &&
      report.tasks.every(task => testModelIsNotFailing(task)) &&
      Object.keys(report.hooks || {}).every((key: string) => (report.hooks ? report.hooks[key].valid : true));
    Logger.debug(`Task ${this.task.name} didn't time out`);
    return report;
  }

  private async executeChildren(signal: AbortSignal, children: ChildRun[]): Promise<output.TaskModel[]> {
    if (this.task.parallel) {
      const models = await Promise.all(this.task.tasks.map((child, index) => this.executeChild(child, index, children)));
      return models.reduce((acc, child) => acc.concat(child), []);
    } else {
      let childrenReport: output.TaskModel[] = [];
      let index = 0;
      for (const child of this.task.tasks) {
        if (signal.aborted) {
          break;
        }
        childrenReport = childrenReport.concat(await this.executeChild(child, index, children));
        ++index;
      }
      return childrenReport;
    }
  }

  private async executeChild(child: input.TaskModel, index: number, children: ChildRun[]): Promise<output.TaskModel[]> {
    child.parent = this.task;
    const childRunner = new TaskRunner(child);
    const reports = childRunner.run();
    children.push({ runner: childRunner, reports });
    const taskModels = await reports;
    this.task.tasks[index] = childRunner.task;
    return taskModels;
  }
}
