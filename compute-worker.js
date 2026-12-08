/* QuizMaster Compute Web Worker - Off-main-thread SAT/ILP, family clustering & near-duplicate detection */
'use strict';

(function (scope) {
  if (typeof importScripts === 'function') {
    try {
      importScripts('quiz-core.js', 'verifier.js');
    } catch (err) {
      // Allow graceful error reporting if worker scripts fail to load
      scope.__qmWorkerLoadError = err && err.message ? err.message : String(err);
    }
  }

  function resolveVerifier() {
    if (scope && scope.QuizVerifier) return scope.QuizVerifier;
    if (typeof require === 'function') {
      try {
        if (!scope.QuizCore) scope.QuizCore = require('./quiz-core.js');
        return require('./verifier.js');
      } catch (_) {}
    }
    return null;
  }

  function handleComputeRequest(msg) {
    const id = msg && msg.id !== undefined ? msg.id : null;
    if (scope && scope.__qmWorkerLoadError) {
      return { id, ok: false, error: scope.__qmWorkerLoadError };
    }
    const op = msg && msg.op;
    const payload = (msg && msg.payload) || {};
    const V = resolveVerifier();

    if (op === 'ping') {
      return { id, ok: true, result: { alive: true, hasVerifier: !!V } };
    }
    if (!V) {
      return { id, ok: false, error: 'QuizVerifier is not available in worker.' };
    }

    try {
      if (op === 'solveAttempts') {
        const result = V.solveAttempts(payload.attempts || [], payload.opts || {});
        return { id, ok: true, result };
      }
      if (op === 'clusterFamilies') {
        const result = typeof V.clusterQuestionFamilies === 'function'
          ? V.clusterQuestionFamilies(payload.questions || [], payload.drafts || {})
          : { families: [], keyToFamily: {} };
        return { id, ok: true, result };
      }
      if (op === 'findNearDuplicates') {
        const result = typeof V.findNearDuplicates === 'function'
          ? V.findNearDuplicates(payload.questions || [], payload.opts || {})
          : { pairs: [], duplicateKeys: [] };
        return { id, ok: true, result };
      }
      return { id, ok: false, error: `Unknown worker op: ${String(op)}` };
    } catch (err) {
      return { id, ok: false, error: err && err.message ? err.message : String(err) };
    }
  }

  if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof window === 'undefined') {
    self.addEventListener('message', event => {
      const response = handleComputeRequest(event && event.data);
      self.postMessage(response);
    });
  }

  const api = { handleComputeRequest };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (scope) {
    scope.QuizComputeWorker = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
