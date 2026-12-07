/**
 * analyze.worker.js
 *
 * Offloads Stage-1 Compressor / Flow / System streaming accumulation from the main UI thread
 * (per GEMINI.md concurrency guidelines). Top-level try/catch ensures worker errors are
 * serialized back to the main thread cleanly.
 */

import { Compressor } from './CompressorEngine.js';
import { createStreamingAnalyzer } from './LeakEngine.js';

let session = null;

self.onmessage = (event) => {
  const { id, type, payload } = event.data || {};
  try {
    if (type === 'init') {
      const comps = (payload.compressors || []).map((c) => Compressor.fromJSON(c));
      session = createStreamingAnalyzer({
        mode: payload.mode,
        compressors: comps,
        channels: payload.channels || [],
        selectedFlowChannelIds: payload.selectedFlowChannelIds,
        systemFlowChannelId: payload.systemFlowChannelId,
        sampleIntervalSec: payload.sampleIntervalSec,
        startTimeMs: payload.startTimeMs,
        stopTimeMs: payload.stopTimeMs,
        options: payload.options || {},
      });
      self.postMessage({ id, ok: true });
      return;
    }

    if (type === 'feed') {
      if (!session) throw new Error('Analyzer worker session not initialized.');
      session.feedRows(payload.rows || []);
      self.postMessage({ id, ok: true });
      return;
    }

    if (type === 'finalize') {
      if (!session) throw new Error('Analyzer worker session not initialized.');
      const snapshot = session.getRawSnapshot();
      session = null;
      self.postMessage({ id, ok: true, result: { snapshot } });
      return;
    }

    throw new Error(`Unknown analyzer worker message type: ${type}`);
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  }
};
