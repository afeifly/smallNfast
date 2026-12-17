# s4a-web

A React + Vite web application for visualising time-series data from CSD, CSV or STDB files, or a live device API.

---

## Getting Started

```bash
npm install

# Mock mode — uses built-in fake data (no device / no file needed)
npm run dev

# CSD mode — reads real .csd binary files via pure JavaScript parser
npm run dev:csd

# Real API mode — connects to a live device server
VITE_API_HOST=http://192.168.1.1 npm run dev
```

---

## Data Modes

| Mode | Env flag | Data source |
|---|---|---|
| **Mock** | `VITE_USE_MOCK=true` | `MockAPI.js` — hardcoded fake data |
| **CSD** | `VITE_USE_CSD=true` | `CsdAPI.js` — Pure JavaScript parser reads a `.csd` file the user picks |
| **Real** | _(neither)_ | `RealAPI` — HTTP calls to a live device |

In **CSD mode** an **Open CSD File** prompt is shown (or folder icon in the top header). Click it to open a `.csd` file. The application auto-refreshes once the file is parsed.

### STDB files

File Analyze accepts S332 `.stdb` snapshots with the `S332DBOF` header and SQLite data starting at byte 64. Choose a recording session to analyze; the newest session is listed first and preselected. If there are no recordings, the list is empty and no session can be opened. Use **Show Detail** to inspect metadata, sensors and channels for the selected recording before opening it. The database is read-only: the application reads file slices in a worker and never writes to the original STDB file. Use a complete, checkpointed database snapshot; separate SQLite WAL files are not read.

STDB supports file details, charts, tables, compressor analysis and CSV/Excel export of the selected session (all channels and records). Use **Append File** to add another recording from the same STDB or choose another STDB file. Sessions must have the same sample interval; matching channels are combined only when their device, sensor and channel identities, names and units match and their sample times do not overlap. Overlapping recordings retain separate channels and rows. Compressor analysis is unavailable for combined sessions. Reselecting a source through the other-file picker may allow the same recording to be appended again.

Exports include all channels and records in the combined view, create separate files and do not change the STDB sources. Large exports require a browser with streaming file-save support; Excel exports are also subject to its worksheet row limit. Data Studio, consumption reports and CSD export are currently unavailable for STDB.

### Device initialization

BLE connections (native desktop and Web Bluetooth) send `GET_DEVICE_ID` first; the editable advertised name is display-only, not used to select the initialization path. Standalone sensors and all unknown IDs skip `A`, `GET_MAX_CHANNELS` and `GET_CHANNEL_COUNT`, and scan channel settings in the range 1–10. S453 hardware ID is `0x1014` (decimal `4116`). Ten is a scan limit, not a reported channel count. Serial and firmware use individual system-info queries; unavailable metadata is not invented. A failed or incomplete initial ID query reports an error instead of guessing a display profile.

Display firmware retains the numeric byte from `A`, divided by 100. Sensor firmware comes from `GET_FIRMWARE_VERSION`: numeric single-byte or little-endian four-byte replies are divided by 100 (`64 00 00 00` becomes `1.00`, not `d`). Existing printable text-version replies remain supported. Empty or malformed payloads are reported instead of displaying guessed firmware.

Native live polling follows the same sensor/unknown profile even when no channel descriptors are cached: it reads values for channels 1–10 without probing channel counts. S461/S463 use local model names and do not query the unsupported device-name or calibration-date commands. Unknown IDs only attempt basic serial/firmware metadata, not device-name or calibration-date queries.

Only explicitly recognized display devices, including S120 (`0x104B`), S330/S331, S551, S600/S601/S602, S605/S606 and DP500/520, retain `A` discovery for serial and firmware and query the maximum channel count. Display devices use local model names rather than sensor-specific name/firmware queries. Native USB/Ethernet discovery still starts with `A`; their channel scans use the same ID-based display versus sensor/unknown distinction. Logger selection and calibration eligibility are unchanged.

