// Unit factors and record layouts match the Swing S461 readers and native S46x reader.
const UNITS = {
  flow: {
    14: ['m\u00b3/h', 1, 1], 15: ['m\u00b3/min', 1 / 60, 1],
    16: ['l/min', 1000 / 60, 1], 17: ['l/s', 1000 / 3600, 1],
    18: ['cfm', 35.3146667 / 60, 2], 83: ['cfs', 35.3146667 / 3600, 1],
    143: ['USG/min', 264.1720524 / 60, 1], 144: ['IG/min', 219.9692483 / 60, 1],
    145: ['bbl/min', 6.2898108 / 60, 1],
  },
  velocity: { 10: ['m/s', 1, 2], 11: ['ft/min', 3.2808399 * 60, 0] },
  consumption: {
    24: ['m\u00b3', 1, 1], 25: ['l', 1000, 0], 26: ['cf', 35.3146667, 1],
    146: ['UG', 264.1720524, 1], 147: ['bbl', 264.1720524 / 42, 1], 148: ['IG', 219.9692483, 1],
  },
  energyFlow: {
    133: ['GJ/h', 1, 2], 134: ['kcal/h', 238845.897, 0], 135: ['Mbtu/h', 947.817, 2],
    136: ['kJ/h', 1000000, 0], 137: ['Btu/h', 947817, 0],
    102: ['kW', 277.8, 1], 121: ['MW', 0.2778, 3],
  },
  energy: {
    138: ['GJ', 1, 1], 139: ['kcal', 238845.897, 1], 140: ['Mbtu', 947.817, 1],
    141: ['kJ', 1000000, 1], 142: ['Btu', 947817, 1],
    105: ['kWh', 277.8, 1], 122: ['MWh', 0.2778, 1],
  },
  temperature: { 1: ['\u00b0C', 1, 1], 2: ['\u00b0F', 1.8, 1] },
};

function uint32(value) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, true);
  return Array.from(bytes);
}

function responseView(bytes, minimum, description) {
  if (bytes.length < minimum) throw new Error(`Incomplete S461/S463 ${description} response`);
  return new DataView(Uint8Array.from(bytes).buffer);
}

