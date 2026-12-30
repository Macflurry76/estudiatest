import { offlineEngine } from './offlineEngine.js';
import { offlineStore } from './offlineStore.js';

let _offlineMode = !navigator.onLine;
let _syncing = false;

function emitOfflineChange() {
  window.dispatchEvent(new CustomEvent('estudiatest:offline-state-changed'));
}

export function isOfflineMode() {
  return _offlineMode;
}

export function setOfflineMode(val) {
  const next = Boolean(val);
  if (_offlineMode !== next) {
    _offlineMode = next;
    emitOfflineChange();
  }
}

export function isSyncing() {
  return _syncing;
}

function isNetworkError(err) {
  return err instanceof TypeError || /Failed to fetch|NetworkError|Load failed|offline/i.test(String(err?.message || ''));
}

async function request(path, options = {}) {
  const opts = { credentials: 'same-origin', ...options };
  if (opts.body && !(opts.body instanceof FormData) && typeof opts.body !== 'string') {
    opts.headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    opts.body = JSON.stringify(opts.body);
  }
  const resp = await fetch(path, opts);
  let data = null;
  const contentType = resp.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    data = await resp.json();
  } else {
    data = await resp.text();
  }
  if (resp.status === 401 && !path.startsWith('/api/auth/')) {
    window.dispatchEvent(new CustomEvent('estudiatest:unauthorized'));
  }
  if (!resp.ok) {
    const msg = (data && data.detail) ? data.detail : `Error HTTP ${resp.status}`;
    throw new Error(typeof msg === 'string' ? msg : JSON.stringify(msg));
  }
  if (_offlineMode && navigator.onLine) {
    setOfflineMode(false);
  }
  return data;
}

async function withOfflineFallback(onlineFn, offlineFn) {
  if (_offlineMode) {
    return offlineFn();
  }
  try {
    return await onlineFn();
  } catch (err) {
    if (isNetworkError(err) && (await offlineStore.hasSnapshot())) {
      setOfflineMode(true);
      return offlineFn();
    }
    throw err;
  }
}

function requireOnline(actionLabel = 'Esta acción') {
  if (_offlineMode) {
    throw new Error(`${actionLabel} requiere conexión con tu Synology.`);
  }
}

function isOfflineSessionId(id) {
  return String(id || '').startsWith('off_');
}

export async function syncWithServer({ silent = false } = {}) {
  if (_syncing) return { skipped: true };
  if (!navigator.onLine) {
    setOfflineMode(true);
    return { offline: true };
  }

  _syncing = true;
  emitOfflineChange();
  try {
    const pending = await offlineStore.getPendingSyncEvents();
    const questionUpdates = pending
      .filter((e) => e.type === 'question_update')
      .map((e) => ({ client_event_id: e.client_event_id, ...e.payload }));
    const completedSessions = pending
      .filter((e) => e.type === 'completed_session')
      .map((e) => e.payload);

    let appliedSessions = 0;
    let appliedUpdates = 0;

    if (questionUpdates.length > 0 || completedSessions.length > 0) {
      const res = await request('/api/sync/push', {
        method: 'POST',
        body: { question_updates: questionUpdates, completed_sessions: completedSessions },
      });
      appliedSessions = res.applied_sessions || 0;
      appliedUpdates = res.applied_updates || 0;
      await offlineStore.clearSyncEvents(pending.map((e) => e.client_event_id));
      if (res.snapshot) {
        await offlineStore.saveSnapshot(res.snapshot);
      }
    } else {
      const snapshot = await request('/api/sync/snapshot');
      await offlineStore.saveSnapshot(snapshot);
    }

    setOfflineMode(false);
    return { ok: true, appliedSessions, appliedUpdates };
  } catch (err) {
    if (isNetworkError(err)) {
      setOfflineMode(true);
    }
    if (!silent) throw err;
    return { ok: false, error: err.message };
  } finally {
    _syncing = false;
    emitOfflineChange();
  }
}

// Non-blocking background refresh so newly uploaded PDFs/questions are ready for airplane mode
function scheduleBackgroundSnapshotRefresh() {
  if (!_offlineMode && navigator.onLine) {
    setTimeout(() => {
      syncWithServer({ silent: true }).catch(() => {});
    }, 300);
  }
}