S450, S451 and S453 are metadata-only devices. `METADATA_ONLY_DEVICE_IDS` contains model-number IDs `450`, `451`, `453` and S453 hardware ID `0x1014`. They show device ID, name, serial and firmware without requesting channel configuration or polling live values, even if stale channels are cached. Online View labels them **METADATA ONLY** and hides polling controls. BLE still starts with `GET_DEVICE_ID`, never `A` for these IDs; metadata reads do not request calibration date. Explicit Shift-click calibration remains available. S403/S423 remain normal sensors with channel discovery and live-value polling. These profiles apply after BLE service discovery succeeds; they cannot prevent a device disconnecting during GATT service discovery.

### Online values

Online View displays numeric values using each channel's resolution (for example `960.200` at three decimal places). Missing, invalid or non-finite numeric values display as `--.-`, as do the exact sentinel values `-9999` (including communication timeouts) and `-8888`. An unusable numeric live sample produces an `ONLINE_VAL` warning with the device, channel, received value and measurement status. Repeated unusable samples for that channel are suppressed until a numeric reading returns. A successful command does not necessarily mean its measurements are valid.

### User calibration

For an S401, S421, S403 or S423 connected over BLE, Shift-click its serial number in Online View to open user calibration. S421 (`0x1203`, decimal `4611`) uses the same standalone-sensor and user-calibration handling as S401. S403/S423 variants are recognized by ID; S401 requires a matching model name or model number. Add two to fifteen actual/reference flow points and confirm **Save to device**. Changes to points or the calibration switch are staged until saved; the switch can also be changed directly when the displayed points match the device. Background live polling pauses while the dialog is open and resumes according to its previous state after closing; the dialog continues reading calibration flow. Use **Close** to dismiss the dialog (Escape and backdrop clicks do not close it). Closing the dialog does not change the device. If a write fails, reload and verify the device's calibration before retrying. No calibration data is uploaded.

S450, S451 and S453 can also open this dialog by model name or model number. They currently use the same calibration commands as S401; compatibility has not been verified on hardware. If loading fails, the error is displayed and no calibration is written. Check device compatibility and existing calibration before saving.

### Command diagnostics

Live-value polling logs the first ten successful `GET_ONLINE_VALUES` commands per device connection, then suppresses routine command and TX/RX entries while measurements continue. A failed value command reopens the window for another ten successes and retains its full failure details, subject to the existing ten-consecutive-poll-error limit. Setup, metadata, calibration and write commands remain fully logged. This applies to Web BLE and native desktop polling (including LAN clients).

New diagnostic entries use local time with milliseconds and an explicit UTC offset, for example `2026-12-17 10:39:04.392 +08:00`. Native logs (including the log file and LAN clients) use the native host's timezone; browser-only logs use the browser's timezone. Displayed and copied entries retain that offset. Existing log entries are not rewritten.

In **System & Diagnostic Logs**, choose **Commands Only** for a newest-first view of SUTO protocol transactions (Web BLE and native desktop transports). Each command updates from RUNNING to SUCCESS or FAILED. Success requires a complete response with valid checksums and a successful device status. Failed entries show the full requested TX frame, exact RX bytes (including partial responses), and the reason. Unsent and unconfirmed transmissions are marked separately from no response. Successful entries stay compact; **Copy All** includes failure details. This view does not send commands or retry them.

### S461/S463 BLE logger downloads

Readout exports S461/S463 logs as S4A CSV using the device's meter type: flow logs contain four channels (20-byte records), basic energy logs six channels (28-byte records), and extended energy logs ten channels (44-byte records). S463 energy logs always use the extended layout; S461 queries the extended-log setting. Unit queries use the S46x commands, not the S403 calibration commands, and values are converted to the configured units. Only settings required by the selected layout are queried. Downloads apply timestamp compensation and read the selected range in small batches with progress updates. Missing settings, unknown units and malformed or incomplete transfers fail explicitly rather than exporting guessed or partial data. Logger status uses the S46x read flag; its sample interval is estimated from record count and start/end times. S403/S423 downloads retain their separate reader.

Web BLE and native desktop BLE use device-independent adaptive pacing for each connection, bounded to 50–300 ms and starting at 50 ms. A no-response timeout after a closely spaced command increases the gap by 50 ms; ten valid closely spaced responses reduce it by 10 ms, never below 50 ms. Widely spaced polls do not train the gap, and malformed or device-error responses do not count as successes. Adjustments appear under `BLE_PACE`. Pacing resets on disconnect/reconnect, stays outside the unchanged response timeouts, and never retries commands automatically. Native USB, serial and Ethernet transports are unchanged.

