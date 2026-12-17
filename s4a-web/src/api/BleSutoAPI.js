/**
 * BleSutoAPI.js
 *
 * Web Bluetooth (BLE) Communication Driver for SUTO iTEC sensors & devices.
 * Uses the Web Bluetooth API (navigator.bluetooth) available in Google Chrome,
 * Chromium browsers, and supported WebViews.
 *
 * Allows direct wireless sensor connection and monitoring on macOS, Windows,
 * Linux, and Android without requiring native drivers!
 */

import TauriSutoAPI from './TauriSutoAPI';
import { resolveChannelResolution } from '../util/resolution';
import { isMetadataOnlyDevice } from '../util/platform';
import { readS46xLog, readS46xLoggerStatus } from './s46xLogger';
import commandNames from './sutoCommandNames.json';
import { createCommandLog, formatCommandLog } from './commandLog';

// SUTO Official Hardware Bluetooth Low Energy (BLE) UUID Configurations
// Reference: /Users/ex/project/suto_flutter_series/suto_lib/lib/communication/ble/ble_device.dart
export const SUTO_BLE_CONFIG = {
  // Primary service UUIDs requested in Web Bluetooth optionalServices
  OPTIONAL_SERVICES: [
    // 1. Microchip ISSC Transparent UART (e.g. S401 / S421 / S520 Bluetooth modules)
    '49535343-fe7d-4ae5-8fa9-9fafd205e455',
    // 2. Nordic UART Service (NUS)
    '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
    // 3. TI / HM-10 / CC2541 UART Services (Read service 0xffe0, Write service 0xffe5)
    0xffe0,
    0xffe5,
    '0000ffe0-0000-1000-8000-00805f9b34fb',
    '0000ffe5-0000-1000-8000-00805f9b34fb',
    '0000ffe4-0000-1000-8000-00805f9b34fb',
    '0000ffe9-0000-1000-8000-00805f9b34fb',
    // Generic GATT profiles
    'generic_access',
    'device_information',
  ],

  // Specific hardware communication services for Web Bluetooth requestDevice({ filters })
  // Note: 'generic_access' is restricted on Chrome's filter blocklist, so it remains only in OPTIONAL_SERVICES.
  FILTER_SERVICES: [
    '49535343-fe7d-4ae5-8fa9-9fafd205e455', // Microchip ISSC Transparent UART
    '6e400001-b5a3-f393-e0a9-e50e24dcca9e', // Nordic UART Service (NUS)
    0xffe0,                                  // TI / HM-10 UART
    0xffe5,
    '0000ffe0-0000-1000-8000-00805f9b34fb',
    '0000ffe5-0000-1000-8000-00805f9b34fb',
    '0000ffe4-0000-1000-8000-00805f9b34fb',
    '0000ffe9-0000-1000-8000-00805f9b34fb',
  ],

  // Read / Notify characteristic UUID prefixes (Sensor -> Host)
  READ_NOTIFY_PREFIXES: [
    '49535343-1e4d-4bd9', // Microchip ISSC Transparent UART RX
    'ffe4',                // TI HM-10 Read / Notify
    '6e400003-b5a3-f393', // Nordic NUS TX (Notify)
  ],

  // Write characteristic UUID prefixes (Host -> Sensor)
  WRITE_PREFIXES: [
    '49535343-8841-43f4', // Microchip ISSC Transparent UART TX
    'ffe9',                // TI HM-10 Write
    '6e400002-b5a3-f393', // Nordic NUS RX (Write)
  ],
};

// SUTO Device Model Mapping based on NProtocolHeader.java
export const DEVICE_TYPE_S453 = 0x1014;

export const SUTO_DEVICE_MODELS = {
  403: 'S403',
  [DEVICE_TYPE_S453]: 'S453',
  450: 'S450',
  451: 'S451',
  453: 'S453',
  0x1049: 'S132',
  0x104b: 'S120',
  0x1052: 'DS320',
  0x1053: 'DS330',
  0x1055: 'DS350',
  0x1060: 'DS350-P2',
  0x1061: 'DS350-P4',
  0x1062: 'DS350-P6',
  0x1064: 'S330',
  0x1065: 'S331',
  0x1066: 'S551-P4',
  0x1067: 'S551-P6',
  0x1068: 'S600',
  0x1069: 'S600-1',
  0x106f: 'S600-AC',
  0x1080: 'DP500',
  0x1082: 'DP520',
  0x1203: 'S421',
  0x120e: 'S418-DN8',
  0x120f: 'S418-DN15',
  0x1210: 'S418-DN20',
  0x1211: 'S418-DN25',
  0x1217: 'S415-DN32',
  0x1218: 'S418-DN32',
  0x1219: 'S419-DN32',
  0x122b: 'S418-DN40',
  0x122c: 'S418-DN50',
  0x122d: 'S418V-DN40',
  0x122e: 'S418V-DN50',
  0x1230: 'S403',
  0x1231: 'S423',
  0x1232: 'S403-V',
  0x1233: 'S423-V',
  0x121e: 'S605I',
  0x121f: 'S605C',
  0x1220: 'S606I',
  0x1221: 'S606C',
  0x1300: 'S461',
  0x1302: 'S463',
  0x0001: 'Display TG',
  0x0002: 'FA 300',
  0x0003: 'VA 300',
  0x0004: 'DS 300 Logger',
  0x0005: 'DS 300 Non-Logger',
  0x0006: 'DS 300 Portable',
};

// SUTO DS310 Units Map.
// Mirrors CSLib `CommConst.UNIT_STRING`: index 0 is the custom unit (use the
// ASCII supplied by the device); index 1 is °C, etc.
const SUTO_UNITS = [
  '', '°C', '°F', '%RH', '°Ctd', '°Ftd', 'mg/Kg', 'mg/m³', 'g/Kg', 'g/m³',
  'm/s', 'ft/min', 'Nm/s', 'Nft/min', 'm³/h', 'm³/min', 'l/min', 'l/s',
  'cfm', 'Nm³/h', 'Nm³/min', 'Nl/min', 'Nl/s', 'Ncfm', 'm³', 'l', 'cf',
  'Nm³', 'Nl', 'Ncf', 'ppm[v]', '°Ctd atm', '°Ftd atm', 'Pa', 'hPa',
  'KPa', 'MPa', 'mbar', 'bar', 'PSI', 'mV', 'V', 'uV', 'KV', 'mA', 'A',
  'kg/s', 'kg',
];

// Consumption / counter channels store their value as an integer, not a float
// (CSLib `CommConst.CSCOMM_CONSUMPTION_UNIT_INDEX`).
const CONSUMPTION_UNIT_INDEX = [24, 25, 26, 27, 28, 47];

const BLE_MIN_COMMAND_GAP_MS = 50;
const BLE_MAX_COMMAND_GAP_MS = 300;
const BLE_GAP_BACKOFF_MS = 50;
const BLE_GAP_RECOVERY_RESPONSES = 10;
const MAX_VALUE_SUCCESS_LOGS = 10;
const MAX_POLL_ERROR_LOGS = 10;

class BleResponseTimeoutError extends Error {}

function decodeValue(view, mbType, unitIndex) {
  if (CONSUMPTION_UNIT_INDEX.includes(unitIndex)) {
    return view.getUint32(0, true);
  }
  switch (mbType) {
    case 4:
      return view.getInt32(0, true);
    case 6:
      return view.getUint32(0, true);
    default:
      return view.getFloat32(0, true);
  }
}

export class BleSutoManager {
  constructor() {
    this.device = null;
    this.server = null;
    this.rxChar = null; // Outgoing write characteristic (Host -> Sensor)
    this.txChar = null; // Incoming notify characteristic (Sensor -> Host)
    this.devAddr = 1;
    this.systemInfo = null;
    this.cachedChannels = [];
    this.rxBuffer = [];
    this._bleLock = Promise.resolve();
    this._pendingRxCallback = null;
    this._activePacket = null;
    this._logCommunication = true;
    this._successfulValueCommands = 0;
    this._resetCommandPacing();
    this.historyBuffer = new Map();
    this._isManualDisconnect = false;
    this._reconnectTimer = null;
  }

  isSupported() {
    return (typeof navigator !== 'undefined' && 'bluetooth' in navigator) || TauriSutoAPI.isAvailable();
  }

  getSupportIssue() {
    if (TauriSutoAPI.isAvailable()) {
      return null;
    }
    if (typeof window !== 'undefined' && !window.isSecureContext) {
      return 'Web Bluetooth requires a Secure Context (HTTPS or localhost). Accessing via plain HTTP over LAN (e.g. http://192.168.x.x) disables Bluetooth in the browser. Use HTTPS or localhost.';
    }
    if (typeof navigator === 'undefined' || !('bluetooth' in navigator)) {
      return 'Web Bluetooth is not supported in this browser. Please use Chrome, Edge, or a Chromium-based browser.';
    }
    return null;
  }

  isConnected() {
    return !!(this.server && this.server.connected && this.rxChar);
  }

  getDeviceName() {
    return this.device?.name || 'SUTO BLE Device';
  }

  /**
   * Build Web Bluetooth filters for SUTO hardware services.
   * Each service is placed in its own filter object to achieve logical OR matching.
   */
  buildDeviceFilters() {
    return SUTO_BLE_CONFIG.FILTER_SERVICES.map(service => ({ services: [service] }));
  }

