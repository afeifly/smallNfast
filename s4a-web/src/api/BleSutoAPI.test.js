import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BleSutoAPI, BleSutoManager } from './BleSutoAPI';
import TauriSutoAPI from './TauriSutoAPI';

describe('BLE structured command diagnostics', () => {
  let log;

  beforeEach(() => {
    vi.useFakeTimers();
    log = vi.spyOn(TauriSutoAPI, 'logClientEvent').mockResolvedValue();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function makeLink() {
    const manager = new BleSutoManager();
    manager.server = { connected: true };
    const write = vi.fn();
    manager.rxChar = { properties: { write: true }, writeValueWithResponse: write };
    return { manager, write };
  }

  const commandEvents = (log) => log.mock.calls
    .filter(([, tag]) => tag === 'COMMAND').map(([, , , command]) => command);

  it('records one start and result per queued command with independent correlation IDs', async () => {
    const { manager, write } = makeLink();
    write.mockImplementation(async () => {
      manager.rxBuffer.push(...manager._packPacket(1, [0x3e, 1, 2, 3, 4]));
    });
    const first = manager.sendCommand(1, 0xff, 3);
    const second = manager.sendCommand(1, 0xff, 7);
    await vi.runAllTimersAsync();
    await Promise.all([first, second]);

    const events = commandEvents(log);
    expect(events.map(event => event.status)).toEqual(['RUNNING', 'SUCCESS', 'RUNNING', 'SUCCESS']);
    expect(events[0].name).toBe('GET_SERIAL_NUMBER');
    expect(events[2].name).toBe('GET_DEVICE_ID');
    expect(events[0].id).toBe(events[1].id);
    expect(events[2].id).toBe(events[3].id);
    expect(events[0].id).not.toBe(events[2].id);
    expect(events[0].status).toBe('RUNNING');
    expect(events[1].rx).toEqual([]);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('caps queued value successes at 10 and reopens the window after a failure without muting other commands', async () => {
    const { manager, write } = makeLink();
    let response = manager._packPacket(1, [0x3e, 1, 2, 3, 4]);
    write.mockImplementation(async () => { manager.rxBuffer.push(...response); });
    const packet = manager._packPacket(1, [4, 1, 1, 1, 1]);
    const runCommands = async (count, request = packet) => {
      const pending = Array.from({ length: count }, () => manager.writeAndRead(request));
      await vi.runAllTimersAsync();
      await Promise.all(pending);
    };

    await runCommands(15);
    expect(commandEvents(log).map(event => event.status)).toEqual(
      Array.from({ length: 10 }, () => ['RUNNING', 'SUCCESS']).flat()
    );
    expect(log.mock.calls.filter(([, tag]) => tag === 'BLE_TX')).toHaveLength(10);
    expect(log.mock.calls.filter(([, tag]) => tag === 'BLE_RX')).toHaveLength(10);

    response = manager._packPacket(1, [0x3f]);
    await runCommands(1);
    const failure = commandEvents(log).at(-1);
    expect(failure.status).toBe('FAILED');
    expect(failure.tx).toEqual(packet);
    expect(failure.rx).toEqual(response);

    response = manager._packPacket(1, [0x3e, 1, 2, 3, 4]);
    await runCommands(15);
    expect(commandEvents(log).filter(event => event.status === 'SUCCESS')).toHaveLength(20);
    expect(commandEvents(log).filter(event => event.status === 'RUNNING')).toHaveLength(20);
    expect(log.mock.calls.filter(([, tag]) => tag === 'BLE_TX')).toHaveLength(20);
    expect(log.mock.calls.filter(([, tag]) => tag === 'BLE_RX')).toHaveLength(20);
    expect(write).toHaveBeenCalledTimes(31);

    await runCommands(12, manager._packPacket(1, [1, 0xff, 3]));
    expect(commandEvents(log).filter(event => event.name === 'GET_SERIAL_NUMBER')).toHaveLength(24);
    const { manager: other, write: otherWrite } = makeLink();
    otherWrite.mockImplementation(async () => { other.rxBuffer.push(...response); });
    const pending = other.writeAndRead(packet);
    await vi.runAllTimersAsync();
    await pending;
    expect(commandEvents(log).at(-1).status).toBe('SUCCESS');
    expect(commandEvents(log).filter(event => event.name === 'GET_ONLINE_VALUES' && event.status === 'SUCCESS')).toHaveLength(21);
  });

  it('preserves the 10-error cap and logs 10 recovery successes while continuing live measurements', async () => {
    const { manager, write } = makeLink();
    manager.cachedChannels = [{ channel_id: 1, unit: 'm/s' }];
    let response = manager._packPacket(1, [0x3f]);
    write.mockImplementation(async () => { manager.rxBuffer.push(...response); });
    const poll = async () => {
      const pending = manager.getMeasurementData();
      await vi.runAllTimersAsync();
      return pending;
    };
    for (let i = 0; i < 15; i++) {
      expect((await poll())[0].status).toBe('timeout');
    }
    expect(commandEvents(log).filter(event => event.status === 'FAILED')).toHaveLength(10);
    expect(log.mock.calls.filter(([, tag, message]) => tag === 'BLE_VAL' && message.startsWith('BLE poll failed'))).toHaveLength(10);

    const value = new Uint8Array(7);
    new DataView(value.buffer).setFloat32(0, 42.5, true);
    response = manager._packPacket(1, [0x3e, ...value]);
    for (let i = 0; i < 15; i++) {
      expect((await poll())[0].current_value).toBe(42.5);
    }
    const events = commandEvents(log);
    expect(events.filter(event => event.status === 'SUCCESS')).toHaveLength(10);
    expect(events.filter(event => event.status === 'RUNNING')).toHaveLength(19);
    expect(events.filter(event => event.status === 'RUNNING').every(
      start => events.some(end => end.id === start.id && end.status !== 'RUNNING')
    )).toBe(true);
    expect(write).toHaveBeenCalledTimes(30);
  });

  it.each(['checksum', 'rejection', 'partial', 'timeout', 'write', 'disconnect'])(
    'retains exact failed-command bytes for %s failures',
    async (failure) => {
      const { manager, write } = makeLink();
      let response = [];
      if (failure === 'checksum') {
        response = manager._packPacket(1, [0x3e, ...Array(80).fill(0x5a)]);
        response[response.length - 2] ^= 1;
      } else if (failure === 'rejection') {
        response = manager._packPacket(1, [0x3f]);
      } else if (failure === 'partial' || failure === 'disconnect') {
        response = [1, 9, 0x3e, 0x4a];
      }
      write.mockImplementation(async () => {
        if (failure === 'write') throw new Error('GATT write failed');
        manager.rxBuffer.push(...response);
        if (failure === 'disconnect') manager.server.connected = false;
      });

      const rejected = expect(manager.sendCommand(1, 0xff, 3)).rejects.toThrow();
      await vi.runAllTimersAsync();
      await rejected;

      const [started, finished] = commandEvents(log);
      expect(finished.id).toBe(started.id);
      expect(finished.status).toBe('FAILED');
      expect(finished.tx).toEqual(manager._packPacket(1, [1, 0xff, 3]));
      expect(finished.rx).toEqual(response);
      expect(finished.send_state).toBe(failure === 'write' ? 'UNCONFIRMED' : 'SENT');
      expect(finished.error).toEqual(expect.any(String));
      expect(finished.error.length).toBeGreaterThan(0);
      expect(write).toHaveBeenCalledTimes(1);
      if (failure === 'partial') expect(finished.error).toContain('partial response');
    }
  );

  it('marks disconnected requests as not sent without attaching stale receive bytes', async () => {
    const { manager, write } = makeLink();
    manager.server.connected = false;
    manager.rxBuffer = [1, 6, 0x3e, 1, 0xba, 0];
    await expect(manager.sendCommand(1, 0xff, 3)).rejects.toThrow('not connected');
    const [finished] = commandEvents(log);
    expect(finished.status).toBe('FAILED');
    expect(finished.send_state).toBe('NOT_SENT');
    expect(finished.rx).toEqual([]);
    expect(write).not.toHaveBeenCalled();
  });

  it('does not claim the full frame was sent after a disconnect between write chunks', async () => {
    const { manager, write } = makeLink();
    write.mockImplementation(async () => { manager.server.connected = false; });
    const packet = manager._packPacket(1, [9, 3, 0x3f, ...Array(40).fill(1)]);
    const rejected = expect(manager.writeAndRead(packet)).rejects.toThrow('disconnected during transmission');
    await vi.runAllTimersAsync();
    await rejected;
    const [, finished] = commandEvents(log);
    expect(finished.status).toBe('FAILED');
    expect(finished.send_state).toBe('UNCONFIRMED');
    expect(finished.tx).toEqual(packet);
    expect(write).toHaveBeenCalledTimes(1);
  });
});

describe('BLE serial number discovery', () => {
  afterEach(() => vi.restoreAllMocks());

  function makeDevice() {
    const write = { uuid: 'ffe9', properties: { write: true } };
    const notify = {
      uuid: 'ffe4', properties: { notify: true },
      startNotifications: vi.fn().mockResolvedValue(), addEventListener: vi.fn(),
    };
    const server = {
      connected: true,
      getPrimaryServices: vi.fn().mockResolvedValue([{
        uuid: 'ffe0', getCharacteristics: vi.fn().mockResolvedValue([write, notify]),
      }]),
    };
    return {
      id: 'random-browser-id-ulb6rA==', name: 'S463-11268888',
      addEventListener: vi.fn(),
      gatt: { connected: false, connect: vi.fn().mockResolvedValue(server) },
    };
  }

  it('identifies a renamed S463 by ID first and skips discovery', async () => {
    const manager = new BleSutoManager();
    const serial = new Uint8Array(4);
    new DataView(serial.buffer).setUint32(0, 11268888, true);
    const reply = manager._packPacket(1, [0x3e, ...serial]);
    const send = vi.spyOn(manager, 'writeAndRead')
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, 2, 0x13]))
      .mockResolvedValueOnce(reply)
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, ...new TextEncoder().encode('2.05')]));
    vi.spyOn(TauriSutoAPI, 'logClientEvent').mockResolvedValue();

    const device = makeDevice();
    device.name = 'S331-renamed';
    const info = await manager._setupGattAndIdentify(device);

    expect(send.mock.calls.map(([packet]) => packet.slice(2, -2))).toEqual([
      [1, 0xff, 7], [1, 0xff, 3], [1, 0xff, 0x39],
    ]);
    expect(info.device_id).toBe(0x1302);
    expect(info.name).toBe('S331-renamed');
    expect(info.serial_number).toBe('11268888');
    expect((await manager.getSystemInfo()).serial_number).toBe('11268888');
    expect((await manager.getSystemInfo()).firmware_version).toBe('2.05');
  });

  it.each([
    [[0x64, 0, 0, 0], '1.00'],
    [[0xcd, 0, 0, 0], '2.05'],
    [[0x5e, 1, 0, 0], '3.50'],
    [[0x64], '1.00'],
    [Array.from(new TextEncoder().encode('2.05')), '2.05'],
    [Array.from(new TextEncoder().encode('v2.05\0')), 'v2.05'],
  ])('decodes sensor firmware payload %j as %s without discovery', async (payload, expected) => {
    const manager = new BleSutoManager();
    vi.spyOn(TauriSutoAPI, 'logClientEvent').mockResolvedValue();
    const send = vi.spyOn(manager, 'writeAndRead')
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, 2, 0x13]))
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, 1, 0, 0, 0]))
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, ...payload]));
    await manager._setupGattAndIdentify(makeDevice());
    expect((await manager.getSystemInfo()).firmware_version).toBe(expected);
    expect(send.mock.calls.map(([packet]) => packet.slice(2, -2))).toEqual([
      [1, 0xff, 7], [1, 0xff, 3], [1, 0xff, 0x39],
    ]);
  });

  it.each([{ payload: [] }, { payload: [1, 2] }])('reports malformed sensor firmware $payload without inventing a version', async ({ payload }) => {
    const manager = new BleSutoManager();
    const log = vi.spyOn(TauriSutoAPI, 'logClientEvent').mockResolvedValue();
    vi.spyOn(manager, 'writeAndRead')
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, 2, 0x13]))
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, 1, 0, 0, 0]))
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, ...payload]));
    await manager._setupGattAndIdentify(makeDevice());
    expect((await manager.getSystemInfo()).firmware_version).toBeNull();
    expect(log).toHaveBeenCalledWith('WARN', 'BLE_DISC', expect.stringContaining('Could not read firmware_version'));
  });

  it.each(['timeout', 'incomplete'])('reports an unavailable serial when the command is %s', async (failure) => {
    const manager = new BleSutoManager();
    const send = vi.spyOn(manager, 'writeAndRead')
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, 2, 0x13]));
    if (failure === 'timeout') {
      send.mockRejectedValueOnce(new Error('timeout'));
    } else {
      send.mockResolvedValueOnce(manager._packPacket(1, [0x3e, 1, 2]));
    }
    send.mockRejectedValueOnce(new Error('timeout'));
    const log = vi.spyOn(TauriSutoAPI, 'logClientEvent').mockResolvedValue();

    const info = await manager._setupGattAndIdentify(makeDevice());

    expect(info.serial_number).toBeNull();
    expect((await manager.getSystemInfo()).serial_number).toBeNull();
    expect(log).toHaveBeenCalledWith(
      'WARN', 'BLE_DISC', expect.stringContaining('Could not read serial_number')
    );
    expect((await manager.getSystemInfo()).firmware_version).toBeNull();
  });

  it('keeps the existing discovery serial without issuing a second serial query', async () => {
    const manager = new BleSutoManager();
    const response = manager._packPacket(1, [0x3e, 1, 0x65, 0x10, 100, 0x18, 0xf3, 0xab, 0]);
    const send = vi.spyOn(manager, 'writeAndRead')
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, 0x65, 0x10]))
      .mockResolvedValueOnce(response);
    vi.spyOn(TauriSutoAPI, 'logClientEvent').mockResolvedValue();

    const info = await manager._setupGattAndIdentify(makeDevice());

    expect(info.serial_number).toBe('11268888');
    expect((await manager.getSystemInfo()).firmware_version).toBe('v1.00');
    expect(send.mock.calls.map(([packet]) => packet.slice(2, -2))).toEqual([[1, 0xff, 7], [0x41]]);
  });

  it('identifies S421 hardware without relying on the advertised BLE name', async () => {
    const manager = new BleSutoManager();
    const device = makeDevice();
    device.name = 'Flow sensor';
    vi.spyOn(manager, 'writeAndRead')
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, 0x03, 0x12]))
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, 0x4a, 0xef, 0x18, 0x02]))
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, 49]));
    vi.spyOn(TauriSutoAPI, 'logClientEvent').mockResolvedValue();

    const info = await manager._setupGattAndIdentify(device);

    expect(info.device).toBe('S421');
    expect(info.device_id).toBe(0x1203);
    expect(info.serial_number).toBe('35188554');
  });

  it.each([0x1014, 0xabcd, 0])('identifies ID %i without discovery despite a display-like BLE name', async (id) => {
    const manager = new BleSutoManager();
    const device = makeDevice();
    device.name = 'S331-renamed';
    vi.spyOn(TauriSutoAPI, 'logClientEvent').mockResolvedValue();
    const send = vi.spyOn(manager, 'writeAndRead')
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, id & 0xff, id >> 8, 0xff, 7]))
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, 1, 0, 0, 0]))
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, 49]));
    if (id === 0x1014) {
      send.mockResolvedValueOnce(manager._packPacket(1, [0x3e, ...new TextEncoder().encode('S453')]));
    }
    const info = await manager._setupGattAndIdentify(device);
    expect(info.device_id).toBe(id);
    expect(info.name).toBe('S331-renamed');
    expect(info.device).toBe(id === 0x1014 ? 'S453' : null);
    const expected = [
      [1, 0xff, 7], [1, 0xff, 3], [1, 0xff, 0x39],
    ];
    if (id === 0x1014) expected.push([1, 0xff, 0x51]);
    expect(send.mock.calls.map(([packet]) => packet.slice(2, -2))).toEqual(expected);
  });

  it.each([450, 451, 453, 0x1014])('reads only metadata for ID %i and ignores stale channels', async (id) => {
    const manager = new BleSutoManager();
    const name = id === 0x1014 ? 'S453' : `S${id}`;
    vi.spyOn(TauriSutoAPI, 'logClientEvent').mockResolvedValue();
    const send = vi.spyOn(manager, 'writeAndRead')
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, id & 0xff, id >> 8]))
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, 1, 0, 0, 0]))
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, ...new TextEncoder().encode('2.05')]))
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, ...new TextEncoder().encode(name)]));
    const info = await manager._setupGattAndIdentify(makeDevice());
    expect(info.device).toBe(name);
    expect((await manager.getSystemInfo()).firmware_version).toBe('2.05');
    manager.cachedChannels = [{ channel_id: 1 }];
    expect(await manager.getChannels({ allowFallback: true })).toEqual([]);
    expect(manager.cachedChannels).toEqual([]);
    manager.cachedChannels = [{ channel_id: 1 }];
    expect(await manager.getMeasurementData()).toEqual([]);
    expect(send.mock.calls.map(([packet]) => packet.slice(2, -2))).toEqual([
      [1, 0xff, 7], [1, 0xff, 3], [1, 0xff, 0x39], [1, 0xff, 0x51],
    ]);
  });

  it.each([403, 423, 0x1230, 0x1231, 0x1232, 0x1233, 0x1300, 0x1302, 0x1203, 0xabcd, 0, undefined])('scans only channels 1..10 without count queries for ID %s', async (id) => {
    const manager = new BleSutoManager();
    manager.systemInfo = { device_id: id };
    vi.spyOn(TauriSutoAPI, 'logClientEvent').mockResolvedValue();
    const send = vi.spyOn(manager, 'writeAndRead')
      .mockResolvedValue(manager._packPacket(1, [0x3e]));
    await manager.getChannels();
    expect(send.mock.calls.map(([packet]) => packet.slice(2, -2))).toEqual([
      [4, 2, 2, 1, 5], [4, 2, 2, 6, 5],
      [4, 2, 0x0b, 1, 5], [4, 2, 0x0b, 6, 5],
    ]);
  });

  it.each([403, 423, 0x1230, 0x1231])('reads live channel values for normal sensor ID %i', async (id) => {
    const manager = new BleSutoManager();
    manager.systemInfo = { device_id: id };
    manager.server = { connected: true };
    manager.rxChar = {};
    manager.cachedChannels = [{ channel_id: 1, unit: 'm³/h', resolution: 1 }];
    vi.spyOn(TauriSutoAPI, 'logClientEvent').mockResolvedValue();
    const data = new Uint8Array(4);
    new DataView(data.buffer).setFloat32(0, 25.4, true);
    const send = vi.spyOn(manager, 'writeAndRead')
      .mockResolvedValue(manager._packPacket(1, [0x3e, ...data, 1, 14, 0]));
    const values = await manager.getMeasurementData();
    expect(values).toHaveLength(1);
    expect(values[0]).toMatchObject({ channel_id: 1, status: 'normal', unit: 'm³/h' });
    expect(values[0].value).toBeCloseTo(25.4);
    expect(send.mock.calls.map(([packet]) => packet.slice(2, -2))).toEqual([[4, 1, 1, 1, 1]]);
  });

  it.each([0x1065, 0x106a, 0x1222, 0x1224])('retains display discovery and max-channel queries for ID %i despite the name', async (id) => {
    const manager = new BleSutoManager();
    manager.device = { name: 'S463-renamed' };
    vi.spyOn(TauriSutoAPI, 'logClientEvent').mockResolvedValue();
    const send = vi.spyOn(manager, 'writeAndRead')
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, id & 0xff, id >> 8]))
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, 1, id & 0xff, id >> 8, 100, 1, 0, 0, 0]))
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, 12]))
      .mockResolvedValue(manager._packPacket(1, [0x3e]));
    manager.systemInfo = await manager._identifyDevice();
    await manager.getChannels();
    const requests = send.mock.calls.map(([packet]) => packet.slice(2, -2));
    expect(requests.slice(0, 3)).toEqual([[1, 0xff, 7], [0x41], [1, 0xff, 0x23]]);
    expect(requests).toContainEqual([4, 2, 2, 11, 2]);
  });

  it('retains broadcast discovery fallback only for known displays', async () => {
    const manager = new BleSutoManager();
    vi.spyOn(TauriSutoAPI, 'logClientEvent').mockResolvedValue();
    const send = vi.spyOn(manager, 'writeAndRead')
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, 0x65, 0x10]))
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, 1, 0x65, 0x10, 205, 1, 0, 0, 0]));
    expect((await manager._identifyDevice()).device_id).toBe(0x1065);
    expect(send.mock.calls.map(([packet]) => packet[0])).toEqual([1, 1, 0]);
    send.mockRejectedValue(new Error('timeout'));
    await expect(manager._identifyDevice()).rejects.toThrow('timeout');
  });

  it.each(['timeout', 'incomplete'])('does not guess a display profile after an %s ID query', async (failure) => {
    const manager = new BleSutoManager();
    vi.spyOn(TauriSutoAPI, 'logClientEvent').mockResolvedValue();
    const send = vi.spyOn(manager, 'writeAndRead');
    if (failure === 'timeout') {
      send.mockRejectedValue(new Error('timeout'));
    } else {
      send.mockResolvedValue(manager._packPacket(1, [0x3e, 0x14]));
    }
    await expect(manager._identifyDevice()).rejects.toThrow();
    expect(send.mock.calls.map(([packet]) => packet.slice(2, -2))).toEqual([[1, 0xff, 7]]);
  });

  it('distinguishes unexpected and manual disconnects and reports the active command', async () => {
    const manager = new BleSutoManager();
    const device = makeDevice();
    vi.spyOn(manager, 'writeAndRead')
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, 2, 0x13]))
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, 0x18, 0xf3, 0xab, 0]))
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, 49]));
    const reconnect = vi.spyOn(manager, '_scheduleAutoReconnect').mockImplementation(() => {});
    const log = vi.spyOn(TauriSutoAPI, 'logClientEvent').mockResolvedValue();
    await manager._setupGattAndIdentify(device);
    const onDisconnect = device.addEventListener.mock.calls.find(([event]) => event === 'gattserverdisconnected')[1];

    manager._activePacket = manager._packPacket(1, [1, 0xff, 3]);
    onDisconnect();
    expect(log).toHaveBeenCalledWith('ERROR', 'BLE_CONN', expect.stringContaining('command GET_SERIAL_NUMBER'));
    expect(reconnect).toHaveBeenCalledOnce();

    manager._activePacket = null;
    await manager.disconnect();
    onDisconnect();
    expect(log).toHaveBeenCalledWith('INFO', 'BLE_CONN', expect.stringContaining('no command in flight'));
    expect(reconnect).toHaveBeenCalledOnce();
  });
});

