# `s4a-web` CRA Compliance Implementation Plan

**Target Product:** `s4a-web` (`v0.4.6`, React 19 + Vite 8 web application)  
**Reference Documents:**
- [cra_check_list.xlsx](file:///Users/ex/project/smallNfast/s4a-web/reference/cra/cra_check_list.xlsx) (`T-01` – `T-14` test cases)
- [cra_self_check.docx](file:///Users/ex/project/smallNfast/s4a-web/reference/cra/cra_self_check.docx) (CRA Annex I, Annex II, Annex VII, Articles 13–14 self-assessment)

> **Scope Note:** This plan covers the **`s4a-web` web/client application** (`src/`, `index.html`, `public/`, `package.json`, `vite.config.js`). Hardware/firmware items (`S332`, `S403`) and native `src-tauri` desktop/mobile packaging (`webserver.rs`, `tauri.conf.json`, `AndroidManifest.xml`) are tracked separately for later phases.

---

## 1. Completed Work (`[x]`)

### Security, SBOM & Codebase Hardening
- [x] **Baseline Dependency Audit (`Annex I, Part I (2)(a)` | `T-11`)**
  - Verified `npm audit --omit=dev`: **0 vulnerabilities** in production runtime dependencies.
  - Identified 18 vulnerabilities in `devDependencies` (build/test tooling only, not shipped in `dist/`).
- [x] **CycloneDX SBOM Generation (`Annex I, Part II (1)` | `T-11`)**
  - Added `@cyclonedx/cyclonedx-npm` to `devDependencies` in `package.json`.
  - Added `npm run sbom` (production dependencies -> `dist/sbom.cdx.json`) and `npm run sbom:all` (`dist/sbom-full.cdx.json`).
- [x] **Removed Default `'admin'` & Legacy Plaintext Auth (`Annex I, Part I (2)(b), (e)` | `T-01`)**
  - Replaced `localStorage.setItem('username', 'admin')` in `src/App.jsx` with a neutral `'local'` profile key.
  - Removed unused query-string `login()` and `loginConfirm()` methods from `src/api/TestAPI.js` and deleted `src/api/TestAPI.origin.js`.
- [x] **Production Content Security Policy (`Annex I, Part I (2)(j), (k)` | `T-06`)**
  - Added `prodCspPlugin()` in `vite.config.js` to inject a strict `<meta http-equiv="Content-Security-Policy">` into `dist/index.html` during `vite build` (without breaking `vite dev` HMR).
  - Configured `preview.allowedHosts: true` in `vite.config.js` for reverse-proxy production hosting.
- [x] **Modbus/TCP & CS-Bus Packet Validation Hardening (`Annex I, Part I (2)(h)` | `T-05`, `T-12`)**
  - Added `null`/non-array input guards in `parseModbusRtuResponse` and `parseModbusTcpResponse` (`src/api/modbusProtocol.js`).
  - Fixed out-of-bounds read on truncated 8-byte Modbus TCP exception frames and added Modbus TCP Protocol ID (`0x0000`) validation.
  - Added `Number.isFinite(val)` guard in `parseCsOnlineMeasurementValues`.
  - Added `Malformed & Fuzzed Packet Resilience (CRA T-12)` unit tests in `src/api/modbusProtocol.test.js` (52/52 passing).
- [x] **Production Deployment Flow Confirmed**
  - Verified `npm run build:all` outputs clean `dist/full`, `dist/basic`, and `dist/atlas` bundles with no exposed Vite dev server and includes `public/` artifacts from `npm run sync:builds`.

---

## 2. Remaining Technical Implementation (`[ ]`)

### A. Frontend & UI Compliance Controls (`Annex I, Part I`)
- [ ] **Permanent Data & Settings Erasure (`Annex I, Part I (2)(m)` | `T-09`)**
  - Add a **"Clear All App Data & Reset"** button (with confirmation prompt) inside `src/components/DownloadAppModal.jsx` (About modal) to permanently delete `CsdFilesDB` (IndexedDB), clear all `s4a_*` / app `localStorage` keys, and reset UI state.
- [ ] **Security Event Logging & User Opt-Out (`Annex I, Part I (2)(l)` | `T-03`)**
  - Record security-relevant client events (auth/connection failures, calibration/config writes, data reset) in `src/api/commandLog.js`.
  - Add a **Logging Opt-Out Toggle** in `src/components/DebugLogModal.jsx` with a brief note explaining the impact of disabling logs.
- [ ] **In-App CRA User Information & Transport Warnings (`Annex II`, `T-05`, `T-06`)**
  - Add a **Security & Support Info** section in `src/components/DownloadAppModal.jsx` showing: manufacturer contact, vulnerability reporting email / CVD policy link, support period end-date, EU Declaration of Conformity (DoC) URL, and OT/network-isolation notice for Modbus/TCP & BLE.
  - Trigger a `window.showAppNotification(...)` warning in Real API mode if connecting to a remote host over unencrypted `http://`.
- [ ] **Write / Calibration Confirmation & Audit (`Annex I, Part I (2)(d), (f)` | `T-02`, `T-05`)**
  - Verify all device write/config/calibration actions require explicit user confirmation and log to `commandLog.js`.
- [ ] **Additional Parser Fuzzing / Malformed Input Tests (`Annex I, Part I (2)(h)` | `T-12`)**
  - Add malformed/truncated input unit tests for `src/api/BleSutoAPI.js`, `src/api/CsdAPI.js`, `src/api/CsvAPI.js`, and `src/api/StdbAPI.js`.

### B. Build, Dependency & Release Pipeline (`Annex I, Part I (2)(a)`, `Part II`)
- [ ] **Dev-Tooling CVE Cleanup & CI Release Gate**
  - Upgrade `devDependencies` (`vite`, `vitest`, `eslint`, etc.) to clear the 18 dev-tooling advisories.
  - Fix existing ESLint errors in `src/App.jsx` and enforce `npm run lint`, `npm test`, `npm audit --omit=dev`, and `npm run sbom` in CI before every release.
- [ ] **Release Integrity & Update Distribution (`Annex I, Part I (2)(c), Part II (7)-(8)` | `T-08`)**
  - Generate SHA-256 checksums / signatures for `dist/` release archives, serve exclusively over HTTPS, and publish release advisories.
  - Ensure security updates are provided without undue delay and free of charge.
- [ ] **Future Licensing Compliance (`Annex I, Part I (2)(d), (f), Part II (8)`)** *(if licensing is added later)*
  - Use cryptographically signed license tokens/keys (never plain `localStorage` flags or default `'admin'`).
  - Keep security patches free of charge during the support period (only gate product features behind licenses, never security updates).

---

## 3. Remaining Documentation & Governance (`[ ]`)

### CRA Technical File & Manufacturer Obligations (`Annex II`, `Annex VII`, `Articles 13–14`)
- [ ] **Complete Self-Assessment (`cra_self_check.docx`)**
  - Fill in status, "Not Applicable" justifications (for hardware-only items per `Art. 13(4)`), and remediation evidence for all 47 items.
- [ ] **Cybersecurity Risk Assessment (`Art. 13(2)–(4)`, `Annex VII point 3`)**
  - Document threat model, data flows, and protocol boundaries (explicitly noting that Modbus/TCP and BLE lack built-in encryption and require isolated OT/local networks or physical proximity).
- [ ] **Coordinated Vulnerability Disclosure (CVD) Policy & Contact (`Annex I Part II (5)-(6)`, `Annex II point 2`)**
  - Publish CVD policy, dedicated vulnerability reporting email, and `/.well-known/security.txt`.
- [ ] **Support Period Disclosure (`Art. 13(8)`, `Annex II point 7`)**
  - Define and publish the support period end-date (month + year, minimum 5 years unless justified shorter expected use).
- [ ] **User Security Instructions & EU Declaration of Conformity (`Annex II points 6, 8`, `Annex VII point 7`)**
  - Write deployment/hardening guide (HTTPS hosting, reverse-proxy headers `X-Content-Type-Options`, `Strict-Transport-Security`, network isolation, data-wipe steps) and publish the online EU DoC URL.
- [ ] **10-Year Archive & ENISA/CSIRT Reporting SOP (`Art. 13(9)(13)`, `Art. 14`)**
  - Archive every released `s4a-web` build, SBOM, test report, and Technical File for at least 10 years (or the support period, whichever is longer).
  - Establish internal SOP for 24h early warning, 72h notification, and 14d/1m final report to CSIRT/ENISA.

---

## 4. Deferred Scope (To Consider Later)
- [ ] **Tauri Desktop & Mobile Host (`src-tauri`)**
  - Enable `csp` and `hardenedRuntime: true` + proper code signing in `src-tauri/tauri.conf.json`.
  - Secure `src-tauri/src/suto/webserver.rs` (port 9080 disabled by default, auth + TLS, rate limits, move `s4a_lan_shared_state.json` out of `/tmp`).
  - Tighten `src-tauri/gen/android/app/src/main/AndroidManifest.xml` (`neverForLocation` on `BLUETOOTH_SCAN`, `usesCleartextTraffic=false` in release).
- [ ] **Hardware / Firmware (`S332`, `S403`, `S4C-App`)**
  - Execute `T-01` – `T-14` test cases in `cra_check_list.xlsx`.
