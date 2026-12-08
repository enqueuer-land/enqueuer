import { EventEmitter } from 'events';
import { Store } from '../configurations/store';
import { StreamSensor } from './stream-sensor';

describe('StreamSensor', () => {
  let stream: EventEmitter;
  const hook = jest.fn();

  beforeEach(() => {
    jest.useFakeTimers();
    stream = new EventEmitter();
    jest.spyOn(Store, 'getData').mockReturnValue({ testStream: stream });
    hook.mockClear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  async function mountSensor(streamTimeout?: number): Promise<StreamSensor> {
    const sensor = new StreamSensor({ name: 'test sensor', type: 'tcp', loadStream: 'testStream', streamTimeout });
    sensor.registerHookEventExecutor(hook);
    await sensor.mount();
    return sensor;
  }

  it.each(['timeout', 'end'])('runs the timed payload hook once when %s completes the stream', async completion => {
    const sensor = await mountSensor(20);
    const receive = sensor.receiveMessage();
    stream.emit('data', Buffer.from('first '));
    stream.emit('data', Buffer.from('second'));
    expect(hook).not.toHaveBeenCalled();

    if (completion === 'end') {
      stream.emit('end');
    } else {
      jest.advanceTimersByTime(20);
    }
    expect(hook).toHaveBeenCalledTimes(1);
    await receive;
    stream.emit('end');
    jest.advanceTimersByTime(20);

    expect(hook).toHaveBeenCalledTimes(1);
    expect(hook).toHaveBeenCalledWith('onMessageReceived', expect.objectContaining({ payload: 'first second' }));
    expect(jest.getTimerCount()).toBe(0);
  });

  it('uses the first chunk when no stream timeout is configured', async () => {
    const sensor = await mountSensor();
    const receive = sensor.receiveMessage();
    stream.emit('data', Buffer.from('first'));
    stream.emit('data', Buffer.from('second'));
    stream.emit('end');
    await receive;

    expect(hook).toHaveBeenCalledTimes(1);
    expect(hook).toHaveBeenCalledWith('onMessageReceived', expect.objectContaining({ payload: 'first' }));
  });

  it('rejects an empty stream without running the hook', async () => {
    const sensor = await mountSensor();
    const receive = sensor.receiveMessage();
    const rejected = expect(receive).rejects.toThrow('Stream finished without data');
    stream.emit('end');
    await rejected;
    expect(hook).not.toHaveBeenCalled();
  });

  it('cancels a pending read and removes only its own timer and listeners on unmount', async () => {
    const onData = jest.fn();
    const onEnd = jest.fn();
    stream.on('data', onData);
    stream.on('end', onEnd);
    const sensor = await mountSensor(20);
    const receive = sensor.receiveMessage();
    const rejected = expect(receive).rejects.toThrow('Stream receive was cancelled');

    await sensor.unmount();
    await rejected;

    expect(jest.getTimerCount()).toBe(0);
    expect(stream.listeners('data')).toEqual([onData]);
    expect(stream.listeners('end')).toEqual([onEnd]);
    expect(hook).not.toHaveBeenCalled();
  });
});
