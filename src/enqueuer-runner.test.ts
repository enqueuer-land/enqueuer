import { EnqueuerRunner } from './enqueuer-runner';
import { Configuration } from './configurations/configuration';
import { TaskFilePatternParser } from './task-runners/task-file-pattern-parser';
import { TaskRunner } from './task-runners/task-runner';
import { SummaryTestOutput } from './outputs/summary-test-output';
import { MultiTestsOutput } from './outputs/multi-tests-output';
import { NotificationEmitter } from './notifications/notification-emitter';
import { Logger } from './loggers/logger';
import { LogLevel } from './loggers/log-level';
import { Notifications } from './notifications/notifications';

jest.mock('./outputs/summary-test-output');
jest.mock('./configurations/configuration');
jest.mock('./task-runners/task-file-pattern-parser');
jest.mock('./task-runners/task-runner');

jest.mock('./loggers/logger');

const loggerLevel = 'enqueuer-starter-level';

describe('EnqueuerRunner', () => {
  let configurationMethodsMock: any;
  let parsedTasks = [{ name: 'I am fake' }];
  let taskRunnerMethods = {
    run: jest.fn(async () => {
      const report = {
        name: 'mocked report',
        valid: true,
        hooks: {}
      };
      NotificationEmitter.emit(Notifications.REQUISITION_FINISHED, {
        task: report
      });
      return [report];
    })
  };

  let taskRunnerMock = jest.fn(() => taskRunnerMethods);

  let parallel = true;
  beforeEach(() => {
    configurationMethodsMock = {
      isParallel: jest.fn(() => parallel),
      getOutputs: jest.fn(),
      getFiles: jest.fn(() => ['src/*.ts', 'not-matching-pattern', true]),
      getMaxReportLevelPrint: () => true,
      getShowPassingTests: () => 2,
      getLogLevel: jest.fn(() => loggerLevel)
    };
    // @ts-ignore
    Configuration.getInstance.mockImplementation(() => configurationMethodsMock);

    // @ts-ignore
    TaskFilePatternParser.mockImplementationOnce(() => {
      return {
        parse: () => parsedTasks,
        getFilesErrors: () => []
      };
    });

    // @ts-ignore
    TaskRunner.mockImplementationOnce(taskRunnerMock);
    taskRunnerMethods.run.mockClear();
    taskRunnerMock.mockClear();
  });

  it('Should set logger level', () => {
    const loggerLevelMock = jest.fn();
    // @ts-ignore
    Logger.setLoggerLevel.mockImplementation(loggerLevelMock);

    const runner = new EnqueuerRunner().execute();

    expect(loggerLevelMock).toHaveBeenNthCalledWith(1, LogLevel.INFO);
    expect(loggerLevelMock).toHaveBeenNthCalledWith(2, LogLevel.WARN);
  });

  it('should call configuration methods once', async () => {
    await new EnqueuerRunner().execute();

    expect(configurationMethodsMock.isParallel).toHaveBeenCalledTimes(1);
    expect(configurationMethodsMock.getFiles).toHaveBeenCalledTimes(1);
    expect(configurationMethodsMock.getOutputs).toHaveBeenCalledTimes(1);
    expect(configurationMethodsMock.getLogLevel).toHaveBeenCalledTimes(1);
  });

  it('should call Summary', async () => {
    const printMock = jest.fn();
    // @ts-ignore
    SummaryTestOutput.mockImplementationOnce(() => ({
      print: printMock
    }));

    await new EnqueuerRunner().execute();
    expect(SummaryTestOutput).toHaveBeenCalledWith(
      {
        hooks: {
          onParsed: { tests: [], valid: true }
        },
        name: 'mocked report',
        valid: true
      },
      {
        maxLevel: true,
        showPassingTests: 2,
        printChildren: true
      }
    );
    expect(printMock).toHaveBeenCalledTimes(1);
  });

  it('should log Summary error', () => {
    // @ts-ignore
    SummaryTestOutput.mockImplementationOnce(() => {
      throw 'error';
    });

    expect(async () => await new EnqueuerRunner().execute()).not.toThrowError();
  });

  it.each([false, true])('awaits reports in order when the first output fails: %s', async firstFails => {
    const reports = [
      { name: 'first', valid: true, hooks: {} },
      { name: 'second', valid: true, hooks: {} }
    ];
    taskRunnerMethods.run.mockResolvedValueOnce(reports);
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const firstOutput = new Promise<void>(resolve => {
      releaseFirst = resolve;
    });
    const secondOutput = new Promise<void>(resolve => {
      releaseSecond = resolve;
    });
    const outputError = new Error('first report output failed');
    const publish = jest
      .spyOn(MultiTestsOutput.prototype, 'publishReport')
      .mockImplementationOnce(async () => {
        await firstOutput;
        if (firstFails) {
          throw outputError;
        }
      })
      .mockReturnValueOnce(secondOutput);
    const complete = jest.fn();
    const fail = jest.fn();
    try {
      const execution = new EnqueuerRunner().execute().then(complete, fail);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(publish).toHaveBeenCalledTimes(1);
      expect(publish).toHaveBeenNthCalledWith(1, reports[0]);
      expect(complete).not.toHaveBeenCalled();
      expect(fail).not.toHaveBeenCalled();

      releaseFirst();
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(publish).toHaveBeenCalledTimes(2);
      expect(publish).toHaveBeenNthCalledWith(2, reports[1]);
      expect(complete).not.toHaveBeenCalled();
      expect(fail).not.toHaveBeenCalled();

      releaseSecond();
      await execution;
      if (firstFails) {
        expect(fail).toHaveBeenCalledWith(expect.objectContaining({ causes: [outputError] }));
      } else {
        expect(complete).toHaveBeenCalledWith(reports);
      }
    } finally {
      releaseFirst();
      releaseSecond();
      publish.mockRestore();
    }
  });
});
