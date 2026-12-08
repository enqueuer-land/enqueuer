import { SensorModel } from '../../models/inputs/sensor-model';
import { DynamicModulesManager } from '../../plugins/dynamic-modules-manager';
import { ProtocolManager } from '../../plugins/protocol-manager';
import { Sensor } from '../../sensors/sensor';
import { SensorReporter } from './sensor-reporter';

jest.mock('../../plugins/dynamic-modules-manager');

class TestSensor extends Sensor {
  public mount = jest.fn<Promise<void>, []>().mockResolvedValue(undefined);
  public receiveMessage = jest.fn<Promise<unknown>, []>();
  public respond = jest.fn<Promise<void>, []>().mockResolvedValue(undefined);
  public unmount = jest.fn<Promise<void>, []>().mockResolvedValue(undefined);

  constructor(attributes: SensorModel) {
    super(attributes);
  }

  public emitMessageHook(payload: unknown): void {
    this.executeHookEvent('onMessageReceived', { payload });
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe('SensorReporter lifecycle', () => {
  let sensor: TestSensor;
  let reporter: SensorReporter;

  function createReporter(timeout?: number): void {
    const attributes = { name: 'test sensor', type: 'test', timeout };
    sensor = new TestSensor(attributes);
    const protocols = new ProtocolManager();
    jest.spyOn(protocols, 'createSensor').mockReturnValue(sensor);
    jest.mocked(DynamicModulesManager.getInstance).mockReturnValue({
      getProtocolManager: () => protocols
    } as DynamicModulesManager);
    reporter = new SensorReporter(attributes);
  }

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(async () => {
    try {
      await reporter?.unmount();
    } finally {
      jest.restoreAllMocks();
      jest.useRealTimers();
    }
  });

  it('records a message and clears its timeout before closing the mounted sensor', async () => {
    createReporter();
    const onTimeout = jest.fn();
    const payload = { orderId: '123' };
    sensor.receiveMessage.mockImplementation(async () => {
      sensor.emitMessageHook(payload);
      return payload;
    });
    reporter.startTimeout(onTimeout);
    await reporter.mount();
    await reporter.receiveMessage();
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(SensorReporter.DEFAULT_TIMEOUT);
    await reporter.unmount();
    reporter.onFinish();
    const report = reporter.getReport();

    expect(onTimeout).not.toHaveBeenCalled();
    expect(sensor.respond).toHaveBeenCalledTimes(1);
    expect(sensor.unmount).toHaveBeenCalledTimes(1);
    expect(report.valid).toBe(true);
    expect(report.hooks?.onMessageReceived.arguments).toEqual(expect.objectContaining({ payload }));
  });

  it.each([false, true])('ignores a pending receive after timeout and close when it rejects: %s', async rejectReceive => {
    createReporter(10);
    const onTimeout = jest.fn();
    const pending = deferred<string>();
    sensor.receiveMessage.mockReturnValue(pending.promise);
    reporter.startTimeout(onTimeout);
    await reporter.mount();
    const receive = reporter.receiveMessage();
    expect(reporter.hasFinished()).toBe(false);

    jest.advanceTimersByTime(10);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    expect(reporter.hasFinished()).toBe(true);
    await reporter.unmount();
    sensor.emitMessageHook('late message');
    if (rejectReceive) {
      pending.reject(new Error('adapter failed after close'));
    } else {
      pending.resolve('late message');
    }
    await receive;
    await reporter.receiveMessage();

    expect(sensor.receiveMessage).toHaveBeenCalledTimes(1);
    expect(sensor.unmount).toHaveBeenCalledTimes(1);
    expect(sensor.respond).not.toHaveBeenCalled();
    expect(sensor.messageReceived).toBeUndefined();
    const report = reporter.getReport();
    expect(report.valid).toBe(false);
    expect(report.hooks?.onMessageReceived).toBeUndefined();
  });

  it('closes an adapter that finishes mounting after the reporter has closed', async () => {
    createReporter(0);
    const pending = deferred<void>();
    sensor.mount.mockReturnValue(pending.promise);
    reporter.startTimeout(jest.fn());
    const mount = reporter.mount();

    await reporter.unmount();
    expect(jest.getTimerCount()).toBe(0);
    expect(sensor.unmount).not.toHaveBeenCalled();

    pending.resolve(undefined);
    await mount;
    expect(sensor.unmount).toHaveBeenCalledTimes(1);
  });

  it('waits for one cleanup when unmount is called twice', async () => {
    createReporter();
    const pending = deferred<void>();
    sensor.unmount.mockReturnValue(pending.promise);
    await reporter.mount();
    const completed = jest.fn();
    const first = reporter.unmount().then(completed);
    const second = reporter.unmount().then(completed);

    try {
      await jest.advanceTimersByTimeAsync(0);
      expect(sensor.unmount).toHaveBeenCalledTimes(1);
      expect(completed).not.toHaveBeenCalled();
    } finally {
      pending.resolve(undefined);
    }
    await Promise.all([first, second]);
    expect(completed).toHaveBeenCalledTimes(2);
  });
});
