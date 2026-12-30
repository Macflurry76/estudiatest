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
  return data;
}

export const api = {
  // Auth & Biometrics (WebAuthn)
  authStatus: () => request('/api/auth/status'),
  authSetup: (body) => request('/api/auth/setup', { method: 'POST', body }),
  authLogin: (body) => request('/api/auth/login', { method: 'POST', body }),
  authLogout: () => request('/api/auth/logout', { method: 'POST' }),
  authLogoutAll: () => request('/api/auth/logout-all', { method: 'POST' }),
  authChangePassword: (body) => request('/api/auth/change-password', { method: 'POST', body }),
  webauthnListCredentials: () => request('/api/auth/webauthn/credentials'),
  webauthnDeleteCredential: (id) => request(`/api/auth/webauthn/credentials/${id}`, { method: 'DELETE' }),
  webauthnRegisterOptions: () => request('/api/auth/webauthn/register/options', { method: 'POST' }),
  webauthnRegisterVerify: (body) => request('/api/auth/webauthn/register/verify', { method: 'POST', body }),
  webauthnLoginOptions: () => request('/api/auth/webauthn/login/options', { method: 'POST' }),
  webauthnLoginVerify: (body) => request('/api/auth/webauthn/login/verify', { method: 'POST', body }),

  // Subjects
  listSubjects: () => request('/api/subjects'),
  createSubject: (body) => request('/api/subjects', { method: 'POST', body }),
  getSubject: (id) => request(`/api/subjects/${id}`),
  updateSubject: (id, body) => request(`/api/subjects/${id}`, { method: 'PUT', body }),
  deleteSubject: (id) => request(`/api/subjects/${id}`, { method: 'DELETE' }),
  exportSubject: (id) => request(`/api/subjects/${id}/export`),
  importSubject: (body) => request('/api/subjects/import', { method: 'POST', body }),

  // Topics & Questions
  createTopic: (subjectId, body) => request(`/api/subjects/${subjectId}/topics`, { method: 'POST', body }),
  getTopic: (topicId) => request(`/api/topics/${topicId}`),
  updateTopic: (topicId, body) => request(`/api/topics/${topicId}`, { method: 'PUT', body }),
  deleteTopic: (topicId) => request(`/api/topics/${topicId}`, { method: 'DELETE' }),
  resetTopicStats: (topicId) => request(`/api/topics/${topicId}/reset-stats`, { method: 'POST' }),

  listQuestions: (topicId, { search = '', filterBy = 'all' } = {}) => {
    const params = new URLSearchParams();
    if (search) params.set('search', search);
    if (filterBy && filterBy !== 'all') params.set('filter_by', filterBy);
    const qs = params.toString();
    return request(`/api/topics/${topicId}/questions${qs ? `?${qs}` : ''}`);
  },
  createQuestion: (topicId, body) => request(`/api/topics/${topicId}/questions`, { method: 'POST', body }),
  updateQuestion: (questionId, body) => request(`/api/questions/${questionId}`, { method: 'PUT', body }),
  deleteQuestion: (questionId) => request(`/api/questions/${questionId}`, { method: 'DELETE' }),

  // Imports & Syllabus generation
  parseTestFiles: (formData) => request('/api/imports/parse-test', { method: 'POST', body: formData }),
  generateFromSyllabus: (formData) => request('/api/imports/generate-from-syllabus', { method: 'POST', body: formData }),
  commitImport: (body) => request('/api/imports/commit', { method: 'POST', body }),

  // Sessions
  listSessions: (params = {}) => {
    const sp = new URLSearchParams();
    if (params.subject_id) sp.set('subject_id', params.subject_id);
    if (params.status) sp.set('status', params.status);
    if (params.limit) sp.set('limit', params.limit);
    const qs = sp.toString();
    return request(`/api/sessions${qs ? `?${qs}` : ''}`);
  },
  createSession: (body) => request('/api/sessions', { method: 'POST', body }),
  getSession: (id) => request(`/api/sessions/${id}`),
  submitAnswer: (id, body) => request(`/api/sessions/${id}/answer`, { method: 'POST', body }),
  finishSession: (id, body = {}) => request(`/api/sessions/${id}/finish`, { method: 'POST', body }),
  getSessionSummary: (id) => request(`/api/sessions/${id}/summary`),
  deleteSession: (id) => request(`/api/sessions/${id}`, { method: 'DELETE' }),

  // Settings
  getSettings: () => request('/api/settings'),
  updateSettings: (body) => request('/api/settings', { method: 'PUT', body }),
  testAiConnection: () => request('/api/settings/test-ai', { method: 'POST' }),
};
