import { Sensor } from './sensor';
import { SensorModel } from '../models/inputs/sensor-model';
import * as net from 'net';
import * as tls from 'tls';
import { Logger } from '../loggers/logger';
import { Store } from '../configurations/store';
import { HandlerListener } from '../handlers/handler-listener';
import * as fs from 'fs';
import { Timeout } from '../timers/timeout';
import { MainInstance } from '../plugins/main-instance';
import { SensorProtocol } from '../protocols/sensor-protocol';
import { ProtocolDocumentation } from '../protocols/protocol-documentation';

export class StreamSensor extends Sensor {
  private server: any;
  private stream: any;
  private sslServerGotConnection?: Promise<void>;
  private cancelReceive?: () => void;

  constructor(sensorAttributes: SensorModel) {
    super(sensorAttributes);
    this.type = this.type.toLowerCase();
    if (this.response && typeof sensorAttributes.response != 'string') {
      this.response = JSON.stringify(sensorAttributes.response, null, 2);
    }
  }

  public async receiveMessage(): Promise<void> {
    if (this.loadStream) {
      return await this.waitForData();
    } else if ('ssl' === (this.type || '').toLowerCase()) {
      await this.sslServerGotConnection;
      return await this.gotConnection(this.stream);
    } else {
      return new Promise((resolve, reject) => {
        this.server.once('connection', (stream: any) => {
          this.gotConnection(stream)
            .then(() => resolve())
            .catch((err: any) => reject(err));
        });
      });
    }
  }

  private async gotConnection(stream: any): Promise<void> {
    this.stream = stream;
    Logger.debug(`${this.type} readableStream got a connection ${this.stream}`);
    this.sendGreeting();
    await this.waitForData();
  }

  public override async mount(): Promise<void> {
    if (this.loadStream) {
      return this.reuseServer();
    } else {
      return this.createServer();
    }
  }

  public override async unmount(): Promise<void> {
    this.cancelReceive?.();
    this.persistStream();
    if ('uds' === (this.type || '').toLowerCase() && fs.existsSync(this.path)) {
      fs.unlinkSync(this.path);
    }
    if (this.server) {
      this.server.close();
      this.server = null;
    }
    Logger.debug(`${this.type} closed`);
  }

  public respond(): Promise<void> {
    if (!this.response) {
      return Promise.resolve();
    }
    return new Promise(resolve => {
      if (this.stream) {
        if (this.stream.write) {
          Logger.debug(`${this.type} readableStream (${this.stream.localPort}) sending response`);
          this.stream.write(this.response, () => {
            Logger.debug(`${this.type} readableStream response sent`);
            resolve();
          });
        } else {
          resolve();
        }
      }
    });
  }

  private reuseServer(): Promise<void> {
    return new Promise((resolve, reject) => {
      try {
        this.tryToLoadStream();
        Logger.debug(`${this.type} readableStream is reusing ${this.type} stream running on ${this.stream.localPort}`);
        resolve();
      } catch (err) {
        Logger.error(`Stream sensor errored: ` + err);
        this.createServer()
          .then(() => resolve())
          .catch(err => reject(err));
      }
    });
  }