describe('BLE command diagnostics', () => {
  function makePacedLink() {
    const manager = new BleSutoManager();
    const times = [];
    const reply = manager._packPacket(1, [0x3e, 1]);
    const packet = manager._packPacket(1, [3, 1, 1, 0]);
    manager.server = { connected: true, disconnect: vi.fn() };
    const write = vi.fn().mockImplementation(async () => {
      times.push(Date.now());
      manager.rxBuffer.push(...reply);
    });
    manager.rxChar = { properties: { write: true }, writeValueWithResponse: write };
    const log = vi.spyOn(TauriSutoAPI, 'logClientEvent').mockResolvedValue();
    return { manager, times, reply, packet, write, log };
  }

  async function backOffPacedLink({ manager, times, packet, write }) {
    await manager.writeAndRead(packet);
    write.mockImplementationOnce(async () => { times.push(Date.now()); });
    const rejected = expect(manager.writeAndRead(packet, 1)).rejects.toThrow('timeout');
    await vi.runAllTimersAsync();
    await rejected;
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('cleans up all receive timers when a response arrives before the GATT write resolves', async () => {
    vi.useFakeTimers();
    const manager = new BleSutoManager();
    const reply = manager._packPacket(1, [0x3e, 1]);
    manager.server = { connected: true };
    manager.rxChar = {
      properties: { write: true },
      writeValueWithResponse: vi.fn().mockImplementation(async () => {
        manager.rxBuffer.push(...reply);
      }),
    };
    vi.spyOn(TauriSutoAPI, 'logClientEvent').mockResolvedValue();

    await expect(manager.writeAndRead(manager._packPacket(1, [3, 1, 1, 0]))).resolves.toEqual(reply);
    expect(vi.getTimerCount()).toBe(0);
    expect(manager._pendingRxCallback).toBeNull();
  });

  it.each(['S463', 'S461', 'S403', 'Unknown'])('starts queued commands with a short gap regardless of model %s', async model => {
    vi.useFakeTimers();
    const manager = new BleSutoManager();
    manager.systemInfo = { device_name: model };
    manager.server = { connected: true };
    const times = [];
    manager.rxChar = {
      properties: { write: true },
      writeValueWithResponse: vi.fn().mockImplementation(async () => {
        times.push(Date.now());
        manager.rxBuffer.push(...manager._packPacket(1, [0x3e, 1]));
      }),
    };
    vi.spyOn(TauriSutoAPI, 'logClientEvent').mockResolvedValue();
    const first = manager.writeAndRead(manager._packPacket(1, [3, 1, 1, 0]));
    const second = manager.writeAndRead(manager._packPacket(1, [3, 1, 2]));
    await vi.advanceTimersByTimeAsync(0);
    expect(times).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(49);
    expect(times).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await Promise.all([first, second]);
    expect(times).toHaveLength(2);
    expect(times[1] - times[0]).toBe(50);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('backs off after a closely spaced timeout without retrying or using up the next response deadline', async () => {
    vi.useFakeTimers();
    const manager = new BleSutoManager();
    manager.server = { connected: true };
    const write = vi.fn()
      .mockImplementationOnce(async () => {
        manager.rxBuffer.push(...manager._packPacket(1, [0x3e, 1]));
      })
      .mockResolvedValueOnce()
      .mockImplementationOnce(async () => {
        manager.rxBuffer.push(...manager._packPacket(1, [0x3e, 1]));
      });
    manager.rxChar = { properties: { write: true }, writeValueWithResponse: write };
    const log = vi.spyOn(TauriSutoAPI, 'logClientEvent').mockResolvedValue();
    await manager.writeAndRead(manager._packPacket(1, [3, 1, 1, 0]), 30);
    const first = manager.writeAndRead(manager._packPacket(1, [3, 1, 2]), 30);
    const rejected = expect(first).rejects.toThrow('timeout');
    const second = manager.writeAndRead(manager._packPacket(1, [3, 1, 3]), 30);
    await vi.advanceTimersByTimeAsync(179);
    await rejected;
    expect(write).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await expect(second).resolves.toEqual(manager._packPacket(1, [0x3e, 1]));
    expect(write).toHaveBeenCalledTimes(3);
    expect(log).toHaveBeenCalledWith('INFO', 'BLE_PACE', expect.stringContaining('50ms -> 100ms'));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gradually recovers after valid responses without going below the minimum gap', async () => {
    vi.useFakeTimers();
    const link = makePacedLink();
    const { manager, times, packet, log } = link;
    await backOffPacedLink(link);
    const previousFinish = Date.now();
    times.length = 0;
    const pending = Array.from({ length: 52 }, () => manager.writeAndRead(packet));
    await vi.runAllTimersAsync();
    await Promise.all(pending);
    expect(times.map((time, i) => time - (i ? times[i - 1] : previousFinish))).toEqual([
      ...Array(10).fill(100), ...Array(10).fill(90), ...Array(10).fill(80),
      ...Array(10).fill(70), ...Array(10).fill(60), ...Array(2).fill(50),
    ]);
    expect(log).toHaveBeenCalledWith('INFO', 'BLE_PACE', expect.stringContaining('100ms -> 90ms'));
    expect(log).toHaveBeenCalledWith('INFO', 'BLE_PACE', expect.stringContaining('60ms -> 50ms'));
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['checksum', 'device error'])('does not reduce the gap based on responses with a %s failure', async failure => {
    vi.useFakeTimers();
    const link = makePacedLink();
    const { manager, times, packet, reply, write, log } = link;
    await backOffPacedLink(link);
    times.length = 0;
    log.mockClear();
    const invalid = failure === 'device error' ? manager._packPacket(1, [0x3f, 1]) : [...reply];
    if (failure === 'checksum') invalid[invalid.length - 2] ^= 1;
    write.mockImplementation(async () => {
      times.push(Date.now());
      manager.rxBuffer.push(...invalid);
    });
    const pending = Array.from({ length: 12 }, () => manager.writeAndRead(packet));
    await vi.runAllTimersAsync();
    await Promise.all(pending);
    expect(times[11] - times[10]).toBe(100);
    expect(log).not.toHaveBeenCalledWith('INFO', 'BLE_PACE', expect.anything());
  });

  it('does not train pacing on widely spaced polls or an isolated timeout', async () => {
    vi.useFakeTimers();
    const link = makePacedLink();
    const { manager, times, packet, write, log } = link;
    await backOffPacedLink(link);
    log.mockClear();
    for (let i = 0; i < 12; i++) {
      await vi.advanceTimersByTimeAsync(1000);
      await manager.writeAndRead(packet);
    }
    await vi.advanceTimersByTimeAsync(1000);
    write.mockImplementationOnce(async () => { times.push(Date.now()); });
    const failed = manager.writeAndRead(packet, 30);
    const rejected = expect(failed).rejects.toThrow('timeout');
    await vi.advanceTimersByTimeAsync(30);
    await rejected;
    const finishedAt = Date.now();
    const next = manager.writeAndRead(packet);
    await vi.advanceTimersByTimeAsync(100);
    await next;
    expect(times.at(-1) - finishedAt).toBe(100);
    expect(log).not.toHaveBeenCalledWith('INFO', 'BLE_PACE', expect.anything());
  });

  it('caps timeout backoff and cautiously reduces the learned gap after recovery', async () => {
    vi.useFakeTimers();
    const { manager, times, packet, write, log } = makePacedLink();
    await manager.writeAndRead(packet);
    for (let i = 0; i < 7; i++) {
      write.mockImplementationOnce(async () => { times.push(Date.now()); });
      const previousFinish = Date.now();
      const failed = manager.writeAndRead(packet, 1);
      const rejected = expect(failed).rejects.toThrow('timeout');
      await vi.runAllTimersAsync();
      await rejected;
      expect(times.at(-1) - previousFinish).toBe(Math.min(300, 50 + i * 50));
    }
    expect(write).toHaveBeenCalledTimes(8);
    expect(log).toHaveBeenCalledWith('INFO', 'BLE_PACE', expect.stringContaining('250ms -> 300ms'));

    const pending = Array.from({ length: 11 }, () => manager.writeAndRead(packet));
    await vi.runAllTimersAsync();
    await Promise.all(pending);
    expect(times.at(-1) - times.at(-2)).toBe(290);
    expect(log).toHaveBeenCalledWith('INFO', 'BLE_PACE', expect.stringContaining('300ms -> 290ms'));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not carry a previous connection\'s learned pacing across disconnect', async () => {
    vi.useFakeTimers();
    const { manager, packet, write, times } = makePacedLink();
    await manager.writeAndRead(packet);
    write.mockResolvedValueOnce();
    const rejected = expect(manager.writeAndRead(packet, 30)).rejects.toThrow('timeout');
    await vi.runAllTimersAsync();
    await rejected;
    const rxChar = manager.rxChar;
    await manager.disconnect();
    manager.server = { connected: true };
    manager.rxChar = rxChar;
    times.length = 0;
    const pending = [manager.writeAndRead(packet), manager.writeAndRead(packet)];
    await vi.runAllTimersAsync();
    await Promise.all(pending);
    expect(times[1] - times[0]).toBe(50);
  });

  it.each([1500, 2000, 5000])('logs and propagates a %ims timeout with the full command and frame', async (timeout) => {
    vi.useFakeTimers();
    const manager = new BleSutoManager();
    manager.server = { connected: true };
    manager.rxChar = { properties: { write: true }, writeValueWithResponse: vi.fn().mockResolvedValue() };
    const log = vi.spyOn(TauriSutoAPI, 'logClientEvent').mockResolvedValue();
    const packet = manager._packPacket(1, [1, 0xff, 3]);
    const result = manager.writeAndRead(packet, timeout);
    const rejection = expect(result).rejects.toThrow(
      `BLE Communication timeout: no response within ${timeout}ms (command GET_SERIAL_NUMBER, bytes [0x01, 0xff, 0x03], frame [0x01, 0x07, 0x01, 0xff, 0x03, 0xf5, 0x00])`
    );

    await vi.advanceTimersByTimeAsync(timeout);
    await rejection;
    expect(log).toHaveBeenCalledWith('ERROR', 'BLE_RX', expect.stringContaining('command GET_SERIAL_NUMBER'));
    expect(log).not.toHaveBeenCalledWith('WARN', 'BLE_RX', expect.stringContaining('timeout'));
  });

  it('retains the bytes of unknown commands and invalid responses', async () => {
    const manager = new BleSutoManager();
    const log = vi.spyOn(TauriSutoAPI, 'logClientEvent').mockResolvedValue();
    vi.spyOn(manager, 'writeAndRead').mockResolvedValue([1, 2]);
    await expect(manager.sendCommand(0xfe, 0xfd, 0xfc, [0x42])).rejects.toThrow(
      'command UNKNOWN_COMMAND, bytes [0xfe, 0xfd, 0xfc, 0x42]'
    );
    expect(log).toHaveBeenCalledWith('ERROR', 'BLE_RX', expect.stringContaining('Incomplete BLE response'));
  });

  it('reports the failing channel batch with its actual packet', async () => {
    const manager = new BleSutoManager();
    manager.systemInfo = { device_id: 0x1065 };
    const log = vi.spyOn(TauriSutoAPI, 'logClientEvent').mockResolvedValue();
    vi.spyOn(manager, 'writeAndRead')
      .mockResolvedValueOnce(manager._packPacket(1, [0x3e, 1]))
      .mockRejectedValue(new Error('timeout'));

    expect(await manager.getChannels()).toEqual([]);
    expect(log).toHaveBeenCalledWith(
      'ERROR', 'BLE_CH',
      expect.stringContaining('command GET_CHANNEL_CONFIGURATION, bytes [0x04, 0x02, 0x02, 0x01, 0x01], frame [0x01, 0x09, 0x04, 0x02, 0x02, 0x01, 0x01, 0xec, 0x00]')
    );
    expect(log).toHaveBeenCalledWith(
      'ERROR', 'BLE_CH', expect.stringContaining('command GET_TRANSFORMED_CHANNEL_CONFIGURATION')
    );
  });
});

describe('S461/S463 BLE log downloads', () => {
  const timestamp = 1700000000;
  const u32 = (...values) => {
    const bytes = new Uint8Array(values.length * 4);
    const view = new DataView(bytes.buffer);
    values.forEach((value, i) => view.setUint32(i * 4, value, true));
    return Array.from(bytes);
  };
  const record = (values, time = timestamp) => {
    const bytes = new Uint8Array(4 + values.length * 4);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, time, true);
    values.forEach((value, i) => view.setFloat32(4 + i * 4, value, true));
    return Array.from(bytes);
  };
  function fixture({ model = 'S461', meter = 0, extended = false, records = [record([60, 2, 3.25, 1.5])], overrides = {} } = {}) {
    const manager = new BleSutoManager();
    // Discovery fallback supplies a name but no hardware ID.
    manager.systemInfo = { device_id: 0, device_name: `${model}-11268888` };
    vi.spyOn(manager, 'isConnected').mockReturnValue(true);
    const commands = [];
    let cursor = 0;
    vi.spyOn(manager, 'writeAndRead').mockImplementation(async packet => {
      const command = packet.slice(2, -2);
      commands.push(command);
      const key = command.slice(0, 3).join(',');
      let payload;
      if (Object.hasOwn(overrides, key)) {
        const override = overrides[key];
        if (override instanceof Error) throw override;
        payload = override;
      } else {
        const replies = {
          '15,0,0': [meter, 0, 0, 0], '15,3,11': [extended ? 1 : 0],
          '15,0,8': [14], '15,1,31': [10], '15,0,11': [24],
          '15,1,26': [133], '15,1,29': [138], '15,1,35': [1],
          '3,1,8': u32(0, records.length), '3,1,9': [], '3,1,4': [],
          '3,1,1': [1], '3,1,2': u32(records.length),
          '3,1,3': u32(timestamp, timestamp + 60 * (records.length - 1)),
        };
        if (key === '3,1,5') {
          const count = new DataView(Uint8Array.from(command.slice(3)).buffer).getUint32(0, true);
          payload = records.slice(cursor, cursor + count).flat();
          cursor += count;
        } else {
          payload = replies[key];
        }
      }
      if (!payload) throw new Error(`Unexpected command: ${command}`);
      return manager._packPacket(1, [0x3e, ...payload]);
    });
    return { manager, commands };
  }
  const download = async manager => {
    const result = manager.readS461Log(timestamp, timestamp + 3600);
    const [value] = await Promise.all([result, vi.runAllTimersAsync()]);
    return value;
  };
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-15T01:20:00Z'));
    vi.spyOn(TauriSutoAPI, 'logClientEvent').mockResolvedValue();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(['S461', 'S463'])('reads %s 20-byte flow records with converted forward/reverse consumption', async model => {
    const { manager, commands } = fixture({
      model,
      records: [record([60, 2, 3.25, 1.5]), record([120, 3, 4.5, 2], timestamp + 60)],
      overrides: { '15,0,8': [16], '15,1,31': [11], '15,0,11': [25] },
    });
    const result = await download(manager);
    expect(result.row_count).toBe(2);
    expect(result.filename).toBe(`SUTO_${model}_Logger_Data.csv`);
    expect(result.csv_text).toContain('NO.Of Channels,4');
    expect(result.csv_text).toContain('Sample Rate(sec),60');
    expect(result.csv_text).toContain('14-11-2023 22:13:20,1000.0,394,3250,1500');
    expect(result.csv_text).toContain('Date Time,Flow - l/min,Velocity - ft/min,Consumption - l,Consumption Reverse - l');
    expect(commands.filter(c => c[0] === 15)).toEqual([
      [15, 0, 0, 0], [15, 0, 8, 0], [15, 1, 31, 0], [15, 0, 11, 0],
    ]);
    expect(commands.some(c => c[0] === 9)).toBe(false);
    expect(commands).toContainEqual([3, 1, 4, 0, 0, 0, 0]);
    expect(commands.find(c => c[2] === 9)).toEqual([3, 1, 9, 1, ...u32(Math.floor(Date.now() / 1000))]);
  });

  it('reads S461 basic 28-byte energy records without unnecessary consumption queries', async () => {
    const { manager, commands } = fixture({ meter: 1, records: [record([60, 2, 1.5, 10, 2, 3])] });
    const result = await download(manager);
    expect(result.csv_text).toContain('NO.Of Channels,6');
    expect(result.csv_text).toContain('14-11-2023 22:13:20,1.50,2.0,3.0,10.0,60.0,2.00');
    expect(commands).toContainEqual([15, 3, 11, 0]);
    expect(commands).not.toContainEqual([15, 0, 11, 0]);
    expect(result.csv_text).not.toContain('Consumption');
  });

  it.each(['S461', 'S463'])('reads %s extended 44-byte energy records with Fahrenheit and energy conversion', async model => {
    const { manager, commands } = fixture({
      model, meter: 1, extended: true,
      records: [record([60, 2, 3.25, 1.5, 1.5, 10, 2, 3, 20, 15])],
      overrides: { '15,1,26': [102], '15,1,29': [105], '15,1,35': [2] },
    });
    const result = await download(manager);
    expect(result.csv_text).toContain('NO.Of Channels,10');
    expect(result.csv_text).toContain('14-11-2023 22:13:20,416.7,555.6,833.4,18.0,60.0,2.00,3.3,1.5,68.0,59.0');
    expect(result.csv_text).toContain(`1,Energy Flow,${model},kW,0.1,Location 1/Energy Flow`);
    expect(result.csv_text).toContain('Temperature Outlet - \u00b0F');
    if (model === 'S463') expect(commands).not.toContainEqual([15, 3, 11, 0]);
    else expect(commands).toContainEqual([15, 3, 11, 0]);
  });

  it('reads bounded batches and reports completed progress only after all records are downloaded', async () => {
    const { manager, commands } = fixture({
      records: Array.from({ length: 11 }, (_, i) => record([i, 2, 3, 4], timestamp + i * 60)),
    });
    const progress = vi.fn();
    const pending = manager.readS461Log(timestamp, timestamp + 3600, progress);
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(result.row_count).toBe(11);
    expect(commands.filter(c => c[0] === 3 && c[2] === 5)).toEqual([
      [3, 1, 5, ...u32(9)], [3, 1, 5, ...u32(2)],
    ]);
    expect(progress).toHaveBeenLastCalledWith(100, { current: 11, total: 11 });
  });

  it.each([[], Array(19).fill(0), Array(28).fill(0), Array(40).fill(0)].map(payload => ({ payload })))('rejects empty, truncated, wrong-layout or oversized batches', async ({ payload }) => {
    const { manager } = fixture({ overrides: { '3,1,5': payload } });
    await expect(download(manager)).rejects.toThrow('Invalid S461 log batch');
  });

  it('preserves invalid-value markers instead of applying unit conversions to them', async () => {
    const { manager } = fixture({ records: [record([NaN, Infinity, -8888, -9999])] });
    expect((await download(manager)).csv_text).toContain('14-11-2023 22:13:20,-9999.0,-9999.0,-9999.0,-9999.0');
  });

  it('does not return a successful partial export when a later batch fails', async () => {
    const { manager } = fixture({
      records: Array.from({ length: 10 }, (_, i) => record([i, 2, 3, 4], timestamp + i * 60)),
    });
    const write = manager.writeAndRead.getMockImplementation();
    let batches = 0;
    manager.writeAndRead.mockImplementation(async packet => {
      if (packet[2] === 3 && packet[4] === 5 && ++batches === 2) throw new Error('Connection lost');
      return write(packet);
    });
    const progress = vi.fn();
    const pending = manager.readS461Log(timestamp, timestamp + 3600, progress);
    const assertion = expect(pending).rejects.toThrow('Connection lost');
    await vi.runAllTimersAsync();
    await assertion;
    expect(progress).not.toHaveBeenCalledWith(100, expect.anything());
  });

  it('excludes records outside the requested time range from the exported count and dates', async () => {
    const { manager } = fixture({
      records: [record([1, 2, 3, 4], 0), record([5, 6, 7, 8]), record([9, 10, 11, 12], timestamp + 3601)],
    });
    const result = await download(manager);
    expect(result.row_count).toBe(1);
    expect(result.csv_text).toContain('NO.Of Records,1');
    expect(result.csv_text).toContain('Start Date Time,14-11-2023 22:13:20');
    expect(result.csv_text).toContain('End Date Time,14-11-2023 22:13:20');
  });

  it.each([
    ['3,1,8', [1], 'time position'],
    ['15,0,0', [255], 'meter type'],
    ['15,0,8', [255], 'flow unit index'],
    ['15,0,8', [], 'setting'],
  ])('rejects invalid metadata from command %s before reading records', async (key, payload, message) => {
    const { manager, commands } = fixture({ overrides: { [key]: payload } });
    await expect(download(manager)).rejects.toThrow(message);
    expect(commands.some(c => c[0] === 3 && c[2] === 5)).toBe(false);
  });

  it('uses the S46x logger-status read flag and does not mistake the record count for an interval', async () => {
    const { manager, commands } = fixture({ records: [[], [], []] });
    expect(await manager.getLoggerStatus()).toEqual({
      enabled: true, recorded_count: 3, start_time: timestamp, end_time: timestamp + 120, package_interval: 60,
    });
    expect(commands).toEqual([[3, 1, 1, 0], [3, 1, 2], [3, 1, 3]]);
  });
});

describe('BleSutoAPI channel parsing & normalization', () => {
  it('validates BLE command responses before reporting success', async () => {
    const success = BleSutoAPI._packPacket(1, [0x3e, 42]);
    const write = vi.spyOn(BleSutoAPI, 'writeAndRead').mockResolvedValueOnce(success);
    await expect(BleSutoAPI.sendCommand(9, 3, 0x90)).resolves.toEqual([42]);
    const badChecksum = [...success];
    badChecksum[badChecksum.length - 2] ^= 1;
    write.mockResolvedValueOnce(badChecksum);
    await expect(BleSutoAPI.sendCommand(9, 3, 0x91, [1])).rejects.toThrow('checksum');
    write.mockResolvedValueOnce(success.slice(0, -1));
    await expect(BleSutoAPI.sendCommand(9, 3, 0x91, [1])).rejects.toThrow('Incomplete');
    write.mockRestore();
  });

  it('parses raw 204-byte channel struct without ReferenceError and sets all required view fields', () => {
    const raw = new Uint8Array(204);
    raw[0] = 1; // logical channel 1
    // ChDesc at offset 64
    const desc = new TextEncoder().encode('Flow Rate');
    raw.set(desc, 64);
    raw[85] = 0; // resolution 0 (tests resolveChannelResolution path that previously triggered TDZ bug)
    raw[86] = 14; // unitIndex 14 -> m³/h
    // SensorDesc at offset 43
    const sDesc = new TextEncoder().encode('Flow Sensor');
    raw.set(sDesc, 43);

    // Identity fields: device_id (99), sub_device_id (103), sensor_id (107), channel_id (111)
    const dv = new DataView(raw.buffer);
    dv.setInt32(99, 10, true);
    dv.setInt32(103, 0, true);
    dv.setInt32(107, 2, true);
    dv.setInt32(111, 1, true);

    const parsed = BleSutoAPI._parseChannelStructs(raw);
    expect(parsed.length).toBe(1);
    const ch = parsed[0];
    expect(ch.channel_id).toBe(1);
    expect(ch.channel_name).toBe('Flow Rate');
    expect(ch.name).toBe('Flow Rate');
    expect(ch.fullName).toBe('Flow Rate');
    expect(ch.logic_channel_description).toBe('Flow Rate');
    expect(ch.full_channel_name).toBe('Flow Rate');
    expect(ch.unit).toBe('m³/h');
    expect(ch.unit_in_ascii).toBe('m³/h');
    expect(ch.location_id).toBe(1);
    expect(ch.sensor_id).toBe(2);
    expect(ch.sensor_description).toBe('Flow Sensor');
    expect(ch.sensorDescription).toBe('Flow Sensor');
  });

  it('returns empty channels by default when no descriptors are returned (zero fake data)', async () => {
    BleSutoAPI.cachedChannels = [];
    const chs = await BleSutoAPI.getChannels();
    expect(chs.length).toBe(0);
  });

  it('provides complete metadata on fallback dummy channels when allowFallback is explicitly enabled', async () => {
    // Force cachedChannels empty and get fallback with explicit allowFallback flag
    BleSutoAPI.cachedChannels = [];
    const chs = await BleSutoAPI.getChannels({ allowFallback: true });
    expect(chs.length).toBe(3);

    for (const ch of chs) {
      expect(ch.location_id).toBe(1);
      expect(ch.channel_name).toBeDefined();
      expect(ch.name).toBeDefined();
      expect(ch.fullName).toBeDefined();
      expect(ch.logic_channel_description).toBeDefined();
      expect(ch.full_channel_name).toBeDefined();
      expect(ch.unit).toBeDefined();
      expect(ch.unit_in_ascii).toBeDefined();
      expect(ch.sensor_description).toBeDefined();
      expect(ch.sensorDescription).toBeDefined();
      expect(ch.sensor_id).toBeDefined();
    }
  });

  it('resumeBleConnection finds matching authorized device from navigator.bluetooth.getDevices', async () => {
    const mockDevice = {
      id: 'mock-ble-guid-123',
      name: 'SUTO S401',
      gatt: {
        connect: async () => ({
          getPrimaryServices: async () => []
        })
      },
      addEventListener: () => {}
    };

    // Spy on _setupGattAndIdentify
    const setupSpy = vi.spyOn(BleSutoAPI, '_setupGattAndIdentify').mockResolvedValue({
      address: 1,
      device: 'SUTO S401',
      name: 'SUTO S401',
      serial: '12345678',
      serial_number: '12345678',
      deviceId: 'mock-ble-guid-123',
      type: 'BLE',
      transport: 'BLE'
    });

    // Mock navigator.bluetooth
    const origNav = global.navigator;
    global.navigator = {
      ...origNav,
      bluetooth: {
        getDevices: async () => [mockDevice]
      }
    };

    const res = await BleSutoAPI.resumeBleConnection({ deviceId: 'mock-ble-guid-123' });
    expect(res).toBeDefined();
    expect(res.deviceId).toBe('mock-ble-guid-123');
    expect(res.serial_number).toBe('12345678');
    expect(setupSpy).toHaveBeenCalledWith(mockDevice);

    setupSpy.mockRestore();
    global.navigator = origNav;
  });

  it('getLoggerStatus correctly queries ACT_GET_LOG_RECORDED_NUM (0x02) and ACT_GET_LOG_START_END_TIME (0x03)', async () => {
    const makeReply = (payload) => {
      const pkt = [1, 2 + 1 + payload.length + 2, 0x3e, ...payload];
      const ck = BleSutoAPI._calculateChecksum(pkt, pkt.length);
      pkt.push(ck, 0x00);
      return pkt;
    };

    const sentCommands = [];
    vi.spyOn(BleSutoAPI, 'isConnected').mockReturnValue(true);
    BleSutoAPI.devAddr = 1;
    BleSutoAPI.systemInfo = { device_id: 0x1230, device_name: 'SUTO S403' };

    vi.spyOn(BleSutoAPI, 'writeAndRead').mockImplementation(async (pkt) => {
      // pkt: [addr, totalLen, CTY, SCTY, ACT, ...cksum, 0x00]
      const cmd = pkt.slice(2, pkt.length - 2);
      sentCommands.push(Array.from(cmd));

      const act = cmd[2];
      if (act === 0x01) {
        // Log enable
        return makeReply([1]);
      }
      if (act === 0x02) {
        // ACT_GET_LOG_RECORDED_NUM -> returns 4 bytes (e.g. 1500 records)
        const buf = new Uint8Array(4);
        new DataView(buf.buffer).setUint32(0, 1500, true);
        return makeReply(Array.from(buf));
      }
      if (act === 0x03) {
        // ACT_GET_LOG_START_END_TIME -> returns 8 bytes (start: 1700000000, end: 1700086400)
        const buf = new Uint8Array(8);
        const dv = new DataView(buf.buffer);
        dv.setUint32(0, 1700000000, true);
        dv.setUint32(4, 1700086400, true);
        return makeReply(Array.from(buf));
      }
      if (cmd[0] === 0x03 && cmd[1] === 0x02 && cmd[2] === 0x04) {
        // Log sample rate for S403
        const buf = new Uint8Array(4);
        new DataView(buf.buffer).setUint32(0, 60, true);
        return makeReply(Array.from(buf));
      }
      return makeReply([]);
    });

    const status = await BleSutoAPI.getLoggerStatus();
    expect(status).toBeDefined();
    expect(status.enabled).toBe(true);
    expect(status.recorded_count).toBe(1500);
    expect(status.start_time).toBe(1700000000);
    expect(status.end_time).toBe(1700086400);
    expect(status.package_interval).toBe(60);

    // Verify opcodes:
    // Recorded num must use act=0x02: [0x03, 0x01, 0x02]
    expect(sentCommands.some(c => c[0] === 0x03 && c[1] === 0x01 && c[2] === 0x02)).toBe(true);
    // Start/end time must use act=0x03: [0x03, 0x01, 0x03]
    expect(sentCommands.some(c => c[0] === 0x03 && c[1] === 0x01 && c[2] === 0x03)).toBe(true);

    vi.restoreAllMocks();
  });

  it('readS403Log uses ACT_GET_LOG_CONTINUALLY (0x05) to read chunks', async () => {
    const makeReply = (payload) => {
      const pkt = [1, 2 + 1 + payload.length + 2, 0x3e, ...payload];
      const ck = BleSutoAPI._calculateChecksum(pkt, pkt.length);
      pkt.push(ck, 0x00);
      return pkt;
    };

    vi.spyOn(BleSutoAPI, 'isConnected').mockReturnValue(true);
    BleSutoAPI.devAddr = 1;
    BleSutoAPI.systemInfo = { device_id: 0x1230, device_name: 'SUTO S403' };

    const sentCommands = [];
    vi.spyOn(BleSutoAPI, 'writeAndRead').mockImplementation(async (pkt) => {
      const cmd = pkt.slice(2, pkt.length - 2);
      sentCommands.push(Array.from(cmd));

      // Time position cmd [0x03, 0x01, 0x08, startSec, stopSec]
      if (cmd[0] === 0x03 && cmd[1] === 0x01 && cmd[2] === 0x08) {
        const buf = new Uint8Array(8);
        const dv = new DataView(buf.buffer);
        dv.setInt32(0, 0, true); // startPos = 0
        dv.setInt32(4, 1, true); // endPos = 1 (1 record)
        return makeReply(Array.from(buf));
      }
      // Start line cmd [0x03, 0x01, 0x04, startPos]
      if (cmd[0] === 0x03 && cmd[1] === 0x01 && cmd[2] === 0x04) {
        return makeReply([]);
      }
      // VA query cmds [0x09, 0x03, act]
      if (cmd[0] === 0x09) {
        return makeReply([14]);
      }
      // Read continually cmd [0x03, 0x01, 0x05, chunkSize]
      if (cmd[0] === 0x03 && cmd[1] === 0x01 && cmd[2] === 0x05) {
        // Return 1 UI record (28 bytes)
        const rec = new Uint8Array(28);
        const dv = new DataView(rec.buffer);
        dv.setUint32(0, 1700000000, true); // ts
        dv.setFloat32(4, 120.5, true);     // flow
        dv.setFloat32(8, 15.2, true);      // velocity
        dv.setFloat64(12, 1000.0, true);   // cons
        dv.setFloat32(20, 6.5, true);      // press
        dv.setFloat32(24, 25.0, true);     // temp
        return makeReply(Array.from(rec));
      }
      return makeReply([]);
    });

    const result = await BleSutoAPI.readS403Log(1700000000, 1700086400);
    expect(result).toBeDefined();
    expect(result.row_count).toBe(1);
    expect(result.csv_text).toContain('120.5');

    // Verify ACT_GET_LOG_CONTINUALLY (0x05) was used
    expect(sentCommands.some(c => c[0] === 0x03 && c[1] === 0x01 && c[2] === 0x05)).toBe(true);

    vi.restoreAllMocks();
  });
});
