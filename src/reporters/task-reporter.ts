import { TaskReportGenerator } from './task-report-generator';
import { Logger } from '../loggers/logger';
import * as input from '../models/inputs/task-model';
import { TaskModel } from '../models/inputs/task-model';
import * as output from '../models/outputs/task-model';
import { MultiSensorsReporter } from './sensor/multi-sensors-reporter';
import { MultiActuatorsReporter } from './actuator/multi-actuators-reporter';
import { EventExecutor } from '../events/event-executor';
import { DefaultHookEvents } from '../models/events/event';
import { TestModel } from '../models/outputs/test-model';
import { NotificationEmitter } from '../notifications/notification-emitter';
import { Notifications } from '../notifications/notifications';

export class TaskReporter {
  public static readonly DEFAULT_TIMEOUT = 5 * 1000;
  public readonly timeout?: number;
  private readonly taskAttributes: TaskModel;
  private readonly startTime: Date;
  private reportGenerator: TaskReportGenerator;
  private multiSensorsReporter: MultiSensorsReporter;
  private multiActuatorsReporter: MultiActuatorsReporter;
  private finalization?: Promise<void>;
  private stopReason?: 'timeout' | 'interrupted';

  constructor(taskAttributes: input.TaskModel) {
    this.taskAttributes = taskAttributes;
    if (this.taskAttributes.timeout === undefined) {
      this.timeout = TaskReporter.DEFAULT_TIMEOUT;
    } else if (this.taskAttributes.timeout > 0) {
      this.timeout = this.taskAttributes.timeout;
    }
    this.reportGenerator = new TaskReportGenerator(this.taskAttributes, this.timeout);
    this.startTime = new Date();
    this.executeOnInitFunction();
    this.multiSensorsReporter = new MultiSensorsReporter(this.taskAttributes.sensors);
    this.multiActuatorsReporter = new MultiActuatorsReporter(this.taskAttributes.actuators);
  }

  public async delay(signal: AbortSignal): Promise<void> {
    const delay = this.taskAttributes.delay || 0;
    if (delay > 0 && !signal.aborted) {
      Logger.info(`Delaying task '${this.taskAttributes.name}' for ${delay}ms`);
      await new Promise<void>(resolve => {
        const done = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', done);
          resolve();
        };
        const timer = setTimeout(done, delay);
        signal.addEventListener('abort', done, { once: true });
      });
    }
  }

  public async execute(signal: AbortSignal): Promise<output.TaskModel> {
    try {
      if (!signal.aborted) {
        this.multiSensorsReporter.start();
        await this.multiSensorsReporter.mount();
      }
      if (!signal.aborted) {
        await Promise.all([this.multiSensorsReporter.receiveMessage(), this.multiActuatorsReporter.act(signal)]);
      }
    } catch (err) {
      if (!signal.aborted) {
        this.addFailure('Task error', String(err));
      }
    }
    return this.finish();
  }

  public async finish(reason?: 'timeout' | 'interrupted'): Promise<output.TaskModel> {
    if (reason && !this.stopReason) {
      this.stopReason = reason;
      if (reason === 'timeout') {
        Logger.info(`Task '${this.taskAttributes.name}' has timed out (${this.timeout}ms)`);
      } else {
        this.addFailure('Task interrupted', 'Task interrupted');
      }
    }
    this.finalization ??= this.onTaskFinish();
    await this.finalization;
    return this.reportGenerator.getReport();
  }

  private addFailure(name: string, description: string): void {
    this.reportGenerator.addTest(DefaultHookEvents.ON_FINISH, {
      valid: false,
      tests: [{ valid: false, name, description }]
    });
  }

  private async onTaskFinish(): Promise<void> {
    try {
      await this.multiSensorsReporter.unmount();
    } catch (error) {
      this.addFailure('Sensor cleanup failed', String(error));
    }
    await this.executeOnFinishFunction();
    Logger.info(`Start gathering reports`);

    this.reportGenerator.setActuatorsReport(this.multiActuatorsReporter.getReport());
    this.reportGenerator.setSensorsReport(this.multiSensorsReporter.getReport());
    this.reportGenerator.finish(this.stopReason === 'timeout');
  }

  private executeOnInitFunction(): TestModel[] {
    Logger.debug(`Executing task's 'onInit' hook function`);
    const eventExecutor = new EventExecutor(this.taskAttributes, DefaultHookEvents.ON_INIT, 'task');
    const elapsedTime = new Date().getTime() - this.startTime.getTime();
    eventExecutor.addArgument('elapsedTime', elapsedTime);
    const testModels = eventExecutor.execute();
    const hookResult = {
      valid: testModels.every(test => test.valid),
      tests: testModels,
      arguments: { elapsedTime: elapsedTime }
    };
    this.reportGenerator.addTest(DefaultHookEvents.ON_INIT, hookResult);
    NotificationEmitter.emit(Notifications.HOOK_FINISHED, {
      hookName: DefaultHookEvents.ON_INIT,
      hook: hookResult,
      task: this.taskAttributes
    });
    return testModels;
  }

  private async executeOnFinishFunction(): Promise<void> {
    this.multiSensorsReporter.onFinish();
    const onFinishEventExecutor = new EventExecutor(this.taskAttributes, DefaultHookEvents.ON_FINISH, 'task');
    const elapsedTime = new Date().getTime() - this.startTime.getTime();
    onFinishEventExecutor.addArgument('elapsedTime', elapsedTime);
    const testModels = onFinishEventExecutor.execute();
    const hookModel = {
      valid: testModels.every(test => test.valid),
      tests: testModels,
      arguments: { elapsedTime: elapsedTime }
    };
    this.reportGenerator.addTest(DefaultHookEvents.ON_FINISH, hookModel);
    NotificationEmitter.emit(Notifications.HOOK_FINISHED, {
      hookName: DefaultHookEvents.ON_FINISH,
      hook: hookModel,
      task: this.taskAttributes
    });
    this.multiActuatorsReporter.onFinish();
  }
}