  private createServer(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.createStream()
        .then(() => {
          Logger.debug(`${this.type} readableStream is ready ${this.port || this.path}`);
          resolve();
        })
        .catch(err => {
          const message = `${this.type} readableStream errored ${this.port || this.path}: ${err}`;
          Logger.error(message);
          reject(message);
        });
    });
  }

  private createStream(): Promise<void> {
    if ('tcp' === (this.type || '').toLowerCase()) {
      this.server = net.createServer();
      return new HandlerListener(this.server).listen(this.port);
    } else if ('ssl' === (this.type || '').toLowerCase()) {
      this.createSslConnection();
      return new HandlerListener(this.server).listen(this.port);
    } else {
      this.server = net.createServer();
      return new HandlerListener(this.server).listen(this.path);
    }
  }

  private async createSslConnection() {
    this.sslServerGotConnection = new Promise((resolve, reject) => {
      try {
        this.server = tls.createServer(this.options, stream => {
          this.stream = stream;
          resolve();
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  private sendGreeting() {
    if (this.greeting && this.stream.write) {
      Logger.debug(`${this.type} readableStream (${this.stream.localPort}) sending greeting message`);
      this.stream.write(this.greeting);
    }
  }

  private tryToLoadStream() {
    Logger.debug(`readableStream is loading ${this.type} stream: ${this.loadStream}`);
    this.stream = Store.getData()[this.loadStream];
    if (this.stream) {
      Logger.debug(`readableStream loaded ${this.type} stream: ${this.loadStream} (${this.stream.localPort})`);
    } else {
      throw `Impossible to load ${this.type} stream: ${this.loadStream}`;
    }
  }

  private waitForData(): Promise<void> {
    return new Promise((resolve, reject) => {
      const stream = this.stream;
      const message = {
        payload: undefined as string | undefined,
        stream: stream.address ? stream.address() : undefined,
        path: this.path
      };
      const streamTimeout = this.streamTimeout;
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) {
          return;
        }
        settled = true;
        timer.clear();
        stream.removeListener('end', onEnd);
        stream.removeListener('data', onData);
        if (this.cancelReceive === cancel) {
          this.cancelReceive = undefined;
        }
        if (error || message.payload === undefined) {
          reject(error ?? new Error('Stream finished without data'));
          return;
        }
        try {
          this.executeHookEvent('onMessageReceived', message);
          resolve();
        } catch (hookError) {
          reject(hookError);
        }
      };
      const onEnd = () => finish();
      const onData = (chunk: Buffer | string) => {
        Logger.debug(`'${this.type}' readableStream got data '${chunk}'`);
        message.payload = (message.payload ?? '') + chunk;
        if (!streamTimeout) {
          finish();
        }
      };
      const cancel = () => finish(new Error('Stream receive was cancelled'));
      const timer = new Timeout(onEnd);
      this.cancelReceive = cancel;
      Logger.trace(`${this.type} readableStream is waiting on data`);
      if (streamTimeout) {
        timer.start(streamTimeout);
      }
      stream.once('end', onEnd);
      stream.on('data', onData);
    });
  }

  private persistStream() {
    if (this.stream) {
      if (this.saveStream) {
        Logger.debug(`Persisting sensor ${this.type} stream ${this.saveStream}`);
        Store.getData()[this.saveStream] = this.stream;
        this['saveStream'] = undefined;
      } else if (typeof this.stream.end === 'function') {
        Logger.trace(`Ending ${this.type} stream`);
        this.stream.end();
      }
    }
  }
}

export function entryPoint(mainInstance: MainInstance): void {
  const createFunction = (sensorModel: SensorModel) => new StreamSensor(sensorModel);
  const docs: ProtocolDocumentation = {
    description: 'The stream sensor provides implementations of TCP/UDS servers',
    libraryHomepage: 'https://nodejs.org/api/net.html',
    schema: {
      attributes: {
        response: {
          required: true,
          type: 'text'
        },
        greeting: {
          required: false,
          type: 'text'
        },
        port: {
          description: 'Defined when using TCP',
          required: false,
          type: 'int'
        },
        path: {
          description: 'Defined when using UDS',
          required: false,
          type: 'string'
        },
        saveStream: {
          description: 'Set it when you want to reuse this stream',
          required: false,
          type: 'string'
        },
        loadStream: {
          description: 'Set it when you want to reuse an opened stream',
          required: false,
          type: 'string'
        },
        streamTimeout: {
          description: 'Timeout to stop listening after the first byte is read',
          required: false,
          type: 'int'
        },
        options: {
          description:
            'Defined when using SSL. https://nodejs.org/api/net.html#net_net_createserver_options_connectionlistener',
          required: false,
          type: 'object'
        }
      },
      hooks: {
        onMessageReceived: {
          arguments: {
            payload: {},
            stream: {},
            path: {
              description: 'Defined only when it is a UDS server'
            }
          }
        }
      }
    }
  };
  const tcp = new SensorProtocol('tcp', createFunction, docs);

  const uds = new SensorProtocol('uds', createFunction, docs);

  const ssl = new SensorProtocol('ssl', createFunction, docs);

  mainInstance.protocolManager.addProtocol(tcp);
  mainInstance.protocolManager.addProtocol(uds);
  mainInstance.protocolManager.addProtocol(ssl);
}
