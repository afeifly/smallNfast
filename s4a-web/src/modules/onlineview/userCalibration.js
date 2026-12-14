import TauriSutoAPI from '../../api/TauriSutoAPI';
import { UNIT_STRING } from '../../analysis/MeasurementUnit';

const delay = () => new Promise((resolve) => setTimeout(resolve, 150));

function checkCancelled(signal) {
  if (signal?.aborted) throw new Error('Calibration operation was cancelled.');
}

async function command(cty, scty, act, data = [], signal) {
  checkCancelled(signal);
  if (TauriSutoAPI.getActiveTransport() !== 'BLE' || !TauriSutoAPI.isConnected()) {
    throw new Error('A connected BLE device is required.');
  }
  const result = await TauriSutoAPI.sendCommand(cty, scty, act, data);
  if (!Array.isArray(result)) throw new Error('Invalid device response.');
  await delay();
  checkCancelled(signal);
  return result;
}

function byte(data) {
  if (data.length < 1) throw new Error('Incomplete device response.');
  return data[0];
}

function floats(data, count) {
  if (data.length < count * 4) throw new Error('Incomplete device response.');
  const view = new DataView(Uint8Array.from(data).buffer);
  return Array.from({ length: count }, (_, i) => {
    const value = view.getFloat32(i * 4, true);
    if (!Number.isFinite(value)) throw new Error('Invalid numeric value received from device.');
    return value;
  });
}

function encodeFloats(values) {
  const bytes = new Uint8Array(values.length * 4);
  const view = new DataView(bytes.buffer);
  values.forEach((value, i) => {
    view.setFloat32(i * 4, value, true);
    if (!Number.isFinite(view.getFloat32(i * 4, true))) {
      throw new Error('Calibration value is outside the device range.');
    }
  });
  return Array.from(bytes);
}

async function va(act, data = [], signal) {
  return command(0x09, 0x03, act, data, signal);
}

async function getCoefficient(signal) {
  const [coefficient] = floats(await va(0x92, [0], signal), 1);
  if (coefficient <= 0) throw new Error('Invalid velocity-to-flow coefficient.');
  return coefficient;
}

function flowUnitName(index, temperature, pressure, isVacuum) {
  if (![14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 46, 52, 53].includes(index)) {
    throw new Error(`Unsupported flow unit: ${index}.`);
  }
  const normal = index >= 19 && index <= 23;
  const mass = [46, 52, 53].includes(index);
  const standard = Math.abs(temperature - 20) < 0.02 && Math.abs(pressure - 1000) < 0.01;
  return `${normal ? 'N' : (standard && !mass && !isVacuum ? 'S' : '')}${UNIT_STRING[index]}`;
}

export async function loadUserCalibration(signal, isVacuum = false) {
  const unitIndex = byte(await va(0x09, [], signal));
  const [temperature] = floats(await va(0x14, [], signal), 1);
  const [pressure] = floats(await va(0x12, [], signal), 1);
  const unit = flowUnitName(unitIndex, temperature, pressure, isVacuum);
  const bidirectional = (byte(await va(0x11, [], signal)) & 1) !== 0;
  const enabled = byte(await va(0x90, [], signal)) !== 0;
  const count = byte(await va(0x28, [4], signal));
  if (count > 15) throw new Error(`Invalid calibration point count: ${count}.`);
  let points = [];
  if (count > 0) {
    const coefficient = await getCoefficient(signal);
    const reference = floats(await va(0x3e, [4, count], signal), count);
    const actual = floats(await va(0x2a, [4, count], signal), count);
    points = reference.map((value, i) => ({
      actual: actual[i] / coefficient,
      reference: value / coefficient,
    }));
  }
  return { unitIndex, unit, bidirectional, enabled, points };
}

export async function readCalibrationFlow(bidirectional, signal) {
  const reverse = bidirectional && (byte(await va(0x78, [], signal)) & 1) !== 0;
  const [value] = floats(await command(0x04, 0x01, 0x01, [reverse ? 0x1b : 0x02, 1], signal), 1);
  if (value === -8888 || value === -9999) throw new Error('Device flow reading is invalid.');
  return value;
}

export async function setUserCalibrationEnabled(enabled, signal) {
  try {
    await va(0x91, [enabled ? 1 : 0], signal);
  } catch (error) {
    throw new Error(`The calibration enable state may have changed. Reload and verify the device. ${error.message}`, { cause: error });
  }
}

export async function writeUserCalibration(points, enabled, signal) {
  if (points.length < 2 || points.length > 15) throw new Error('Two to fifteen calibration points are required.');
  const ordered = [...points].sort((a, b) => a.reference - b.reference);
  if (ordered.some((point) => !Number.isFinite(point.actual) || !Number.isFinite(point.reference))) {
    throw new Error('Calibration values must be finite numbers.');
  }
  for (let i = 0; i < ordered.length; i++) {
    for (let j = 0; j < i; j++) {
      if (Math.abs(ordered[i].actual - ordered[j].actual) + 1e-9 < 0.1) {
        throw new Error('Actual flow values must differ by at least 0.1.');
      }
    }
  }
  const coefficient = await getCoefficient(signal);
  const reference = encodeFloats(ordered.map((point) => point.reference * coefficient));
  const actual = encodeFloats(ordered.map((point) => point.actual * coefficient));
  const slopes = [];
  const offsets = [];
  for (let i = 1; i < ordered.length; i++) {
    const current = ordered[i];
    const previous = ordered[i - 1];
    const slope = (current.reference - previous.reference) / (current.actual - previous.actual);
    slopes.push(slope);
    offsets.push((current.reference - slope * current.actual) * coefficient);
  }
  const coefficients = encodeFloats([...slopes, ...offsets]);
  try {
    await va(0x29, [4, ordered.length], signal);
    await va(0x3f, [4, ordered.length, ...reference], signal);
    await va(0x2b, [4, ordered.length, ...actual], signal);
    await va(0x64, [4, slopes.length, ...coefficients], signal);
    await setUserCalibrationEnabled(enabled, signal);
  } catch (error) {
    throw new Error(`Calibration may have been partially written. Reload and verify the device before retrying. ${error.message}`, { cause: error });
  }
}