---

## Build Modes (Full vs Basic)

The application supports two build targets controlled via the keyword tag / environment flag `VITE_BUILD_MODE`:

| Build Mode | Keyword Tag / Flag | Included Modules | Target Audience |
|---|---|---|---|
| **Full** *(default)* | `full` / `VITE_BUILD_MODE=full` | **File Analyze Mode** (CSD / CSV / STDB)<br>**Single Device Monitor** (Live USB / TCP / BLE)<br>**Multi-Device ProcessScape** (SCADA plant canvas, pipeline layouts, multi-sensor alarm engine) | Complete plant automation and telemetry platform with multi-device SCADA. |
| **Basic** | `basic` / `VITE_BUILD_MODE=basic` | **File Analyze Mode** (CSD / CSV / STDB)<br>**Single Device Monitor** (Live USB / TCP / BLE sensor readout, online view, live graphic & table) | Streamlined deployment focusing exclusively on file analysis and single hardware sensor readout. Multi-device SCADA is excluded. |

### Web Build Commands

```bash
# Production Full Build (default - includes File Analyze, Single Device, and Multi-Device ProcessScape):
npm run build
# Or explicitly:
npm run build:full
# Or with env variable:
VITE_BUILD_MODE=full npm run build

# Production Basic Build (streamlined - File Analyze & Single Device only):
npm run build:basic
# Or with env variable:
VITE_BUILD_MODE=basic npm run build
```

### Development Server with Build Modes

```bash
# Dev server in Full mode (default):
npm run dev
# Or explicitly:
npm run dev:full

# Dev server in Basic mode (File Analyze & Single Device only):
npm run dev:basic
# Or with env variable:
VITE_BUILD_MODE=basic npm run dev
```

### Desktop and Android downloads

The full and basic web apps share `public/`, but their download buttons use
different packages: `s4a_{window,mac,android}.zip` for full and
`s4a_basic_{window,mac,android}.zip` for basic. The checked-in empty ZIP
placeholders must be replaced with actual packages before downloads will work.

Run `npm run sync:builds` to fetch both flavors from the latest successful
GitHub Actions workflow run, or `npm run sync:builds:full` /
`npm run sync:builds:basic` to fetch only one. Platform-specific commands such
as `npm run sync:builds:apk:basic` are also available. Set `GITHUB_TOKEN` or
`GH_TOKEN` when authentication is required. The sync reports an error if the
selected run does not contain all requested artifacts; it does not search older
runs for missing packages.

### Desktop App (Tauri) with Build Modes

```bash
# Build desktop app in Full mode (default):
npm run tauri:build
# Or explicitly:
npm run tauri:build:full

# Build desktop app in Basic mode:
npm run tauri:build:basic

# Run desktop dev in Basic mode:
npm run tauri:dev:basic
```

---

## Device Simulator (S331)

`scripts/s331-simulator.mjs` emulates a SUTO S331 display / data-logger over Ethernet TCP (SUTO CS-Bus protocol), so the desktop app can be exercised end-to-end without real hardware.

| Simulated | Details |
|---|---|
| Discovery & system info | S331 (id 0x1065, fw 1.80), serial number **12344321** |
| Online values | 5 live channels — Flow, Velocity, Consumption, Temperature, Pressure |
| Logger | 2 sessions × 7 days @ 60 s interval, 5 channels each |
| Screenshots | 3 virtual BMP images (list / preview / download) |

```bash
npm run sim:s331                  # listen on port 502 (the app's default)
npm run sim:s331 -- --port 1502   # alternative unprivileged port
npm run sim:s331:test             # 45-check protocol selftest
```