function formatTime(seconds) {
  const date = new Date(seconds * 1000);
  const pad = value => String(value).padStart(2, '0');
  return `${pad(date.getUTCDate())}-${pad(date.getUTCMonth() + 1)}-${date.getUTCFullYear()} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
}

export async function readS46xLoggerStatus(sendCommand) {
  const enabled = responseView(await sendCommand(3, 1, 1, [0]), 1, 'logger status').getUint8(0);
  if (enabled > 1) throw new Error(`Invalid S461/S463 logger status: ${enabled}`);
  const count = responseView(await sendCommand(3, 1, 2), 4, 'record count').getUint32(0, true);
  const times = responseView(await sendCommand(3, 1, 3), 8, 'log times');
  const start = times.getUint32(0, true);
  const end = times.getUint32(4, true);
  return {
    enabled: enabled === 1,
    recorded_count: count,
    start_time: start,
    end_time: end,
    package_interval: count > 1 && end > start ? Math.max(1, Math.round((end - start) / (count - 1))) : 1,
  };
}

export async function readS46xLog(sendCommand, model, startTime, stopTime, onProgress) {
  if (![startTime, stopTime].every(value => Number.isInteger(value) && value >= 0 && value <= 0xffffffff) || stopTime <= startTime) {
    throw new Error('Select a valid S461/S463 log time range.');
  }
  onProgress?.(5, { current: 0, total: 0 });
  const positions = responseView(
    await sendCommand(3, 1, 8, [...uint32(startTime), ...uint32(stopTime)]), 8, 'time position'
  );
  const start = positions.getInt32(0, true);
  const end = positions.getInt32(4, true);
  if (start < 0 || end <= start) throw new Error('No recorded log data found in the selected time range on the device.');
  const total = end - start;
  onProgress?.(12, { current: 0, total });

  const setting = async (subtype, action) => responseView(
    await sendCommand(0x0f, subtype, action, [0]), 1, 'setting'
  ).getUint8(0);
  const meterType = await setting(0, 0);
  if (meterType !== 0 && meterType !== 1) throw new Error(`Invalid S461/S463 meter type: ${meterType}`);
  const isFlow = meterType === 0;
  let extended = !isFlow && model === 'S463';
  if (!isFlow && !extended) {
    const status = await setting(3, 0x0b);
    if (status > 1) throw new Error(`Invalid S461 extended energy log setting: ${status}`);
    extended = status === 1;
  }
  const unit = async (kind, subtype, action) => {
    const index = await setting(subtype, action);
    const result = UNITS[kind][index];
    if (!result) throw new Error(`Unsupported ${model} ${kind} unit index: ${index}`);
    return result;
  };
  const flow = await unit('flow', 0, 8);
  const velocity = await unit('velocity', 1, 0x1f);
  const consumption = isFlow || extended ? await unit('consumption', 0, 0x0b) : null;
  const energyFlow = !isFlow ? await unit('energyFlow', 1, 0x1a) : null;
  const energy = !isFlow ? await unit('energy', 1, 0x1d) : null;
  const temperature = !isFlow ? await unit('temperature', 1, 0x23) : null;
  const channel = (name, offset, units, shift = 0) => ({ name, offset, units, shift });
  const channels = isFlow ? [
    channel('Flow', 4, flow), channel('Velocity', 8, velocity),
    channel('Consumption', 12, consumption), channel('Consumption Reverse', 16, consumption),
  ] : [
    channel('Energy Flow', extended ? 20 : 12, energyFlow),
    channel('Heat Total', extended ? 28 : 20, energy),
    channel('Cold Total', extended ? 32 : 24, energy),
    channel('Delta T', extended ? 24 : 16, temperature),
    channel('Flow', 4, flow), channel('Velocity', 8, velocity),
    ...(extended ? [
      channel('Consumption(F)', 12, consumption), channel('Consumption(R)', 16, consumption),
      channel('Temperature Inlet', 36, temperature, temperature[1] === 1.8 ? 32 : 0),
      channel('Temperature Outlet', 40, temperature, temperature[1] === 1.8 ? 32 : 0),
    ] : []),
  ];

  await sendCommand(3, 1, 9, [1, ...uint32(Math.floor(Date.now() / 1000))]);
  await sendCommand(3, 1, 4, uint32(start));
  const recordSize = isFlow ? 20 : extended ? 44 : 28;
  const batchSize = Math.floor(180 / recordSize);
  const rows = [];
  let firstTime;
  let lastTime;
  let interval = 1;
  let received = 0;
  while (received < total) {
    const count = Math.min(batchSize, total - received);
    const bytes = await sendCommand(3, 1, 5, uint32(count));
    if (!bytes.length || bytes.length % recordSize !== 0 || bytes.length > count * recordSize) {
      throw new Error(`Invalid ${model} log batch: received ${bytes.length} bytes for up to ${count} records of ${recordSize} bytes`);
    }
    const view = responseView(bytes, recordSize, 'log batch');
    for (let offset = 0; offset < bytes.length; offset += recordSize) {
      const time = view.getUint32(offset, true);
      if (time < startTime || time > stopTime) continue;
      if (rows.length === 0) firstTime = time;
      if (rows.length === 1) interval = Math.max(1, time - firstTime);
      lastTime = time;
      const values = channels.map(({ offset: field, units: [, factor, precision], shift }) => {
        const value = view.getFloat32(offset + field, true);
        return !Number.isFinite(value) || value === -9999 || value === -8888
          ? '-9999.0' : (value * factor + shift).toFixed(precision);
      });
      rows.push(`${formatTime(time)},${values.join(',')}`);
    }
    received += bytes.length / recordSize;
    onProgress?.(Math.min(95, 15 + Math.round(received / total * 80)), { current: received, total });
    await new Promise(resolve => setTimeout(resolve, 8));
  }
  if (!rows.length) throw new Error('No logger records retrieved in the selected time range.');
  const deviceName = `SUTO_${model}`;
  const header = [
    `${deviceName} Raw Data`, '',
    `Start Date Time,${formatTime(firstTime)}`, `End Date Time,${formatTime(lastTime)}`,
    `Sample Rate(sec),${interval}`, `NO.Of Channels,${channels.length}`, `NO.Of Records,${rows.length}`, '',
    'No.,Channel,Sensor,Unit,Resolution,Location/Measurement Point',
    ...channels.map(({ name, units: [symbol, , precision] }, i) =>
      `${i + 1},${name},${model},${symbol},${precision ? (10 ** -precision).toFixed(precision) : '1'},Location 1/${name}`),
    '', `Date Time,${channels.map(({ name, units: [symbol] }) => `${name} - ${symbol}`).join(',')}`,
  ];
  const result = {
    csv_text: [...header, ...rows, ''].join('\r\n'),
    row_count: rows.length,
    filename: `${deviceName}_Logger_Data.csv`,
  };
  onProgress?.(100, { current: total, total });
  return result;
}
