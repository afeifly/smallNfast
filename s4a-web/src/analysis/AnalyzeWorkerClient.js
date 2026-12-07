/**
 * AnalyzeWorkerClient.js
 *
 * Thin async client around `analyze.worker.js` with automatic main-thread fallback
 * when Web Workers are unavailable (e.g. jsdom Vitest runs) and clean termination on cancel.
 */

import AnalyzeWorker from './analyze.worker.js?worker&inline';
import { Compressor } from './CompressorEngine.js';
import { createStreamingAnalyzer } from './LeakEngine.js';

export default class AnalyzeWorkerClient {
  constructor() {
    this.worker = null;
    this.fallbackSession = null;
    this.pending = new Map();
    this.nextId = 0;
    this.closed = false;

    if (typeof Worker !== 'undefined') {
      try {
        this.worker = new AnalyzeWorker();
        this.worker.onmessage = (event) => this._handleMessage(event.data);
        this.worker.onerror = (event) => {
          this._rejectAll(new Error(event?.message || 'Analysis worker error'));
        };
      } catch {
        this.worker = null;
      }
    }
  }

  _handleMessage(msg) {
    if (!msg) return;
    const req = this.pending.get(msg.id);
    if (!req) return;
    this.pending.delete(msg.id);
    if (!msg.ok) {
      req.reject(new Error(msg.error || 'Analysis worker failed'));
    } else {
      req.resolve(msg.result);
    }
  }

  _rejectAll(err) {
    for (const req of this.pending.values()) {
      req.reject(err);
    }
    this.pending.clear();
  }

  _post(type, payload) {
    if (this.closed) return Promise.reject(new Error('Analysis cancelled'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.worker.postMessage({ id, type, payload });
      } catch (err) {
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  async init(config) {
    if (this.worker) {
      const serialized = {
        ...config,
        compressors: (config.compressors || []).map((c) => (typeof c.toJSON === 'function' ? c.toJSON() : c)),
      };
      await this._post('init', serialized);
    } else {
      const comps = (config.compressors || []).map((c) => (c instanceof Compressor ? c : Compressor.fromJSON(c)));
      this.fallbackSession = createStreamingAnalyzer({ ...config, compressors: comps });
    }
  }

  async feedRows(rows) {
    if (this.closed) throw new Error('Analysis cancelled');
    if (this.worker) {
      await this._post('feed', { rows });
    } else if (this.fallbackSession) {
      this.fallbackSession.feedRows(rows);
    }
  }

  async finalize() {
    if (this.closed) throw new Error('Analysis cancelled');
    if (this.worker) {
      const res = await this._post('finalize', {});
      this.close();
      return res;
    }
    const snapshot = this.fallbackSession ? this.fallbackSession.getRawSnapshot() : null;
    this.fallbackSession = null;
    this.close();
    return { snapshot };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.fallbackSession = null;
    this._rejectAll(new Error('Analysis cancelled'));
  }
}