  /**
   * Request Bluetooth device via Chrome native picker and establish connection.
   * By default, filters the device list by SUTO hardware services first.
   * If `options.acceptAll` is true, falls back to unfiltered scan (acceptAllDevices: true).
   *
   * @param {Object} [options]
   * @param {boolean} [options.acceptAll=false] - Whether to show all nearby Bluetooth devices without filter
   */
  async connectBle(options = {}) {
    if (!this.isSupported()) {
      const msg = 'Web Bluetooth is not supported in this browser environment. Please use Google Chrome or a Chromium-based browser.';
      TauriSutoAPI.logClientEvent('ERROR', 'BLE_CONN', msg);
      throw new Error(msg);
    }

    try {
      const useFilter = !options.acceptAll;
      TauriSutoAPI.logClientEvent(
        'INFO',
        'BLE_CONN',
        useFilter
          ? 'Opening Bluetooth device scanner dialog (filtered by SUTO hardware services)...'
          : 'Opening Bluetooth device scanner dialog (unfiltered: showing all nearby devices)...'
      );

      const requestOptions = useFilter
        ? {
            filters: this.buildDeviceFilters(),
            optionalServices: SUTO_BLE_CONFIG.OPTIONAL_SERVICES,
          }
        : {
            acceptAllDevices: true,
            optionalServices: SUTO_BLE_CONFIG.OPTIONAL_SERVICES,
          };

      const device = await navigator.bluetooth.requestDevice(requestOptions);
      return await this._setupGattAndIdentify(device);
    } catch (err) {
      TauriSutoAPI.logClientEvent('ERROR', 'BLE_CONN', `BLE connection failed: ${err.message}`);
      await this.disconnect();
      throw err;
    }
  }

  /**
   * Resume Bluetooth connection to a previously authorized BLE device without
   * prompting the user with the device picker dialog.
   * Utilizes navigator.bluetooth.getDevices() (supported in Chrome 85+).
   *
   * @param {Object} [options]
   * @param {string} [options.deviceId] - Specific Web Bluetooth device ID / UUID to match
   * @param {string} [options.name] - Device name to match
   * @returns {Promise<Object|null>} Device connection info or null if no authorized device was found/resumed
   */
  async resumeBleConnection(options = {}) {
    if (this.isConnected()) {
      return {
        address: this.devAddr,
        device: this.systemInfo?.device_name || this.getDeviceName(),
        name: this.device?.name || this.getDeviceName(),
        serial: this.systemInfo?.serial_number,
        serial_number: this.systemInfo?.serial_number,
        deviceId: this.device?.id,
        device_id: this.systemInfo?.device_id,
        type: 'BLE',
        transport: 'BLE',
      };
    }

    if (typeof navigator === 'undefined' || !navigator.bluetooth || typeof navigator.bluetooth.getDevices !== 'function') {
      const msg = 'Web Bluetooth getDevices() is not supported in this browser environment.';
      TauriSutoAPI.logClientEvent('DEBUG', 'BLE_CONN', msg);
      return null;
    }

    const permittedDevices = await navigator.bluetooth.getDevices().catch(err => {
      TauriSutoAPI.logClientEvent('DEBUG', 'BLE_CONN', `navigator.bluetooth.getDevices() note: ${err.message}`);
      return [];
    });

    if (!Array.isArray(permittedDevices) || permittedDevices.length === 0) {
      TauriSutoAPI.logClientEvent('INFO', 'BLE_CONN', 'No authorized Bluetooth devices found in browser permissions to resume.');
      return null;
    }

    let targetDevice = null;
    if (options.deviceId) {
      targetDevice = permittedDevices.find(d => d.id === options.deviceId);
    }
    if (!targetDevice && options.name) {
      const targetNameLower = options.name.toLowerCase();
      targetDevice = permittedDevices.find(d => d.name && d.name.toLowerCase() === targetNameLower) ||
        permittedDevices.find(d => d.name && (d.name.toLowerCase().includes(targetNameLower) || targetNameLower.includes(d.name.toLowerCase())));
    }
    if (!targetDevice) {
      // Pick first device matching SUTO branding or first authorized device
      targetDevice = permittedDevices.find(d => d.name && (d.name.toLowerCase().includes('suto') || /S\d{3}/i.test(d.name))) ||
        permittedDevices[0];
    }

    if (!targetDevice) {
      return null;
    }

    TauriSutoAPI.logClientEvent(
      'INFO',
      'BLE_CONN',
      `Found authorized BLE device "${targetDevice.name || 'Unnamed'}" (ID: ${targetDevice.id}). Resuming connection...`
    );

    return await this._setupGattAndIdentify(targetDevice);
  }

  /**
   * Schedule auto-reconnect attempt for a disconnected device if not manually disconnected.
   */
  _scheduleAutoReconnect(device) {
    if (this._isManualDisconnect || !device) return;
    if (this._reconnectTimer) clearTimeout(this._reconnectTimer);

    TauriSutoAPI.logClientEvent('INFO', 'BLE_CONN', `Scheduling auto-reconnect for BLE device "${device.name}" in 3s...`);
    this._reconnectTimer = setTimeout(async () => {
      this._reconnectTimer = null;
      if (this._isManualDisconnect || this.isConnected()) return;
      try {
        TauriSutoAPI.logClientEvent('INFO', 'BLE_CONN', `Attempting auto-reconnect to BLE device "${device.name}"...`);
        await this._setupGattAndIdentify(device);
        TauriSutoAPI.logClientEvent('INFO', 'BLE_CONN', `🎉 Auto-reconnected to BLE device "${device.name}"!`);
      } catch (err) {
        TauriSutoAPI.logClientEvent('DEBUG', 'BLE_CONN', `Auto-reconnect attempt note (${err.message}).`);
      }
    }, 3000);
  }

  /**
   * Set up GATT connection, characteristic listeners, and device identification
   * on an acquired BluetoothDevice (from requestDevice or getDevices).
   *
   * @param {BluetoothDevice} device
   * @returns {Promise<Object>} Device connection info
   */
  async _setupGattAndIdentify(device) {
    this._isManualDisconnect = false;
    this._successfulValueCommands = 0;
    this._resetCommandPacing();
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }

    try {
      this.device = device;
      TauriSutoAPI.logClientEvent(
        'INFO',
        'BLE_CONN',
        `Connecting to BLE device: "${device.name || 'Unnamed'}" (ID: ${device.id})`
      );

      device.addEventListener('gattserverdisconnected', () => {
        const command = this._activePacket ? this._describeCommand(this._activePacket) : 'no command in flight';
        TauriSutoAPI.logClientEvent(
          this._isManualDisconnect ? 'INFO' : 'ERROR',
          'BLE_CONN',
          `BLE Device "${device.name}" disconnected (${command})`
        );
        this.server = null;
        this.rxChar = null;
        this.txChar = null;
        if (!this._isManualDisconnect) {
          this._scheduleAutoReconnect(device);
        }
      });

      if (device.gatt?.connected) {
        try {
          device.gatt.disconnect();
          await new Promise(r => setTimeout(r, 100));
        } catch (_) {}
      }

      TauriSutoAPI.logClientEvent('INFO', 'BLE_CONN', 'Connecting to GATT server...');
      const server = await device.gatt.connect();
      this.server = server;
      await new Promise(r => setTimeout(r, 100));

    // Locate serial communication service & characteristics matching SUTO hardware
    let writeChar = null;
    let notifyChar = null;
    const scannedChars = [];

    try {
      const services = await server.getPrimaryServices();
      for (const s of services) {
        try {
          const chars = await s.getCharacteristics();
          for (const c of chars) {
            const u = c.uuid.toLowerCase();
            scannedChars.push({ uuid: u, char: c, properties: c.properties });

            if (!writeChar && SUTO_BLE_CONFIG.WRITE_PREFIXES.some(prefix => u.includes(prefix.toLowerCase()))) {
              writeChar = c;
            }
            if (!notifyChar && SUTO_BLE_CONFIG.READ_NOTIFY_PREFIXES.some(prefix => u.includes(prefix.toLowerCase()))) {
              notifyChar = c;
            }
          }
        } catch (cErr) {
          TauriSutoAPI.logClientEvent('DEBUG', 'BLE_CONN', `Service ${s.uuid} char probe note: ${cErr.message}`);
        }
      }
    } catch (svcErr) {
      TauriSutoAPI.logClientEvent('DEBUG', 'BLE_CONN', `getPrimaryServices note: ${svcErr.message}`);
    }

    // Fallback: If characteristics were not found by prefix, check standard GATT characteristics
    if (!writeChar) {
      writeChar = scannedChars.find(item => item.properties.write || item.properties.writeWithoutResponse)?.char;
    }
    if (!notifyChar) {
      notifyChar = scannedChars.find(item => (item.properties.notify || item.properties.indicate) && item.char !== writeChar)?.char;
    }
    // Single characteristic fallback (for HM-10 0xffe1 dual write/notify)
    if (!notifyChar && writeChar && (writeChar.properties.notify || writeChar.properties.indicate)) {
      notifyChar = writeChar;
    }

    this.rxChar = writeChar;  // Outgoing write characteristic
    this.txChar = notifyChar; // Incoming notify characteristic

    if (!this.rxChar || !this.txChar) {
      throw new Error(
        `Could not identify SUTO RX/TX characteristics on BLE device "${device.name}". ` +
        `Found ${scannedChars.length} characteristic(s). Please verify sensor BLE UART service.`
      );
    }

    // Enable notifications on TX
    await this.txChar.startNotifications();
    this.txChar.addEventListener('characteristicvaluechanged', (e) => {
      const dv = e.target.value;
      const val = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
      if (this._logCommunication) {
        const hex = Array.from(val).map(b => b.toString(16).padStart(2, '0')).join(' ');
        TauriSutoAPI.logClientEvent('DEBUG', 'BLE_RX', `BLE chunk received (${val.length} bytes): ${hex}`);
      }
      for (let i = 0; i < val.length; i++) {
        this.rxBuffer.push(val[i]);
      }
      if (this._pendingRxCallback) {
        this._pendingRxCallback();
      }
    });

    // Brief stabilization pause after starting notifications before issuing commands
    await new Promise(r => setTimeout(r, 150));

    TauriSutoAPI.logClientEvent(
      'INFO',
      'BLE_CONN',
      `🎉 BLE connected and notifications active on "${device.name}"`
    );

    this.systemInfo = await this._identifyDevice();

    return {
      address: this.devAddr,
      device: this.systemInfo.device_name,
      name: device.name || this.systemInfo.device_name,
      serial: this.systemInfo.serial_number,
      serial_number: this.systemInfo.serial_number,
      deviceId: device.id,
      device_id: this.systemInfo.device_id,
      type: 'BLE',
      transport: 'BLE',
    };
    } catch (err) {
      TauriSutoAPI.logClientEvent('ERROR', 'BLE_CONN', `BLE connection failed: ${err.message}`);
      throw err;
    }
  }

  _isDisplayDevice(deviceId = this.systemInfo?.device_id) {
    return [
      0x104b, 0x1052, 0x1053, 0x1055, 0x1060, 0x1061, 0x1062,
      0x1064, 0x1065, 0x1066, 0x1067, 0x1068,
      0x1071, 0x1073, 0x107e, 0x1080, 0x1082, 0x109a, 0x109b,
    ].includes(deviceId)
      || (deviceId >= 0x1069 && deviceId <= 0x106f)
      || (deviceId >= 0x121e && deviceId <= 0x1224);
  }

  async _identifyDevice() {
    this.devAddr = 1;
    let deviceId;
    try {
      const bytes = await this.sendCommand(0x01, 0xff, 0x07);
      if (bytes.length < 2) throw new Error('Device ID response is incomplete');
      deviceId = bytes[0] | (bytes[1] << 8);
    } catch (error) {
      TauriSutoAPI.logClientEvent('ERROR', 'BLE_DISC', `GET_DEVICE_ID failed: ${error.message}`);
      throw error;
    }

    if (this._isDisplayDevice(deviceId)) {
      for (const address of [1, 0]) {
        try {
          const raw = await this.writeAndRead(this._packPacket(address, [0x41]), 2000);
          const payload = this._deframeMultiFrame(raw);
          if (payload.length < 8) throw new Error('Device discovery response is incomplete');
          this.devAddr = raw[0] || 1;
          return this._parseDeviceIdResponse(raw);
        } catch (error) {
          TauriSutoAPI.logClientEvent('WARN', 'BLE_DISC', `Discovery at address ${address} failed: ${error.message}`);
          if (address === 0) throw error;
        }
      }
    }

    const info = {
      device_id: deviceId,
      device_name: SUTO_DEVICE_MODELS[deviceId] || null,
      serial_number: null,
      firmware_version: null,
      hardware_version: null,
    };
    const metadataCommands = [[0x03, 'serial_number'], [0x39, 'firmware_version']];
    if (isMetadataOnlyDevice(deviceId)) metadataCommands.push([0x51, 'device_name']);
    for (const [action, field] of metadataCommands) {
      try {
        const bytes = await this.sendCommand(0x01, 0xff, action);
        if (field === 'serial_number') {
          if (bytes.length < 4) throw new Error('Serial number response is incomplete');
          const data = Uint8Array.from(bytes);
          info[field] = String(new DataView(data.buffer).getUint32(0, true));
        } else if (field === 'firmware_version') {
          info[field] = this._parseFirmwareVersion(bytes);
        } else {
          const value = new TextDecoder().decode(Uint8Array.from(bytes)).trim();
          if (!value) throw new Error(`${field} response is empty`);
          info[field] = value;
        }
      } catch (error) {
        TauriSutoAPI.logClientEvent('WARN', 'BLE_DISC', `Could not read ${field}: ${error.message}`);
      }
    }
    return info;
  }

  _parseFirmwareVersion(bytes) {
    const data = Uint8Array.from(bytes);
    if (data.length > 1) {
      const text = new TextDecoder().decode(data).replace(/\0+$/, '').trim();
      if (text.length > 1 && /^[\x20-\x7e]+$/.test(text)) return text;
    }
    if (data.length !== 1 && data.length !== 4) {
      throw new Error(`Invalid sensor firmware payload (${data.length} bytes)`);
    }
    const version = data.length === 1 ? data[0] : new DataView(data.buffer).getUint32(0, true);
    return (version / 100).toFixed(2);
  }

  /**
   * Parse SUTO Address 0 / Unicast 'A' response into Device Identification and Serial Number.
   * Matches S4ABase.java, CSCOMM_DEVICE_ID.java, and CSCOMMExtend.java:
   *   BusVersion (1 byte)
   *   DeviceIdentification (2 bytes, little-endian)
   *   SoftwareVersion (1 byte)
   *   DeviceSerialNumber (4 bytes, little-endian uint32 formatted as 8-digit decimal string with leading zeros)
   */
  _parseDeviceIdResponse(rawBytes) {
    if (!rawBytes || rawBytes.length < 8) return null;

    let payload = rawBytes;
    // SUTO frame: [addr, frame_len, status/0x3E, busVer, devId_lo, devId_hi, swVer, sn0, sn1, sn2, sn3, checksum, 0x00]
    if (rawBytes.length >= 11 && (rawBytes[2] === 0x3e || rawBytes[2] === 0x00)) {
      payload = rawBytes.slice(3, 11);
    } else if (rawBytes.length >= 8) {
      payload = rawBytes.slice(0, 8);
    }

    const busVersion = payload[0];
    const devId = (payload[1] & 0xff) | ((payload[2] & 0xff) << 8);
    const swVersion = payload[3] & 0xff;
    const rawSn = ((payload[4] & 0xff) | ((payload[5] & 0xff) << 8) | ((payload[6] & 0xff) << 16) | ((payload[7] & 0xff) << 24)) >>> 0;

    // Format SN with 8 digits leading zeros, exactly matching S4ABase.java:
    // String uuid = String.valueOf(deviceID.DeviceSerialNumber);
    // for (int j = 0; j < 8 - uuid.length(); j++) { uuid = "0" + uuid; }
    const snStr = String(rawSn).padStart(8, '0');
    const deviceName = SUTO_DEVICE_MODELS[devId] || (this.device?.name || `SUTO Sensor (0x${devId.toString(16).toUpperCase()})`);
    const swVerF32 = swVersion / 100;

    return {
      serial_number: snStr,
      device_id: devId,
      device_name: deviceName,
      bus_version: busVersion,
      raw_software_version: swVersion,
      software_version_f32: swVerF32,
      firmware_version: `v${swVerF32.toFixed(2)}`,
      hardware_version: 'v1.0',
    };
  }

  async getSystemInfo() {
    if (this.systemInfo) {
      return this.systemInfo;
    }
    return {
      serial_number: null,
      device_id: this.systemInfo?.device_id || 0,
      device_name: this.device?.name || 'SUTO BLE Device',
      firmware_version: this.systemInfo?.firmware_version || 'v1.0',
      hardware_version: 'v1.0',
    };
  }

  async disconnect() {
    this._isManualDisconnect = true;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    TauriSutoAPI.logClientEvent('INFO', 'BLE_CONN', 'Disconnecting BLE session...');
    if (this._pendingRxCallback) {
      try { this._pendingRxCallback(); } catch (_) {}
      this._pendingRxCallback = null;
    }
    this._bleLock = Promise.resolve();

    if (this.server && this.server.connected) {
      try {
        this.server.disconnect();
      } catch (e) {
        console.warn('GATT disconnect error:', e);
      }
    }
    this.server = null;
    this.rxChar = null;
    this.txChar = null;
    this.device = null;
    this.systemInfo = null;
    this.rxBuffer = [];
    this._successfulValueCommands = 0;
    this._resetCommandPacing();
    TauriSutoAPI.logClientEvent('INFO', 'BLE_CONN', 'BLE session closed');
  }

  _resetCommandPacing() {
    this._lastCommandFinishedAt = null;
    this._commandGapMs = BLE_MIN_COMMAND_GAP_MS;
    this._pacedSuccesses = 0;
  }

  _adjustCommandGap(nextGap, reason) {
    this._pacedSuccesses = 0;
    if (nextGap === this._commandGapMs) return;
    TauriSutoAPI.logClientEvent(
      'INFO', 'BLE_PACE',
      `Adaptive BLE command gap: ${this._commandGapMs}ms -> ${nextGap}ms (${reason}; commands are not retried)`
    );
    this._commandGapMs = nextGap;
  }

  /**
   * Send packet over BLE and await reassembled response.
   * Guarantees strict serialization via a Promise mutex lock, preventing
   * concurrent Web Bluetooth GATT collisions that deadlock Chrome's renderer process.
   */
  async writeAndRead(packet, timeoutMs = 3000) {
    const isValueCommand = packet[2] === 0x04 && packet[3] === 0x01 && packet[4] === 0x01;
    if (!this.isConnected()) {
      const error = new Error(this._commandFailureMessage(packet, new Error('BLE device not connected')));
      if (isValueCommand) this._successfulValueCommands = 0;
      if (!isValueCommand || (this._consecutivePollErrors || 0) < MAX_POLL_ERROR_LOGS) {
        this._logCommand({ ...createCommandLog(packet), status: 'FAILED', error: 'BLE device not connected' });
        TauriSutoAPI.logClientEvent('ERROR', 'BLE_RX', error.message);
      }
      throw error;
    }

    const prevLock = this._bleLock;
    let releaseLock;
    this._bleLock = new Promise(resolve => { releaseLock = resolve; });
    let closelySpaced = false;
    let command;
    let logErrors = true;
    let logSuccess = true;

    try {
      await prevLock.catch(() => {});
      logErrors = !isValueCommand || (this._consecutivePollErrors || 0) < MAX_POLL_ERROR_LOGS;
      logSuccess = !isValueCommand || this._successfulValueCommands < MAX_VALUE_SUCCESS_LOGS;
      this._logCommunication = logErrors && logSuccess;
      if (this._lastCommandFinishedAt !== null) {
        const remaining = this._commandGapMs - (Date.now() - this._lastCommandFinishedAt);
        if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
        // Widely spaced polls cannot establish whether a shorter gap is reliable.
        closelySpaced = Date.now() - this._lastCommandFinishedAt <= this._commandGapMs + 10;
      }
      this._activePacket = packet;
      command = createCommandLog(packet);
      if (this._logCommunication) this._logCommand(command);
      const response = await this._executeWriteAndRead(packet, timeoutMs, command);
      const responseError = this._getResponseError(response);
      command.error ||= responseError?.message || null;
      command.status = command.error ? 'FAILED' : 'SUCCESS';
      command.send_state = 'SENT';
      command.rx = command.error ? Array.from(response) : [];
      if (!command.error) command.tx = [];
      if (responseError) {
        this._pacedSuccesses = 0;
      } else if (closelySpaced && ++this._pacedSuccesses >= BLE_GAP_RECOVERY_RESPONSES) {
        this._adjustCommandGap(Math.max(BLE_MIN_COMMAND_GAP_MS, this._commandGapMs - 10), '10 valid closely spaced responses');
      }
      return response;
    } catch (error) {
      if (command) {
        command.status = 'FAILED';
        command.error = error?.message || String(error);
      }
      this._pacedSuccesses = 0;
      if (closelySpaced && error instanceof BleResponseTimeoutError) {
        this._adjustCommandGap(Math.min(BLE_MAX_COMMAND_GAP_MS, this._commandGapMs + BLE_GAP_BACKOFF_MS), 'response timeout after a closely spaced command');
      }
      const message = this._commandFailureMessage(packet, error);
      if (logErrors) TauriSutoAPI.logClientEvent('ERROR', 'BLE_RX', message);
      throw new Error(message, { cause: error });
    } finally {
      if (command) {
        const failed = command.status === 'FAILED';
        if (isValueCommand) {
          this._successfulValueCommands = failed ? 0
            : Math.min(this._successfulValueCommands + 1, MAX_VALUE_SUCCESS_LOGS);
        }
        if (failed ? logErrors : logSuccess) this._logCommand(command);
      }
      if (this._activePacket) this._lastCommandFinishedAt = Date.now();
      this._activePacket = null;
      this._logCommunication = true;
      releaseLock();
    }
  }

  _logCommand(command) {
    const snapshot = { ...command, tx: [...command.tx], rx: [...command.rx] };
    TauriSutoAPI.logClientEvent(
      command.status === 'FAILED' ? 'ERROR' : 'INFO',
      'COMMAND',
      formatCommandLog(snapshot),
      snapshot
    ).catch((error) => {
      console.error('Failed to record command diagnostics:', error);
      window.showAppNotification?.('Command diagnostics', error.message, 'error');
    });
  }

  async sendCommand(cty, scty, act, data = []) {
    const packet = this._packPacket(this.devAddr || 1, [cty, scty, act, ...data]);
    const raw = await this.writeAndRead(packet, 4000);
    try {
      const error = this._getResponseError(raw);
      if (error) throw error;
      return this._deframeMultiFrame(raw);
    } catch (error) {
      const message = this._commandFailureMessage(packet, error);
      TauriSutoAPI.logClientEvent('ERROR', 'BLE_RX', message);
      throw new Error(message, { cause: error });
    }
  }

  _getResponseError(raw) {
    if (!this._isResponseComplete(raw)) return new Error('Incomplete BLE response');
    let offset = 0;
    while (offset < raw.length) {
      const length = raw[offset + 1];
      if (length < (offset === 0 ? 5 : 4) || offset + length > raw.length) {
        return new Error('Invalid BLE response frame');
      }
      const frame = raw.slice(offset, offset + length);
      if (this._calculateChecksum(frame.slice(0, -2)) !== frame[length - 2]) {
        return new Error('BLE response checksum mismatch');
      }
      if (offset === 0 && frame[2] !== 0x3e) {
        return new Error(`Device returned error status: 0x${frame[2].toString(16)}`);
      }
      offset += length;
    }
    return null;
  }

  async _executeWriteAndRead(packet, timeoutMs = 3000, command) {
    if (!this.isConnected()) throw new Error('BLE device not connected');

    if (this._logCommunication) {
      const hex = Array.from(packet).map(b => b.toString(16).padStart(2, '0')).join(' ');
      TauriSutoAPI.logClientEvent('DEBUG', 'BLE_TX', `>> Writing ${packet.length} bytes over BLE: ${hex}`);
    }

    this.rxBuffer = [];
    if (command) command.rx = this.rxBuffer;
    const uint8 = new Uint8Array(packet);

    // BLE MTU chunking (20-byte safe chunks)
    const CHUNK_SIZE = 20;
    for (let i = 0; i < uint8.length; i += CHUNK_SIZE) {
      if (!this.isConnected()) throw new Error('BLE disconnected during transmission');
      const slice = uint8.slice(i, i + CHUNK_SIZE);
      if (command) command.send_state = 'UNCONFIRMED';
      if (this.rxChar.properties.write) {
        await this.rxChar.writeValueWithResponse(slice);
      } else if (this.rxChar.properties.writeWithoutResponse) {
        await this.rxChar.writeValueWithoutResponse(slice);
      } else if (typeof this.rxChar.writeValue === 'function') {
        await this.rxChar.writeValue(slice);
      } else {
        if (command && i === 0) command.send_state = 'NOT_SENT';
        throw new Error('BLE characteristic does not support writing');
      }

      if (i + CHUNK_SIZE < uint8.length) {
        await new Promise(r => setTimeout(r, 15));
      }
    }
    if (command) command.send_state = 'SENT';

    return new Promise((resolve, reject) => {
      let timeoutTimer = null;
      let checkTimer = null;
      let lastLen = 0;
      let lastChunkTime = 0;

      const cleanup = () => {
        if (timeoutTimer) {
          clearTimeout(timeoutTimer);
          timeoutTimer = null;
        }
        if (checkTimer) {
          clearInterval(checkTimer);
          checkTimer = null;
        }
        this._pendingRxCallback = null;
      };

      const checkCompletion = () => {
        if (!this.isConnected()) {
          cleanup();
          reject(new Error('BLE disconnected while awaiting response'));
          return;
        }

        if (this.rxBuffer.length > 0) {
          if (this.rxBuffer.length !== lastLen) {
            lastLen = this.rxBuffer.length;
            lastChunkTime = Date.now();
          }

          // Full multi-frame response complete verification:
          // Returns true only when all chained frames are fully received
          // and the final frame has frameLen < 192 (0xC0).
          if (this._isResponseComplete(this.rxBuffer)) {
            const buf = [...this.rxBuffer];
            cleanup();
            const resHex = this._formatHex(buf);
            if (this._logCommunication) TauriSutoAPI.logClientEvent('INFO', 'BLE_RX', `<< Complete response received (${buf.length} bytes): ${resHex}`);
            resolve(buf);
            return;
          }

          // Quiet period checks (only when packet stopped growing):
          if (lastChunkTime > 0 && this.rxBuffer.length >= 4) {
            const elapsed = Date.now() - lastChunkTime;
            const firstFrameLen = this.rxBuffer[1];
            const isSingleFrame = firstFrameLen < 192;

            // Single frame complete: rxBuffer matches frameLen and no new chunk for >150ms
            if (isSingleFrame && this.rxBuffer.length >= firstFrameLen && elapsed > 150) {
              const buf = [...this.rxBuffer];
              cleanup();
              const resHex = this._formatHex(buf);
              if (this._logCommunication) TauriSutoAPI.logClientEvent('INFO', 'BLE_RX', `<< Complete single frame received (${buf.length} bytes): ${resHex}`);
              resolve(buf);
              return;
            }

            // Multi-frame quiet fallback: if device finished sending all frames
            // but no more chunks arrived for >450ms
            if (!isSingleFrame && elapsed > 450) {
              const buf = [...this.rxBuffer];
              cleanup();
              const resHex = this._formatHex(buf);
              if (this._logCommunication) TauriSutoAPI.logClientEvent('INFO', 'BLE_RX', `<< Multi-frame transfer complete (${buf.length} bytes): ${resHex}`);
              resolve(buf);
              return;
            }
          }
        }
      };

      this._pendingRxCallback = checkCompletion;

      timeoutTimer = setTimeout(() => {
        cleanup();
        if (this.rxBuffer.length > 0) {
          const buf = [...this.rxBuffer];
          if (command && !this._isResponseComplete(buf)) {
            command.error = `Response timeout after ${timeoutMs}ms (partial response)`;
          }
          resolve(buf);
        } else {
          const msg = `BLE Communication timeout: no response within ${timeoutMs}ms`;
          reject(new BleResponseTimeoutError(msg));
        }
      }, timeoutMs);

      // Register both timers before checking a response already buffered during the write.
      checkTimer = setInterval(checkCompletion, 30);
      checkCompletion();
    });
  }

  _isResponseComplete(buf) {
    if (buf.length < 4) return false;
    let offset = 0;
    while (offset < buf.length) {
      if (offset + 2 > buf.length) return false;
      const frameLen = buf[offset + 1];
      if (frameLen < 4) return false;
      const nextOffset = offset + frameLen;
      if (buf.length < nextOffset) return false;
      if (frameLen < 192) return true; // Final frame
      offset = nextOffset;
    }
    return false;
  }

  _formatHex(bytes, maxBytes = 48) {
    if (!bytes || !bytes.length) return '';
    if (bytes.length <= maxBytes) {
      return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join(' ');
    }
    const preview = Array.from(bytes.slice(0, maxBytes)).map(b => b.toString(16).padStart(2, '0')).join(' ');
    return `${preview} ... (${bytes.length} bytes total)`;
  }

  _describeCommand(packet) {
    const payload = Array.from(packet).slice(2, -2);
    const key = payload.slice(0, 3).map(b => b.toString(16).padStart(2, '0')).join(' ');
    const name = payload.length === 1 && payload[0] === 0x41
      ? 'DEVICE_INFORMATION'
      : (commandNames[key] || 'UNKNOWN_COMMAND');
    const format = bytes => `[${Array.from(bytes, b => `0x${b.toString(16).padStart(2, '0')}`).join(', ')}]`;
    return `command ${name}, bytes ${format(payload)}, frame ${format(packet)}`;
  }

  _commandFailureMessage(packet, error) {
    const details = this._describeCommand(packet);
    const message = error?.message || String(error);
    return message.includes(details) ? message : `${message} (${details})`;
  }

  _calculateChecksum(bytes, length = bytes.length) {
    let total = 0;
    const len = Math.min(length, bytes.length);
    for (let i = 0; i < len; i++) {
      total = (total + bytes[i]) & 0xff;
    }
    return ((total ^ 0xff) + 1) & 0xff;
  }

  _packPacket(addr, cmdBytes) {
    const totalLen = 2 + cmdBytes.length + 2;
    const pkt = [addr, totalLen, ...cmdBytes];
    const cksum = this._calculateChecksum(pkt, pkt.length);
    pkt.push(cksum);
    pkt.push(0x00);
    return pkt;
  }

  _deframeMultiFrame(rawBytes) {
    if (!rawBytes || rawBytes.length < 5) throw new Error('Data too short for deframing');

    // Robust SUTO frame synchronization: scan forward to locate frame 0 with valid checksum
    let startOffset = 0;
    while (startOffset + 4 < rawBytes.length) {
      const fl = rawBytes[startOffset + 1];
      if (fl >= 5 && startOffset + fl <= rawBytes.length && rawBytes[startOffset + 2] === 0x3e) {
        const expectedCk = this._calculateChecksum(rawBytes.slice(startOffset, startOffset + fl - 2));
        if (rawBytes[startOffset + fl - 2] === expectedCk) {
          break; // Found synchronized frame 0
        }
      }
      startOffset++;
    }

    if (startOffset + 4 >= rawBytes.length) {
      // Fallback: if no 0x3e byte, check if first byte is valid status
      if (rawBytes[2] !== 0x3e) {
        throw new Error(`Device returned non-success status: 0x${rawBytes[2] ? rawBytes[2].toString(16) : 'unknown'}`);
      }
      startOffset = 0;
    }

    let offset = startOffset;
    let frameIdx = 0;
    const payload = [];

    while (offset < rawBytes.length) {
      if (offset + 2 > rawBytes.length) break;
      const frameLen = rawBytes[offset + 1];
      if (frameLen < 4) break;
      const frameEnd = offset + frameLen;
      if (frameEnd > rawBytes.length) break;

      const frame = rawBytes.slice(offset, frameEnd);
      const expectedCk = this._calculateChecksum(frame.slice(0, frameLen - 2));
      const actualCk = frame[frameLen - 2];
      if (expectedCk !== actualCk) {
        TauriSutoAPI.logClientEvent('WARN', 'BLE_RX', `Frame ${frameIdx} checksum mismatch (expected 0x${expectedCk.toString(16)}, got 0x${actualCk.toString(16)})`);
        break;
      }

      if (frameIdx === 0) {
        if (frame[2] !== 0x3e) break;
        // Skip addr (1) + len (1) + status 0x3E (1)
        for (let i = 3; i < frameLen - 2; i++) {
          payload.push(frame[i]);
        }
      } else {
        // Continuation frames: skip addr (1) + len (1)
        for (let i = 2; i < frameLen - 2; i++) {
          payload.push(frame[i]);
        }
      }

      offset = frameEnd;
      frameIdx++;
    }

    return payload;
  }

  _parseChannelStructs(deframed) {
    const STRUCT_SIZE = 204;
    const channels = [];
    if (!deframed || deframed.length < STRUCT_SIZE) return channels;
    const numStructs = Math.floor(deframed.length / STRUCT_SIZE);

    for (let i = 0; i < numStructs; i++) {
      const off = i * STRUCT_SIZE;
      const logChNo = deframed[off];
      // SUTO logical channel number MUST be in valid range 1..64.
      // Rejects unconfigured (0, 0xFF) and misaligned text bytes (e.g. ASCII 'P' = 80).
      if (typeof logChNo !== 'number' || logChNo < 1 || logChNo > 64) continue;
      const chId = logChNo;

      // Channels with bit 3 of ChOptionalConfig set are hidden/disabled (cs_monitor: & 0x08)
      const chOptionalConfig = deframed[off + 196];
      if ((chOptionalConfig & 0x08) === 0x08) continue;

      const devDesc = this._readUtf8String(deframed, off + 1, 21);
      const sensorDesc = this._readUtf8String(deframed, off + 43, 21);
      const chDesc = this._readUtf8String(deframed, off + 64, 21);
      const unitIndex = deframed[off + 86];
      const unitAscii = this._readUtf8String(deframed, off + 87, 12);
      const mbType = deframed[off + 138];

      // Clean unit resolution: never produce fake 'u0'
      let unit = (unitIndex > 0 && SUTO_UNITS[unitIndex]) ? SUTO_UNITS[unitIndex] : '';
      if (!unit && unitAscii && unitAscii.trim()) {
        unit = unitAscii.trim();
      }

      const rawRes = deframed[off + 85];
      const resolution = resolveChannelResolution({ unit, unit_index: unitIndex, resolution: rawRes });

      // Sensor / channel identity fields (little-endian i32)
      // Matches Rust commands.rs §parse_channel_settings
      const dv = new DataView(new Uint8Array(deframed.slice(off, off + STRUCT_SIZE)).buffer);
      const deviceId = dv.getInt32(99, true);
      const subDeviceId = dv.getInt32(103, true);
      const sensorId = dv.getInt32(107, true);
      const sensorChId = dv.getInt32(111, true);
      const slaverType = deframed[off + 115];
      const slaverAddr = deframed[off + 116];
      const sensorKey = `${slaverType}&${slaverAddr}&${subDeviceId}&${sensorId}`;

      const chName = chDesc || sensorDesc || (devDesc ? `${devDesc} CH${chId}` : `Channel ${chId}`);
      const sDesc = (sensorDesc && sensorDesc !== '451') ? sensorDesc : (devDesc || this.getDeviceName() || chName);

      channels.push({
        channel_id: chId,
        id: chId,
        location_id: 1,
        locationId: 1,
        channel_name: chName,
        name: chName,
        fullName: chName,
        logic_channel_description: chName,
        full_channel_name: chName,
        unit,
        unit_in_ascii: unit,
        unit_index: unitIndex,
        resolution,
        mb_output_value_type: mbType,
        device_description: devDesc || this.getDeviceName(),
        sensor_description: sDesc,
        sensorDescription: sDesc,
        sensor_name: sDesc,
        sensor_id: typeof sensorId === 'number' ? sensorId : 1,
        sensorId: typeof sensorId === 'number' ? sensorId : 1,
        sensor_channel_id: typeof sensorChId === 'number' ? sensorChId : chId,
        sensor_key: sensorKey,
        device_id: typeof deviceId === 'number' ? deviceId : 1,
        sub_device_id: subDeviceId || 0,
        slaver_type: slaverType || 0,
        slaver_addr: slaverAddr || 0,
        active: true,
        selected: true,
      });
    }
    return channels;
  }

  async getChannels(options = {}) {
    if (isMetadataOnlyDevice(this.systemInfo?.device_id)) {
      this.cachedChannels = [];
      TauriSutoAPI.logClientEvent('INFO', 'BLE_CH', 'Metadata-only device; skipping channel discovery');
      return [];
    }
    TauriSutoAPI.logClientEvent('INFO', 'BLE_CH', `Querying channel configuration for address ${this.devAddr}...`);

    // Check device model & firmware version
    const devId = this.systemInfo?.device_id || 0;
    const swVer = this.systemInfo?.software_version_f32
      ?? parseFloat((this.systemInfo?.firmware_version || '1.0').replace(/[^\d.]/g, '') || '1.0');
    // Only S330/S331 with FW >= 1.54 use transformed channels (0x0B) as primary
    const isS330orS331 = (devId === 0x1064 || devId === 0x1065);
    const useTransfOnly = isS330orS331 && swVer >= 1.54;
    const primaryPrefix = useTransfOnly ? 0x0B : 0x02;

    let maxScan = 10;
    if (this._isDisplayDevice()) {
      maxScan = 32;
      try {
        const maxPkt = this._packPacket(this.devAddr, [0x01, 0xFF, 0x23]);
        const maxReply = await this.writeAndRead(maxPkt, 1500);
        const maxDeframed = this._deframeMultiFrame(maxReply);
        if (!maxDeframed?.[0]) throw new Error('Invalid max channel count');
        maxScan = Math.min(64, maxDeframed[0]);
        TauriSutoAPI.logClientEvent('INFO', 'BLE_CH', `Device reported max channel count: ${maxScan}`);
      } catch (error) {
        TauriSutoAPI.logClientEvent('WARN', 'BLE_CH', `Max channel query failed; scanning display channels 1..32: ${error.message}`);
      }
    }

    // 2. Scan channels in batches of 5 matching SUTO protocol / CSLib & Rust desktop
    const scanWithPrefix = async (prefix) => {
      const BATCH = 5;
      const found = [];
      let start = 1;
      let consecutiveEmpty = 0;

      while (start <= maxScan && (found.length === 0 || consecutiveEmpty < 2)) {
        const cnt = Math.min(BATCH, maxScan - start + 1);
        const pkt = this._packPacket(this.devAddr, [0x04, 0x02, prefix, start, cnt]);
        try {
          const rawSetting = await this.writeAndRead(pkt, 5000);
          const deframed = this._deframeMultiFrame(rawSetting);
          const parsed = this._parseChannelStructs(deframed);
          if (parsed.length > 0) {
            consecutiveEmpty = 0;
            for (const ch of parsed) {
              if (!found.some(c => c.channel_id === ch.channel_id)) {
                found.push(ch);
              }
            }
          } else {
            consecutiveEmpty++;
          }
        } catch (err) {
          TauriSutoAPI.logClientEvent('ERROR', 'BLE_CH', `Batch start=${start} query failed: ${this._commandFailureMessage(pkt, err)}`);
          consecutiveEmpty++;
        }
        start += cnt;
      }
      return found;
    };

    let channels = await scanWithPrefix(primaryPrefix);

    // If primary prefix returned no channels, try alternate prefix (e.g. 0x0B or 0x02)
    if (channels.length === 0) {
      const altPrefix = primaryPrefix === 0x0B ? 0x02 : 0x0B;
      TauriSutoAPI.logClientEvent('INFO', 'BLE_CH', `Trying alternate channel prefix 0x${altPrefix.toString(16).padStart(2, '0')}...`);
      channels = await scanWithPrefix(altPrefix);
    }

    // Sort by logical channel id
    channels.sort((a, b) => a.channel_id - b.channel_id);

    // SAFEGUARD: If scan returned 0 channels, but we have cached channels, do NOT wipe them out!
    if (channels.length === 0 && Array.isArray(this.cachedChannels) && this.cachedChannels.length > 0) {
      TauriSutoAPI.logClientEvent('INFO', 'BLE_CH', `Scan yielded 0 channels, preserving ${this.cachedChannels.length} cached channels`);
      return this.cachedChannels;
    }

    // Only synthesize fallback dummy channels if explicitly requested (e.g. mock test harnesses)
    if (channels.length === 0 && options.allowFallback) {
      const devName = this.systemInfo?.device_name || this.getDeviceName();
      channels.push(
        {
          channel_id: 2,
          id: 2,
          location_id: 1,
          locationId: 1,
          channel_name: 'Flow',
          name: 'Flow',
          fullName: 'Flow',
          logic_channel_description: 'Flow',
          full_channel_name: 'Flow',
          unit: 'm³/h',
          unit_in_ascii: 'm³/h',
          unit_index: 14,
          resolution: 1,
          mb_output_value_type: 0,
          device_description: devName,
          sensor_description: 'Flow Sensor',
          sensorDescription: 'Flow Sensor',
          sensor_name: 'Flow Sensor',
          sensor_id: 1,
          sensorId: 1,
          sensor_channel_id: 2,
          sensor_key: '0&0&0&1',
          device_id: 1,
          sub_device_id: 0,
          slaver_type: 0,
          slaver_addr: 0,
          active: true,
          selected: true,
        },
        {
          channel_id: 3,
          id: 3,
          location_id: 1,
          locationId: 1,
          channel_name: 'Consumption',
          name: 'Consumption',
          fullName: 'Consumption',
          logic_channel_description: 'Consumption',
          full_channel_name: 'Consumption',
          unit: 'm³',
          unit_in_ascii: 'm³',
          unit_index: 24,
          resolution: 0,
          mb_output_value_type: 0,
          device_description: devName,
          sensor_description: 'Consumption Sensor',
          sensorDescription: 'Consumption Sensor',
          sensor_name: 'Consumption Sensor',
          sensor_id: 1,
          sensorId: 1,
          sensor_channel_id: 3,
          sensor_key: '0&0&0&1',
          device_id: 1,
          sub_device_id: 0,
          slaver_type: 0,
          slaver_addr: 0,
          active: true,
          selected: true,
        },
        {
          channel_id: 6,
          id: 6,
          location_id: 1,
          locationId: 1,
          channel_name: 'Pressure',
          name: 'Pressure',
          fullName: 'Pressure',
          logic_channel_description: 'Pressure',
          full_channel_name: 'Pressure',
          unit: 'bar',
          unit_in_ascii: 'bar',
          unit_index: 38,
          resolution: 2,
          mb_output_value_type: 0,
          device_description: devName,
          sensor_description: 'Pressure Sensor',
          sensorDescription: 'Pressure Sensor',
          sensor_name: 'Pressure Sensor',
          sensor_id: 1,
          sensorId: 1,
          sensor_channel_id: 6,
          sensor_key: '0&0&0&1',
          device_id: 1,
          sub_device_id: 0,
          slaver_type: 0,
          slaver_addr: 0,
          active: true,
          selected: true,
        }
      );
    }

    this.cachedChannels = channels;
    TauriSutoAPI.logClientEvent(
      'INFO',
      'BLE_CH',
      `Active ${channels.length} BLE channels: ${channels.map(c => `#${c.channel_id} ${c.channel_name} (${c.unit})`).join(', ')}`
    );
    return channels;
  }

  async getMeasurementData() {
    if (isMetadataOnlyDevice(this.systemInfo?.device_id)) return [];
    if (!this.cachedChannels.length) return [];
    const channels = [...this.cachedChannels].sort((a, b) => a.channel_id - b.channel_id);
    const now = Date.now();
    const TIMEOUT_SENTINEL = -9999;

    const makeTimeoutRow = (chConfig) => {
      const chId = chConfig.channel_id;
      const hist = this.historyBuffer.get(chId) || [];
      return {
        channel_id: chId,
        id: chId,
        current_value: TIMEOUT_SENTINEL,
        value: TIMEOUT_SENTINEL,
        status: 'timeout',
        unit: chConfig.unit || '',
        unit_in_ascii: chConfig.unit_in_ascii || chConfig.unit || '',
        resolution: chConfig.resolution ?? 2,
        realStartTime: [now - (hist.length * 1000)],
        pointInterval: [1000],
        measurementData: [hist.slice()],
        min: hist.length ? Math.min(...hist) : 0,
        max: hist.length ? Math.max(...hist) : 0,
      };
    };

    const recordBlePollError = (msg) => {
      this._consecutivePollErrors = (this._consecutivePollErrors || 0) + 1;
      if (this._consecutivePollErrors <= MAX_POLL_ERROR_LOGS) {
        TauriSutoAPI.logClientEvent('WARN', 'BLE_VAL', `BLE poll failed (${this._consecutivePollErrors}/${MAX_POLL_ERROR_LOGS}): ${msg}`);
        if (this._consecutivePollErrors === MAX_POLL_ERROR_LOGS) {
          TauriSutoAPI.logClientEvent('WARN', 'BLE_VAL', `Reached ${MAX_POLL_ERROR_LOGS} consecutive BLE poll errors; suppressing further repeated error logs until connection recovers.`);
        }
      }
    };

    const recordBlePollSuccess = () => {
      if (this._consecutivePollErrors > 0) {
        TauriSutoAPI.logClientEvent('INFO', 'BLE_VAL', `BLE connection restored after ${this._consecutivePollErrors} failed poll(s); live measurements resumed.`);
        this._consecutivePollErrors = 0;
        this._lastReconnectAttemptMs = 0;
      }
    };

    // If BLE GATT disconnected, try periodic auto-reconnect (every 5s)
    if (!this.isConnected()) {
      const lastTry = this._lastReconnectAttemptMs || 0;
      if (this.device && (now - lastTry >= 5000) && typeof this.resumeBleConnection === 'function') {
        this._lastReconnectAttemptMs = now;
        try {
          await this.resumeBleConnection({ deviceId: this.device.id, name: this.device.name });
        } catch (reconnErr) {
          recordBlePollError(`Reconnect failed: ${reconnErr?.message || reconnErr}`);
          return channels.map(makeTimeoutRow);
        }
      } else {
        if (!this.device) {
          recordBlePollError('BLE device not connected');
        }
        return channels.map(makeTimeoutRow);
      }
    }

    // Group configured channels into contiguous or near-contiguous clusters (gap <= 3)
    // exactly matching Rust commands.rs / suto_get_values
    const ranges = [];
    let rStart = channels[0].channel_id;
    let rEnd = channels[0].channel_id;

    for (let i = 1; i < channels.length; i++) {
      const ch = channels[i];
      if (ch.channel_id <= rEnd + 3) {
        rEnd = ch.channel_id;
      } else {
        ranges.push({ start: rStart, count: rEnd - rStart + 1 });
        rStart = ch.channel_id;
        rEnd = ch.channel_id;
      }
    }
    ranges.push({ start: rStart, count: rEnd - rStart + 1 });

    const result = [];
    const VALUE_SIZE = 7;
    let hadError = false;
    let firstErrMsg = null;

    for (const { start, count } of ranges) {
      try {
        // CMD_GET_ONLINE_VAL: [0x04, 0x01, 0x01, start, count]
        const valPkt = this._packPacket(this.devAddr, [0x04, 0x01, 0x01, start, count]);
        const rawVal = await this.writeAndRead(valPkt, 2500);
        const deframed = this._deframeMultiFrame(rawVal);

        for (let i = 0; i < count; i++) {
          const chId = start + i;
          const chConfig = channels.find(c => c.channel_id === chId);
          if (!chConfig) continue; // Skip unconfigured channels in gaps

          const off = i * VALUE_SIZE;
          if (off + VALUE_SIZE > deframed.length) break;

          const view = new DataView(new Uint8Array(deframed.slice(off, off + 4)).buffer);
          const rawValRes = deframed[off + 4];
          const unitIndex = deframed[off + 5];
          const statusByte = deframed[off + 6];

          const mbType = chConfig.mb_output_value_type ?? 0;
          const numeric = decodeValue(view, mbType, unitIndex);

          let status = 'normal';
          let val = numeric;
          if ((statusByte & 0x04) !== 0 || !isFinite(numeric)) {
            status = 'invalid';
            val = null;
          } else if ((statusByte & 0x08) !== 0) {
            status = 'overrange';
          }

          if (!this.historyBuffer.has(chId)) {
            this.historyBuffer.set(chId, []);
          }
          const hist = this.historyBuffer.get(chId);
          if (val !== null && val !== TIMEOUT_SENTINEL && val !== -8888) {
            hist.push(val);
            if (hist.length > 3600) hist.shift();
          }

          const valRes = resolveChannelResolution({
            unit: chConfig.unit,
            unit_index: unitIndex,
            resolution: rawValRes,
          });

          result.push({
            channel_id: chId,
            id: chId,
            current_value: val,
            value: val,
            status,
            unit: chConfig.unit || '',
            unit_in_ascii: chConfig.unit_in_ascii || chConfig.unit || '',
            resolution: valRes,
            realStartTime: [now - (hist.length * 1000)],
            pointInterval: [1000],
            measurementData: [hist.slice()],
            min: hist.length ? Math.min(...hist) : 0,
            max: hist.length ? Math.max(...hist) : 0,
          });
        }
      } catch (pollErr) {
        hadError = true;
        if (!firstErrMsg) firstErrMsg = pollErr?.message || String(pollErr);
        for (const chConfig of channels) {
          if (chConfig.channel_id >= start && chConfig.channel_id < start + count) {
            result.push(makeTimeoutRow(chConfig));
          }
        }
      }
    }

    if (hadError) {
      recordBlePollError(firstErrMsg || 'Communication timeout');
    } else if (result.length > 0) {
      recordBlePollSuccess();
    }

    return result;
  }

  // Decode a NUL-terminated description field as UTF-8, matching CSLib
  // `CSCOMMExtend.byteArrayToUTFStringStopAt0` (`new String(tmp, "UTF-8")`).
  _readUtf8String(buf, start, len) {
    const end = Math.min(start + len, buf.length);
    let stop = start;
    while (stop < end && buf[stop] !== 0) stop++;
    const bytes = Uint8Array.from(buf.slice(start, stop));
    return new TextDecoder('utf-8').decode(bytes).trim();
  }

  /**
   * Query logger status (enabled, recorded count, start/end time, interval) over Web Bluetooth BLE
   */
  async getLoggerStatus() {
    if (!this.isConnected()) return null;
    if (this._getS46xModel()) {
      return readS46xLoggerStatus(this.sendCommand.bind(this));
    }
    try {
      const status = {
        enabled: false,
        recorded_count: 0,
        start_time: null,
        end_time: null,
        package_interval: 1,
      };

      const sendRawCmd = async (cmd) => {
        const pkt = this._packPacket(this.devAddr || 1, cmd);
        const raw = await this.writeAndRead(pkt, 2000);
        return this._deframeMultiFrame(raw);
      };

      const ident = this.systemInfo?.device_id || 0;
      const isS403 = ident === 0x1230 || ident === 0x1231 || ident === 0x1232 || ident === 0x1233 || ident === 403 || ident === 423 ||
        (this.systemInfo?.device_name && (String(this.systemInfo.device_name).toLowerCase().includes('403') || String(this.systemInfo.device_name).toLowerCase().includes('423'))) ||
        (this.systemInfo?.model && (String(this.systemInfo.model).toLowerCase().includes('403') || String(this.systemInfo.model).toLowerCase().includes('423')));

      // 1. Log enable (CTY_LOGGER 0x03, SCTY_LOG 0x01, ACT_GSET_LOG_EN 0x01)
      try {
        const enCmd = isS403 ? [0x03, 0x01, 0x01, 0x00, 0x00] : [0x03, 0x01, 0x01];
        const res = await sendRawCmd(enCmd);
        if (res && res.length > 0) {
          status.enabled = res[0] === 1;
        }
      } catch (_) {}

      // 2. Log recorded count (ACT_GET_LOG_RECORDED_NUM 0x02)
      try {
        const res = await sendRawCmd([0x03, 0x01, 0x02]);
        if (res && res.length >= 4) {
          const dv = new DataView(new Uint8Array(res).buffer);
          status.recorded_count = dv.getUint32(0, true);
        }
      } catch (_) {}

      // 3. Log start and end time (ACT_GET_LOG_START_END_TIME 0x03)
      try {
        const res = await sendRawCmd([0x03, 0x01, 0x03]);
        if (res && res.length >= 8) {
          const dv = new DataView(new Uint8Array(res).buffer);
          status.start_time = dv.getUint32(0, true);
          status.end_time = dv.getUint32(4, true);
        }
      } catch (_) {}

      // 4. Log sample rate / package interval
      try {
        const intCmd = isS403 ? [0x03, 0x02, 0x04] : [0x03, 0x01, 0x02];
        const res = await sendRawCmd(intCmd);
        if (res && res.length >= 4) {
          const dv = new DataView(new Uint8Array(res).buffer);
          status.package_interval = dv.getUint32(0, true);
        }
      } catch (_) {}

      return status;
    } catch (err) {
      console.warn('[BleSutoAPI] getLoggerStatus failed:', err);
      return null;
    }
  }

  /**
   * Read logged data from S403/S423 device memory over Web Bluetooth BLE
   * @param {number} startTime Unix timestamp in seconds
   * @param {number} stopTime Unix timestamp in seconds
   * @param {Function} [onProgress] Optional callback `(percent, { current, total }) => void`
   * @returns {Promise<{csv_text: string, row_count: number, filename: string}>}
   */
  async readS403Log(startTime, stopTime, onProgress) {
    if (!this.isConnected()) throw new Error('BLE device not connected');
    onProgress?.(5, { current: 0, total: 0 });

    const addr = this.devAddr || 1;
    const modelLabel = this.systemInfo?.model || 'S403';
    const devName = `SUTO_${modelLabel.replace(/[^a-zA-Z0-9_]/g, '_')}`;

    // 1. Get Log Time Position ([0x03, 0x01, 0x08, start(4), stop(4)])
    const startSec = Math.floor(startTime);
    const stopSec = Math.floor(stopTime);
    const posCmd = [0x03, 0x01, 0x08];
    const sBuf = new Uint8Array(4);
    new DataView(sBuf.buffer).setUint32(0, startSec, true);
    const eBuf = new Uint8Array(4);
    new DataView(eBuf.buffer).setUint32(0, stopSec, true);
    posCmd.push(...sBuf, ...eBuf);

    const posPkt = this._packPacket(addr, posCmd);
    const posRaw = await this.writeAndRead(posPkt, 3500);
    const posPayload = this._deframeMultiFrame(posRaw);
    if (!posPayload || posPayload.length < 8) {
      throw new Error(`Invalid time position response from ${modelLabel} device`);
    }
    const posDv = new DataView(new Uint8Array(posPayload).buffer);
    const startPos = posDv.getInt32(0, true);
    const endPos = posDv.getInt32(4, true);

    if (endPos <= startPos || startPos < 0) {
      throw new Error('No recorded log data found in the selected time range on the device.');
    }

    const sizeToRead = endPos - startPos;
    onProgress?.(12, { current: 0, total: sizeToRead });

    // 2. Set Continually Start Line ([0x03, 0x01, 0x04, start_pos(4)])
    const startLineCmd = [0x03, 0x01, 0x04];
    const slBuf = new Uint8Array(4);
    new DataView(slBuf.buffer).setUint32(0, startPos, true);
    startLineCmd.push(...slBuf);
    const slPkt = this._packPacket(addr, startLineCmd);
    await this.writeAndRead(slPkt, 2500);

    // 3. Query S403/S423 units & bidirectional flag
    const queryVaCmd = async (act) => {
      try {
        const pkt = this._packPacket(addr, [0x09, 0x03, act]);
        const raw = await this.writeAndRead(pkt, 1500);
        return this._deframeMultiFrame(raw);
      } catch (_) {
        return null;
      }
    };

    const flowUnitRes = await queryVaCmd(0x09);
    const flowUnitIdx = (flowUnitRes && flowUnitRes[0] > 0 && flowUnitRes[0] !== 255) ? flowUnitRes[0] : 14;

    const velUnitRes = await queryVaCmd(0x65);
    const velUnitIdx = (velUnitRes && velUnitRes[0] > 0 && velUnitRes[0] !== 255) ? velUnitRes[0] : 10;

    const consUnitRes = await queryVaCmd(0x67);
    const consUnitIdx = (consUnitRes && consUnitRes[0] > 0 && consUnitRes[0] !== 255) ? consUnitRes[0] : 24;

    const pressUnitRes = await queryVaCmd(0x0B);
    const pressUnitIdx = (pressUnitRes && pressUnitRes[0] > 0 && pressUnitRes[0] !== 255) ? pressUnitRes[0] : 35;

    const tempUnitRes = await queryVaCmd(0x69);
    const tempUnitIdx = (tempUnitRes && tempUnitRes[0] > 0 && tempUnitRes[0] !== 255) ? tempUnitRes[0] : 1;

    const biRes = await queryVaCmd(0x11);
    const supportsBi = Boolean(biRes && (biRes[0] & 0x01) !== 0);

    const flowUnitStr = SUTO_UNITS[flowUnitIdx] || 'm³/h';
    const velUnitStr = SUTO_UNITS[velUnitIdx] || 'm/s';
    const consUnitStr = SUTO_UNITS[consUnitIdx] || 'm³';
    const pressUnitStr = SUTO_UNITS[pressUnitIdx] || 'bar';
    const tempUnitStr = SUTO_UNITS[tempUnitIdx] || '°C';

    // 4. Continually read records (UI_LEN = 28 bytes, BI_LEN = 44 bytes)
    const UI_LEN = 28;
    const BI_LEN = 44;
    // Over BLE GATT, keep chunk size modest (5-8 records) to ensure packet stability
    const batchSize = supportsBi ? 5 : 8;

    const records = [];
    let offset = 0;
    let detectedBi = null;

    while (offset < sizeToRead) {
      const chunkSize = Math.min(sizeToRead - offset, batchSize);
      // ACT_GET_LOG_CONTINUALLY (0x05)
      const readCmd = [0x03, 0x01, 0x05];
      const cBuf = new Uint8Array(4);
      new DataView(cBuf.buffer).setUint32(0, chunkSize, true);
      readCmd.push(...cBuf);

      const rPkt = this._packPacket(addr, readCmd);
      const raw = await this.writeAndRead(rPkt, 4000);
      const payload = this._deframeMultiFrame(raw);

      if (detectedBi === null) {
        detectedBi = supportsBi
          && payload.length >= BI_LEN
          && payload.length % BI_LEN === 0
          && (payload.length === chunkSize * BI_LEN || payload.length % UI_LEN !== 0);
      }
      const useBi = detectedBi;
      const recordLen = useBi ? BI_LEN : UI_LEN;

      if (payload.length < recordLen) {
        break;
      }

      const chunkCount = Math.floor(payload.length / recordLen);
      const dv = new DataView(new Uint8Array(payload).buffer);

      for (let i = 0; i < chunkCount; i++) {
        const off = i * recordLen;
        const ts = dv.getUint32(off, true);
        const flow = dv.getFloat32(off + 4, true);
        const velocity = dv.getFloat32(off + 8, true);
        const cons = dv.getFloat64(off + 12, true);

        if (useBi) {
          const flowRev = dv.getFloat32(off + 20, true);
          const velocityRev = dv.getFloat32(off + 24, true);
          const consRev = dv.getFloat64(off + 28, true);
          const press = dv.getFloat32(off + 36, true);
          const temp = dv.getFloat32(off + 40, true);
          records.push({ ts, flow, velocity, cons, flowRev, velocityRev, consRev, press, temp });
        } else {
          const press = dv.getFloat32(off + 20, true);
          const temp = dv.getFloat32(off + 24, true);
          records.push({ ts, flow, velocity, cons, flowRev: -9999.0, velocityRev: -9999.0, consRev: -9999.0, press, temp });
        }
      }

      offset += chunkCount;
      const pct = Math.min(95, 15 + Math.round((offset / Math.max(1, sizeToRead)) * 80));
      onProgress?.(pct, { current: Math.min(offset, sizeToRead), total: sizeToRead });

      // Yield event loop so UI progress updates
      await new Promise((r) => setTimeout(r, 8));

      if (chunkCount < chunkSize) {
        break;
      }
    }

    if (records.length === 0) {
      throw new Error('No logger records retrieved from device');
    }

    const isBiOutput = Boolean(detectedBi);
    const firstTs = records[0].ts;
    const lastTs = records[records.length - 1].ts;
    const interval = records.length > 1 ? Math.max(1, records[1].ts - records[0].ts) : 1;

    const pad2 = (n) => String(n).padStart(2, '0');
    const formatS4aTimeStr = (sec) => {
      if (!sec || sec <= 0) return '01-01-1970 00:00:00';
      const d = new Date(sec * 1000);
      return `${pad2(d.getUTCDate())}-${pad2(d.getUTCMonth() + 1)}-${d.getUTCFullYear()} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
    };

    const fmtF32 = (v, dec) => (isNaN(v) || !isFinite(v) || v <= -8000.0 ? '-9999.0' : v.toFixed(dec));
    const fmtF64 = (v) => (isNaN(v) || !isFinite(v) || v <= -8000.0 ? '-9999.0' : Math.round(v).toString());

    const csvLines = [];
    csvLines.push(`${devName} Raw Data`);
    csvLines.push('');
    csvLines.push(`Start Date Time,${formatS4aTimeStr(firstTs)}`);
    csvLines.push(`End Date Time,${formatS4aTimeStr(lastTs)}`);
    csvLines.push(`Sample Rate(sec),${interval}`);
    csvLines.push(`NO.Of Channels,${isBiOutput ? 8 : 5}`);
    csvLines.push(`NO.Of Records,${records.length}`);
    csvLines.push('');
    csvLines.push('No.,Channel,Sensor,Unit,Resolution,Location/Measurement Point');
    csvLines.push(`1,Flow,${modelLabel},${flowUnitStr},0.1,Location 1/Flow`);
    csvLines.push(`2,Velocity,${modelLabel},${velUnitStr},0.01,Location 1/Velocity`);
    csvLines.push(`3,Consumption,${modelLabel},${consUnitStr},1,Location 1/Consumption`);
    csvLines.push(`4,Pressure,${modelLabel},${pressUnitStr},0.01,Location 1/Pressure`);
    csvLines.push(`5,Temperature,${modelLabel},${tempUnitStr},0.1,Location 1/Temperature`);
    if (isBiOutput) {
      csvLines.push(`6,Flow Reverse,${modelLabel},${flowUnitStr},0.1,Location 1/Flow Reverse`);
      csvLines.push(`7,Velocity Reverse,${modelLabel},${velUnitStr},0.01,Location 1/Velocity Reverse`);
      csvLines.push(`8,Consumption Reverse,${modelLabel},${consUnitStr},1,Location 1/Consumption Reverse`);
    }
    csvLines.push('');

    if (isBiOutput) {
      csvLines.push(`Date Time,Flow - ${flowUnitStr},Velocity - ${velUnitStr},Consumption - ${consUnitStr},Pressure - ${pressUnitStr},Temperature - ${tempUnitStr},Flow Reverse - ${flowUnitStr},Velocity Reverse - ${velUnitStr},Consumption Reverse - ${consUnitStr}`);
    } else {
      csvLines.push(`Date Time,Flow - ${flowUnitStr},Velocity - ${velUnitStr},Consumption - ${consUnitStr},Pressure - ${pressUnitStr},Temperature - ${tempUnitStr}`);
    }

    for (const r of records) {
      const dt = formatS4aTimeStr(r.ts);
      if (isBiOutput) {
        csvLines.push(`${dt},${fmtF32(r.flow, 1)},${fmtF32(r.velocity, 2)},${fmtF64(r.cons)},${fmtF32(r.press, 2)},${fmtF32(r.temp, 1)},${fmtF32(r.flowRev, 1)},${fmtF32(r.velocityRev, 2)},${fmtF64(r.consRev)}`);
      } else {
        csvLines.push(`${dt},${fmtF32(r.flow, 1)},${fmtF32(r.velocity, 2)},${fmtF64(r.cons)},${fmtF32(r.press, 2)},${fmtF32(r.temp, 1)}`);
      }
    }

    return {
      csv_text: csvLines.join('\r\n'),
      row_count: records.length,
      filename: `${devName}_Logger_Data.csv`,
    };
  }

  /**
   * Identify S46x devices even when discovery fell back to the advertised name.
   */
  _getS46xModel() {
    const id = Number(this.systemInfo?.device_id);
    if (id === 0x1302 || id === 463) return 'S463';
    if (id === 0x1300 || id === 461) return 'S461';
    const name = [this.systemInfo?.device_name, this.systemInfo?.model, this.device?.name].filter(Boolean).join(' ');
    const match = name.match(/\bS\s?(461|463)(?!\d)/i);
    return match ? `S${match[1]}` : null;
  }

  /** Read S461/S463 flow or energy logs using their model-specific layouts. */
  async readS461Log(startTime, stopTime, onProgress) {
    if (!this.isConnected()) throw new Error('BLE device not connected');
    const model = this._getS46xModel();
    if (!model) throw new Error('An identified S461/S463 device is required to read S46x logs.');
    return readS46xLog(this.sendCommand.bind(this), model, startTime, stopTime, onProgress);
  }
}

export const BleSutoAPI = new BleSutoManager();
export default BleSutoAPI;