In the app: Connect → **Ethernet TCP** → host `127.0.0.1` (or the simulator machine's LAN IP from other computers), port as above. macOS 10.14+ and Windows can bind port 502 directly; on Linux use the sudo command the script prints on startup.

Full documentation — protocol command table, signal models, tests (`cargo test --test s331_simulator` drives the real Rust engine against it), and troubleshooting: [scripts/s331-simulator.md](scripts/s331-simulator.md).

---

## Performance & Memory Optimization

- **Pure JavaScript CSD Parser**: Written in vanilla JS (`CsdAPI.js`), it uses lazy slice-based reading. Only the header and active data windows are loaded into memory, keeping the RAM footprint minimal (typically under 10 KB of RAM at rest, even for files up to 10 GB+).
- **Chunk-Based Table Pagination**: The Table View requests only 15–500 rows at a time via `getTablePage(pageIndex, pageSize, selectedChannelIds)`. It reads bytes on-demand, preventing browser tab crashes due to out-of-memory errors on large CSD logs.

---

## Architecture

```
src/
├── api/
│   ├── TestAPI.js        ← Single entry point — selects Mock / CSD / Real based on env flags
│   ├── MockAPI.js        ← Hard-coded fake data
│   ├── CsdAPI.js         ← Pure-JS parser (lazy slice-based reads); exposes same interface as MockAPI
│   └── RealAPI (inline in TestAPI.js)
├── modules/
│   ├── graphicview/
│   │   ├── index.jsx     ← Graphic View page: calls API, owns ChartController
│   │   ├── ChartController.js  ← Time period, selected channels, Y-axis state
│   │   ├── LineChart.jsx ← D3 SVG chart
│   │   └── YAxisSetting.jsx
│   ├── tableview/
│   │   ├── TableView.jsx ← Table View page: paginated grid view of CSD data records
│   │   └── TableView.css
│   └── channel/
│       └── ChannelList.jsx  ← Sidebar: loads locations + channels, handles selection
└── util/
    └── DataUtil.js       ← Converts raw API response → [{time, value}] chart points
```

---

## API Data Flow

Every data source (Mock, CSD, Real) must implement the same 4-method interface:

```
App starts
  │
  ①  getUserSettings(username)      which channels to pre-select + their colours
  │
  └─ ChannelList.getData()
        │
        ②  getLocations()           sidebar location groups
        │
        └─ ③  getChannels()         full channel list
                  │
                  └─ ④  getMeasurementData(...)   actual sample values
```

---

### ① `getUserSettings(username, callback)`

Determines which channels are **pre-selected** on startup and what colour they use.

```json
// callback receives:
[
  {
    "alias_name": "Admin",
    "username": "admin",
    "createddate": 1748870400000,
    "display_channel_option": [
      {
        "channel_id": {
          "channel_id": 0,
          "logic_channel_description": "Flow Rate",
          "physical_channel_description": "Flow Rate",
          "sensor_id": 0
        },
        "color": "#00B8D9",
        "display_channel_option_id": 1000
      }
    ]
  }
]
```

- `channel_id.channel_id` must match a `channel_id` in `getChannels()`.
- If `display_channel_option` is `[]`, no channels are pre-selected (chart shows placeholder).
- If the whole array is `[]`, `getChannels()` is still called — the user can select manually.

---

### ② `getLocations(callback)`

Provides location groups shown in the channel list sidebar header.

```json
// callback receives:
{
  "locations": [
    {
      "location_id": 1,
      "description": "CSD File",
      "location_index": 0,
      "background_img": "",
      "sensors": []
    }
  ]
}
```

`getChannels()` is called automatically right after this.

---

### ③ `getChannels(callback)`

Full list of all available channels shown in the sidebar.

```json
// callback receives:
{
  "logging_chs": [
    {
      "channel_id": 0,
      "location_id": 1,
      "sensor_id": 0,
      "logic_channel_description": "Flow Rate",
      "physical_channel_description": "Flow Rate",
      "sensor_description": "Sensor A",
      "unit_in_ascii": "m³/h"
    },
    {
      "channel_id": 1,
      "location_id": 1,
      "sensor_id": 0,
      "logic_channel_description": "Pressure",
      "physical_channel_description": "Pressure",
      "sensor_description": "Sensor A",
      "unit_in_ascii": "kPa"
    }
  ]
}
```

**Key rules:**
- `channel_id` is the unique key used everywhere.
- Channels with the **same `unit_in_ascii`** share one Y-axis (e.g. two `m³/h` channels → one axis).
- `sensor_id` groups channels under a sensor row in the sidebar.
- `location_id` must match a `location_id` from `getLocations()`.

---

### ④ `getMeasurementData(channelId, startTime, stopTime, tableInterval, getDataWay, callback)`

Returns the actual time-series samples for one channel.

#### Parameters

| Param | Type | Notes |
|---|---|---|
| `channelId` | number | Same `channel_id` as in `getChannels()` |
| `startTime` | ms epoch | **Already has +8 h applied** by the caller |
| `stopTime` | ms epoch | **Already has +8 h applied** by the caller |
| `tableInterval` | seconds | Downsampling hint; see table below |
| `getDataWay` | number | Always `2` (history mode) |

#### `tableInterval` values

| Time window | Interval |
|---|---|
| < 10 hours | `1` (every sample) |
| 10 h – 2.5 days | `10` |
| 2.5 – 25 days | `60` |
| 25 – 150 days | `600` |
| > 150 days | `3600` |

#### Response format

```json
// callback receives:
[
  {
    "channel_id": 0,
    "measurementData": [
      [25.3, 25.8, 26.1, 25.9, null, 26.4, 26.7]
    ],
    "realStartTime": [
      1748870400000
    ],
    "pointInterval": [
      1000
    ],
    "min": 20.0,
    "max": 35.0
  }
]
```

| Field | Type | Description |
|---|---|---|
| `measurementData` | `number\|null[][]` | **Array of segments.** Each segment is an array of sample values. `null` = missing/invalid sample (creates a gap in the line). |
| `realStartTime` | `number[]` | Start timestamp (ms epoch) for each segment. Length must match `measurementData`. |
| `pointInterval` | `number[]` | Milliseconds between consecutive samples in each segment. |
| `min` / `max` | `number` | Y-axis range hint (used if no override is set). |

#### Multiple segments (data with a gap)

```json
{
  "measurementData": [
    [25.3, 25.8, 26.1],
    [27.0, 27.4, 27.9]
  ],
  "realStartTime": [1748870400000, 1748873000000],
  "pointInterval": [1000, 1000]
}
```

Segment 1 runs from t₀ for 3 × 1 s.  
Segment 2 starts 2600 s later — the gap produces a line break in the chart.

#### Timestamp note

`DataUtil.handleMeasurementData` applies `-8 h` when creating chart points:

```js
point = { time: new Date(time - 3600000 * 8), value: v }
```

The caller adds `+8 h` before calling and `DataUtil` subtracts it back. CSD header timestamps are RTC values, not Unix timestamps: the parser converts them using the local time-zone offset before exposing them as milliseconds. CSD export and header repair convert them back to RTC values.

---

## Debug Checklist

| Symptom | Likely cause |
|---|---|
| Chart shows "no channels" placeholder | `display_channel_option: []` from `getUserSettings` |
| Channel list empty / no sidebar items | `logging_chs: []` from `getChannels` |
| Channels show but chart is blank | `channel_id` mismatch between `getUserSettings` and `getChannels` |
| "No measuring data" toast | `getMeasurementData` returned all-`null` values or empty array |
| Line is invisible but no error | Timestamps land outside the current chart time window |

---

## Version Management (Unified Across Web, Desktop & Android)

The application uses `package.json` (`"version"`) as the **Single Source of Truth (SSOT)** for all platforms:

- **Web App**: Vite injects the version into the frontend at build time; shown at the homepage top-right badge (`v0.1.0`).
- **Desktop App (Tauri)**: Uses the exact same web UI + matches `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`.
- **Android App (APK)**: Tauri sets `versionName` in Android Gradle from the config, and the webview displays the matching version.

### Synchronizing Versions

To bump the version across all configuration files simultaneously:

```bash
# Update version across package.json, tauri.conf.json, and Cargo.toml:
node scripts/sync-version.mjs 0.2.0

# Or sync existing package.json version:
npm run sync:version

# Package all built outputs into dist-packages/ with unified versioned names:
npm run package:artifacts
```

*(Version sync is also triggered automatically before `npm run tauri:build` and `npm run tauri:android:build`)*.

---

## Building macOS Desktop App

S4A runs natively on macOS (Apple Silicon M1/M2/M3/M4 & Intel x86_64) via Tauri, supporting:
- **Direct USB Communication**: Native `rusb` (IOKit user-space bulk endpoints `0x03` OUT / `0x81` IN for SUTO `VID: 0x16C0`).
- **Bluetooth Low Energy (BLE)**: `btleplug` / CoreBluetooth with system permission support.
- **Ethernet TCP**: Direct SUTO CS-Bus socket communication.
- **Local CSD & CSV Analysis**: Client-side lazy-chunking parser for instant charting.

### 1. Prerequisites

- **Node.js** (v18+) & **npm**
- **Rust Toolchain**: `rustup default stable`
- **Xcode Command Line Tools**:
  ```bash
  xcode-select --install
  ```

### 2. Build Commands

```bash
# Build Production macOS App (.app) & DMG installer (.dmg):
npm run tauri:build

# Run in Development mode (with Hot Module Replacement):
npm run tauri:dev

# Dev mode with local CSD parser enabled:
npm run tauri:dev:csd
```

### 3. Output Package Locations

When `npm run tauri:build` completes, the bundles are generated in `src-tauri/target/release/bundle/`:
- **macOS Disk Image (`.dmg` installer)**:
  `src-tauri/target/release/bundle/dmg/s4a-app_0.1.0_aarch64.dmg`
- **macOS Application (`.app`)**:
  `src-tauri/target/release/bundle/macos/s4a-app.app`

### 4. Mounting & Installing

Open and mount the DMG installer directly:
```bash
open src-tauri/target/release/bundle/dmg/s4a-app_0.1.0_aarch64.dmg
```
Or launch the `.app` directly:
```bash
open src-tauri/target/release/bundle/macos/s4a-app.app
```

### 5. First-Launch on macOS (Gatekeeper Quarantine)

When opening an app downloaded from GitHub or a web browser, macOS Gatekeeper may show:
> *"s4a-app is damaged and can't be opened. You should move it to the Trash."*

This is standard macOS Gatekeeper behavior for self-signed open-source software (without an Apple Developer ID notarization subscription). To open it:

1. **Option A (Terminal - Recommended)**: Remove the download quarantine attribute:
   ```bash
   xattr -cr /Applications/s4a-app.app
   ```
   *(Or on the downloaded DMG: `xattr -cr ~/Downloads/s4a-app_*.dmg`)*

2. **Option B (System Settings)**:
   - Open **System Settings** → **Privacy & Security**.
   - Scroll down to the **Security** section where it mentions `s4a-app was blocked`.
   - Click **Open Anyway** and confirm.

---

## Building Android APK

S4A runs natively on Android via Tauri Mobile, featuring full **Bluetooth Low Energy (BLE)** and **USB OTG Host** hardware communications.

### 1. Prerequisites

1. **Android SDK & NDK**:
   - Install Android Studio or Android SDK Command-line Tools (API level 34+ recommended).
   - Install Android NDK (e.g. version `28.2.13676358`).
2. **Java / JDK**:
   - JDK 17 or 21 (required by Gradle 8+).
3. **Rust Android Target**:
   ```bash
   rustup target add aarch64-linux-android
   # Optional emulator target:
   # rustup target add x86_64-linux-android
   ```

### 2. Set Environment Variables

Add the following to your shell profile (`~/.zshrc` or `~/.bashrc`):

```bash
export ANDROID_HOME=$HOME/Android/sdk       # macOS default is ~/Library/Android/sdk or your custom path
export NDK_HOME=$ANDROID_HOME/ndk/28.2.13676358
export PATH=$PATH:$ANDROID_HOME/platform-tools
```

### 3. Build Commands

```bash
# Build Release APK (aarch64 / ARM64 devices):
npm run tauri:android:build

# Build Debug APK (faster build with debug symbols):
npm run tauri:android:build:debug

# Live Development on a connected Android phone or emulator:
npm run tauri:android:dev
```

### 4. Output APK Location

Once built, the APKs are located at:
- **Debug APK**:
  `src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`
  *(or `src-tauri/gen/android/app/build/outputs/apk/arm64-v8a/debug/app-arm64-v8a-debug.apk`)*
- **Release APK**:
  `src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk`

### 5. Installing onto a Device

Enable **Developer Options** and **USB Debugging** on your Android device, connect via USB, and run:

```bash
adb devices
adb install -r src-tauri/gen/android/app/build/outputs/apk/arm64-v8a/debug/app-arm64-v8a-debug.apk
```
