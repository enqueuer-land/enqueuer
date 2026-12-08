import { MultiTestsOutput } from './multi-tests-output';
import { SummaryTestOutput } from './summary-test-output';
import { ProtocolManager } from '../plugins/protocol-manager';
import { ReportFormatterManager } from '../plugins/report-formatter-manager';
import { DynamicModulesManager } from '../plugins/dynamic-modules-manager';
import { TaskModel } from '../models/outputs/task-model';

jest.mock('../plugins/dynamic-modules-manager');
// @ts-ignore
DynamicModulesManager.getInstance.mockImplementation(() => {
  return {
    getProtocolManager: () => new ProtocolManager(),
    getReportFormatterManager: () => new ReportFormatterManager()
  };
});

jest.mock('../plugins/report-formatter-manager');
jest.mock('../plugins/protocol-manager');
jest.mock('./summary-test-output');

const print = jest.fn();
let constructorSummary = jest.fn(() => {
  return {
    print: print
  };
});
// @ts-ignore
SummaryTestOutput.mockImplementation(constructorSummary);

const actMock = jest.fn();
let format = jest.fn();
const create = jest.fn(() => {
  return {
    format: format
  };
});

const createActuatorMock = jest.fn(() => {
  return {
    act: actMock
  };
});
// @ts-ignore
ProtocolManager.mockImplementation(() => {
  return {
    createActuator: createActuatorMock
  };
});
const formatMock = jest.fn();
const createReportFormatterMock = jest.fn(() => {
  return {
    format: formatMock
  };
});
// @ts-ignore
ReportFormatterManager.mockImplementation(() => {
  return {
    createReportFormatter: createReportFormatterMock
  };
});

describe('MultiTestsOutput', () => {
  beforeEach(() => {
    print.mockClear();
    constructorSummary.mockClear();
    // @ts-ignore
    SummaryTestOutput.mockClear();
    actMock.mockClear();
    format.mockClear();
    create.mockClear();
    createActuatorMock.mockClear();
  });

  it('Should create an output and a createFunction', () => {
    const output = { type: 'output', format: 'createFunction' };
    // @ts-ignore
    const multiTestsOutput = new MultiTestsOutput([output]);

    expect(createActuatorMock).toHaveBeenCalledWith(output);
  });

  it('Should format before printing', async () => {
    const report = {};
    const output = { type: 'output', format: 'createFunction' };
    // @ts-ignore
    await new MultiTestsOutput([output]).publishReport(report);

    expect(actMock).toHaveBeenCalledWith();
  });

  it('waits for the other outputs before surfacing formatter and actuator failures', async () => {
    const formatterError = new Error('unable to format');
    const actuatorError = new Error('unable to deliver');
    let releasePendingOutput!: () => void;
    const pendingOutput = new Promise<void>(resolve => {
      releasePendingOutput = resolve;
    });
    formatMock.mockImplementationOnce(() => {
      throw formatterError;
    });
    actMock.mockRejectedValueOnce(actuatorError).mockReturnValueOnce(pendingOutput);
    const outputs = new MultiTestsOutput([
      { name: 'formatter failure', type: 'output', format: 'json' },
      { name: 'actuator failure', type: 'output', format: 'json' },
      { name: 'pending output', type: 'output', format: 'json' }
    ]);
    const report = { name: 'report' } as TaskModel;
    const complete = jest.fn();
    const fail = jest.fn();
    try {
      const publication = outputs.publishReport(report).then(complete, fail);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(actMock).toHaveBeenCalledTimes(2);
      expect(complete).not.toHaveBeenCalled();
      expect(fail).not.toHaveBeenCalled();

      releasePendingOutput();
      await publication;
      expect(complete).not.toHaveBeenCalled();
      expect(fail).toHaveBeenCalledWith(expect.objectContaining({ causes: [formatterError, actuatorError] }));
    } finally {
      releasePendingOutput();
    }
  });
});