export const api = {
  // Auth & Biometrics (WebAuthn)
  authStatus: () => request('/api/auth/status'),
  authSetup: (body) => request('/api/auth/setup', { method: 'POST', body }),
  authLogin: (body) => request('/api/auth/login', { method: 'POST', body }),
  authLogout: () => request('/api/auth/logout', { method: 'POST' }),
  authLogoutAll: () => request('/api/auth/logout-all', { method: 'POST' }),
  authChangePassword: (body) => request('/api/auth/change-password', { method: 'POST', body }),
  webauthnListCredentials: () =>
    withOfflineFallback(
      () => request('/api/auth/webauthn/credentials'),
      async () => []
    ),
  webauthnDeleteCredential: (id) => {
    requireOnline('Revocar dispositivos biométricos');
    return request(`/api/auth/webauthn/credentials/${id}`, { method: 'DELETE' });
  },
  webauthnRegisterOptions: () => {
    requireOnline('Registrar biometría');
    return request('/api/auth/webauthn/register/options', { method: 'POST' });
  },
  webauthnRegisterVerify: (body) => {
    requireOnline('Registrar biometría');
    return request('/api/auth/webauthn/register/verify', { method: 'POST', body });
  },
  webauthnLoginOptions: () => request('/api/auth/webauthn/login/options', { method: 'POST' }),
  webauthnLoginVerify: (body) => request('/api/auth/webauthn/login/verify', { method: 'POST', body }),

  // Offline Sync
  syncWithServer,
  getOfflineStatus: () => offlineStore.getStatusSummary(),
  clearOfflineData: async () => {
    await offlineStore.clearAll();
    emitOfflineChange();
  },

  // Subjects
  listSubjects: () =>
    withOfflineFallback(
      () => request('/api/subjects'),
      () => offlineEngine.listSubjects()
    ),
  createSubject: async (body) => {
    requireOnline('Crear una asignatura');
    const res = await request('/api/subjects', { method: 'POST', body });
    scheduleBackgroundSnapshotRefresh();
    return res;
  },
  getSubject: (id) =>
    withOfflineFallback(
      () => request(`/api/subjects/${id}`),
      () => offlineEngine.getSubject(id)
    ),
  updateSubject: async (id, body) => {
    requireOnline('Editar una asignatura');
    const res = await request(`/api/subjects/${id}`, { method: 'PUT', body });
    scheduleBackgroundSnapshotRefresh();
    return res;
  },
  deleteSubject: async (id) => {
    requireOnline('Eliminar una asignatura');
    const res = await request(`/api/subjects/${id}`, { method: 'DELETE' });
    scheduleBackgroundSnapshotRefresh();
    return res;
  },
  resetSubjectStats: async (id, mode = 'errors_only') => {
    requireOnline('Reiniciar fallos o estadísticas');
    const res = await request(`/api/subjects/${id}/reset-stats`, { method: 'POST', body: { mode } });
    scheduleBackgroundSnapshotRefresh();
    return res;
  },
  exportSubject: (id) => {
    requireOnline('Exportar copia JSON');
    return request(`/api/subjects/${id}/export`);
  },
  importSubject: async (body) => {
    requireOnline('Importar copia JSON');
    const res = await request('/api/subjects/import', { method: 'POST', body });
    scheduleBackgroundSnapshotRefresh();
    return res;
  },

  // Topics & Questions
  createTopic: async (subjectId, body) => {
    requireOnline('Crear un tema');
    const res = await request(`/api/subjects/${subjectId}/topics`, { method: 'POST', body });
    scheduleBackgroundSnapshotRefresh();
    return res;
  },
  getTopic: (topicId) =>
    withOfflineFallback(
      () => request(`/api/topics/${topicId}`),
      () => offlineEngine.getTopic(topicId)
    ),
  updateTopic: async (topicId, body) => {
    requireOnline('Editar un tema');
    const res = await request(`/api/topics/${topicId}`, { method: 'PUT', body });
    scheduleBackgroundSnapshotRefresh();
    return res;
  },
  deleteTopic: async (topicId) => {
    requireOnline('Eliminar un tema');
    const res = await request(`/api/topics/${topicId}`, { method: 'DELETE' });
    scheduleBackgroundSnapshotRefresh();
    return res;
  },
  resetTopicStats: async (topicId, mode = 'errors_only') => {
    requireOnline('Reiniciar fallos o estadísticas');
    const res = await request(`/api/topics/${topicId}/reset-stats`, { method: 'POST', body: { mode } });
    scheduleBackgroundSnapshotRefresh();
    return res;
  },
  clearQuestionError: async (questionId) => {
    requireOnline('Limpiar fallo de pregunta');
    const res = await request(`/api/questions/${questionId}/clear-error`, { method: 'POST' });
    scheduleBackgroundSnapshotRefresh();
    return res;
  },
  resetDocumentStats: async (docId, mode = 'errors_only') => {
    requireOnline('Reiniciar fallos del documento PDF');
    const res = await request(`/api/documents/${docId}/reset-stats`, { method: 'POST', body: { mode } });
    scheduleBackgroundSnapshotRefresh();
    return res;
  },

  listQuestions: (topicId, { search = '', filterBy = 'all', docId = '' } = {}) =>
    withOfflineFallback(
      () => {
        const params = new URLSearchParams();
        if (search) params.set('search', search);
        if (filterBy && filterBy !== 'all') params.set('filter_by', filterBy);
        if (docId) params.set('doc_id', String(docId));
        const qs = params.toString();
        return request(`/api/topics/${topicId}/questions${qs ? `?${qs}` : ''}`);
      },
      () => offlineEngine.listQuestions(topicId, { search, filterBy, docId })
    ),
  createQuestion: async (topicId, body) => {
    requireOnline('Añadir una pregunta');
    const res = await request(`/api/topics/${topicId}/questions`, { method: 'POST', body });
    scheduleBackgroundSnapshotRefresh();
    return res;
  },
  updateQuestion: (questionId, body) => {
    // Allow flagging & personal notes even in airplane mode!
    const onlyNoteOrFlag = Object.keys(body || {}).every((k) => k === 'is_flagged' || k === 'user_note');
    if (onlyNoteOrFlag) {
      return withOfflineFallback(
        async () => {
          const res = await request(`/api/questions/${questionId}`, { method: 'PUT', body });
          scheduleBackgroundSnapshotRefresh();
          return res;
        },
        async () => {
          const res = await offlineEngine.updateQuestion(questionId, body);
          emitOfflineChange();
          return res;
        }
      );
    }
    requireOnline('Editar el enunciado de una pregunta');
    return request(`/api/questions/${questionId}`, { method: 'PUT', body }).then((res) => {
      scheduleBackgroundSnapshotRefresh();
      return res;
    });
  },
  deleteQuestion: async (questionId) => {
    requireOnline('Eliminar una pregunta');
    const res = await request(`/api/questions/${questionId}`, { method: 'DELETE' });
    scheduleBackgroundSnapshotRefresh();
    return res;
  },

  // Imports & Syllabus generation (require Synology PDF parser)
  parseTestFiles: (formData) => {
    requireOnline('Subir y analizar PDFs');
    return request('/api/imports/parse-test', { method: 'POST', body: formData });
  },
  generateFromSyllabus: (formData) => {
    requireOnline('Generar preguntas desde temario');
    return request('/api/imports/generate-from-syllabus', { method: 'POST', body: formData });
  },
  commitImport: async (body) => {
    requireOnline('Guardar preguntas importadas');
    const res = await request('/api/imports/commit', { method: 'POST', body });
    scheduleBackgroundSnapshotRefresh();
    return res;
  },

  // Sessions (fully supported BOTH online and in airplane mode!)
  listSessions: (params = {}) =>
    withOfflineFallback(
      async () => {
        const sp = new URLSearchParams();
        if (params.subject_id) sp.set('subject_id', params.subject_id);
        if (params.status) sp.set('status', params.status);
        if (params.limit) sp.set('limit', params.limit);
        const qs = sp.toString();
        const remote = await request(`/api/sessions${qs ? `?${qs}` : ''}`);
        const localInProgress = await offlineEngine.listSessions({
          subject_id: params.subject_id,
          status: 'in_progress',
          limit: 5,
        });
        return [...localInProgress, ...remote].slice(0, params.limit || 20);
      },
      () => offlineEngine.listSessions(params)
    ),
  createSession: (body) =>
    withOfflineFallback(
      () => request('/api/sessions', { method: 'POST', body }),
      () => offlineEngine.createSession(body)
    ),
  getSession: (id) => {
    if (isOfflineSessionId(id)) return offlineEngine.getSession(id);
    return withOfflineFallback(
      () => request(`/api/sessions/${id}`),
      () => offlineEngine.getSession(id)
    );
  },
  submitAnswer: async (id, body) => {
    if (isOfflineSessionId(id)) {
      const res = await offlineEngine.submitAnswer(id, body);
      emitOfflineChange();
      if (res.session_completed && navigator.onLine && !_offlineMode) {
        syncWithServer({ silent: true }).catch(() => {});
      }
      return res;
    }
    return request(`/api/sessions/${id}/answer`, { method: 'POST', body });
  },
  finishSession: async (id, body = {}) => {
    if (isOfflineSessionId(id)) {
      const res = await offlineEngine.finishSession(id, body);
      emitOfflineChange();
      if (navigator.onLine && !_offlineMode) {
        syncWithServer({ silent: true }).catch(() => {});
      }
      return res;
    }
    return request(`/api/sessions/${id}/finish`, { method: 'POST', body });
  },
  getSessionSummary: (id) => {
    if (isOfflineSessionId(id)) return offlineEngine.getSessionSummary(id);
    return request(`/api/sessions/${id}/summary`);
  },
  deleteSession: (id) => {
    if (isOfflineSessionId(id)) return offlineEngine.deleteSession(id);
    requireOnline('Eliminar sesión del servidor');
    return request(`/api/sessions/${id}`, { method: 'DELETE' });
  },

  // Settings
  getSettings: () =>
    withOfflineFallback(
      () => request('/api/settings'),
      () => offlineEngine.getSettings()
    ),
  updateSettings: async (body) => {
    requireOnline('Guardar ajustes en el servidor');
    const res = await request('/api/settings', { method: 'PUT', body });
    scheduleBackgroundSnapshotRefresh();
    return res;
  },
  testAiConnection: () => {
    requireOnline('Probar conexión con IA');
    return request('/api/settings/test-ai', { method: 'POST' });
  },
};
