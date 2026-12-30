import { api, isOfflineMode, isSyncing, setOfflineMode, syncWithServer } from './api.js';
import { offlineStore } from './offlineStore.js';
import { getTheme, setTheme, showToast } from './ui.js';
import { renderLoginView } from './views/loginView.js';
import { renderQuizView } from './views/quizView.js';
import { renderSettingsView } from './views/settingsView.js';
import { renderSubjectDetailView } from './views/subjectDetailView.js';
import { renderSubjectsView } from './views/subjectsView.js';
import { renderSummaryView } from './views/summaryView.js';
import { renderTopicDetailView } from './views/topicDetailView.js';

let activeCleanup = null;
let authState = { setup_required: false, authenticated: false, username: null, has_passkeys: false };

function setNavVisible(authenticated) {
  const navHome = document.getElementById('nav-home');
  const navSettings = document.getElementById('nav-settings');
  const btnLogout = document.getElementById('btn-logout');
  const btnSync = document.getElementById('btn-offline-sync');
  if (navHome) navHome.style.display = authenticated ? '' : 'none';
  if (navSettings) navSettings.style.display = authenticated ? '' : 'none';
  if (btnLogout) btnLogout.style.display = authenticated && !isOfflineMode() ? '' : 'none';
  if (btnSync) btnSync.style.display = authenticated ? '' : 'none';
}

async function updateSyncPill() {
  const pill = document.getElementById('btn-offline-sync');
  if (!pill || !authState.authenticated) return;

  const st = await offlineStore.getStatusSummary();
  pill.className = 'sync-pill';

  if (isSyncing()) {
    pill.textContent = '↻ Sincronizando...';
    pill.classList.add('sync-busy');
    return;
  }

  if (isOfflineMode()) {
    pill.textContent = st.pendingCount > 0 ? `✈ Offline (${st.pendingCount})` : '✈ Sin conexión';
    pill.classList.add('sync-offline');
    pill.title = 'Modo avión activo · Tus progresos se sincronizarán automáticamente al recuperar conexión.';
    return;
  }

  if (st.pendingCount > 0) {
    pill.textContent = `↻ Sincronizar (${st.pendingCount})`;
    pill.classList.add('sync-pending');
    pill.title = 'Hay resultados hechos sin conexión pendientes de subir al Synology.';
    return;
  }

  if (st.hasSnapshot) {
    pill.textContent = '✓ Offline listo';
    pill.classList.add('sync-ready');
    pill.title = `${st.questionsCount} preguntas guardadas en este dispositivo para modo avión. Pulsa para actualizar.`;
  } else {
    pill.textContent = '↓ Guardar offline';
    pill.title = 'Descarga tus asignaturas y tests en este dispositivo para estudiar sin internet.';
  }
}

function navigate(path) {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  if (window.location.hash === `#${normalized}`) {
    route();
  } else {
    window.location.hash = `#${normalized}`;
  }
}

async function refreshAuthStatus() {
  if (!navigator.onLine) {
    const hasOffline = await offlineStore.hasSnapshot();
    setOfflineMode(true);
    if (hasOffline) {
      const snap = await offlineStore.getSnapshot();
      authState = { setup_required: false, authenticated: true, username: snap.username || 'offline', has_passkeys: false };
      setNavVisible(true);
      await updateSyncPill();
      return authState;
    }
    authState = { setup_required: false, authenticated: false, offline_empty: true };
    setNavVisible(false);
    return authState;
  }

  try {
    authState = await api.authStatus();
    setOfflineMode(false);
    setNavVisible(authState.authenticated);
    await updateSyncPill();
    return authState;
  } catch (err) {
    // Server unreachable (e.g., phone outside home without VPN or airplane mode) -> seamless offline fallback
    const hasOffline = await offlineStore.hasSnapshot();
    setOfflineMode(true);
    if (hasOffline) {
      const snap = await offlineStore.getSnapshot();
      authState = { setup_required: false, authenticated: true, username: snap.username || 'offline', has_passkeys: false };
      setNavVisible(true);
      await updateSyncPill();
      return authState;
    }
    authState = { setup_required: false, authenticated: false, offline_empty: true };
    setNavVisible(false);
    return authState;
  }
}

async function route() {
  if (typeof activeCleanup === 'function') {
    activeCleanup();
    activeCleanup = null;
  }

  const root = document.getElementById('app-root');
  root.innerHTML = `<div class="loading-screen"><div class="spinner"></div><p>Cargando...</p></div>`;

  try {
    await refreshAuthStatus();

    if (authState.offline_empty) {
      root.innerHTML = `
        <section class="auth-shell">
          <div class="card auth-card" style="text-align:center;">
            <h1 class="page-title" style="font-size:24px; margin-bottom:10px;">Sin conexión al Synology</h1>
            <p class="page-subtitle" style="margin:0 auto 18px;">
              Todavía no tienes tests descargados en este dispositivo. Conéctate una vez con internet a tu Synology, inicia sesión y tus asignaturas quedarán guardadas automáticamente para usarlas en modo avión.
            </p>
            <button type="button" class="btn btn-primary" id="btn-retry-online">Reintentar conexión</button>
          </div>
        </section>`;
      root.querySelector('#btn-retry-online')?.addEventListener('click', () => route());
      return;
    }

    if (!authState.authenticated) {
      await renderLoginView(root, authState, async () => {
        await refreshAuthStatus();
        // Automatically download snapshot & push pending offline changes right after sign-in!
        syncWithServer({ silent: true }).then(() => updateSyncPill()).catch(() => {});
        try {
          const st = await api.getSettings();
          if (st.theme) setTheme(st.theme);
        } catch {
          // ignore
        }
        route();
      });
      return;
    }

    const rawHash = (window.location.hash || '#/').replace(/^#/, '') || '/';
    document.getElementById('nav-home')?.classList.toggle(
      'active',
      rawHash === '/' || rawHash.startsWith('/subjects') || rawHash.startsWith('/topics')
    );
    document.getElementById('nav-settings')?.classList.toggle('active', rawHash === '/settings');

    let m;
    if (rawHash === '/' || rawHash === '') {
      await renderSubjectsView(root, navigate);
    } else if ((m = rawHash.match(/^\/subjects\/(\d+)$/))) {
      await renderSubjectDetailView(root, Number(m[1]), navigate);
    } else if ((m = rawHash.match(/^\/topics\/(\d+)$/))) {
      await renderTopicDetailView(root, Number(m[1]), navigate);
    } else if ((m = rawHash.match(/^\/sessions\/([A-Za-z0-9_-]+)\/summary$/))) {
      await renderSummaryView(root, m[1], navigate);
    } else if ((m = rawHash.match(/^\/sessions\/([A-Za-z0-9_-]+)$/))) {
      activeCleanup = await renderQuizView(root, m[1], navigate);
    } else if (rawHash === '/settings') {
      await renderSettingsView(root, navigate);
    } else {
      navigate('/');
    }
  } catch (err) {
    console.error(err);
    root.innerHTML = `
      <div class="empty-state">
        <h3>Ha ocurrido un error</h3>
        <p>${err.message || 'No se pudo cargar la vista solicitada.'}</p>
        <button class="btn btn-primary" id="btn-error-home">Volver al inicio</button>
      </div>`;
    document.getElementById('btn-error-home')?.addEventListener('click', () => navigate('/'));
  }
}

async function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    try {
      const hadController = Boolean(navigator.serviceWorker.controller);
      let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (hadController && !reloaded) {
          reloaded = true;
          window.location.reload();
        }
      });
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' });
      reg.update().catch(() => {});
    } catch {
      // Service Worker requires HTTPS or localhost; ignore gracefully on plain LAN HTTP
    }
  }
}

async function init() {
  setTheme(localStorage.getItem('estudiatest_theme') || 'light');
  registerServiceWorker();

  document.getElementById('nav-home')?.addEventListener('click', () => navigate('/'));
  document.getElementById('nav-settings')?.addEventListener('click', () => navigate('/settings'));

  document.getElementById('btn-theme-toggle')?.addEventListener('click', async () => {
    const next = getTheme() === 'dark' ? 'light' : 'dark';
    setTheme(next);
    if (authState.authenticated && !isOfflineMode()) {
      try {
        await api.updateSettings({ theme: next });
      } catch {
        // local change already applied
      }
    }
  });

  document.getElementById('btn-offline-sync')?.addEventListener('click', async () => {
    if (isOfflineMode() && !navigator.onLine) {
      showToast('Estás en modo sin conexión. Tus progresos se sincronizarán al recuperar cobertura.', 'info');
      return;
    }
    try {
      const res = await syncWithServer({ silent: false });
      const st = await offlineStore.getStatusSummary();
      if (res.appliedSessions > 0 || res.appliedUpdates > 0) {
        showToast(
          `Sincronizado: ${res.appliedSessions} test(s) subido(s) y ${st.questionsCount} preguntas actualizadas offline.`,
          'success'
        );
      } else {
        showToast(`Modo avión listo: ${st.questionsCount} preguntas guardadas en este dispositivo.`, 'success');
      }
      await updateSyncPill();
    } catch (err) {
      showToast(err.message || 'No se pudo sincronizar ahora.', 'error');
    }
  });

  document.getElementById('btn-logout')?.addEventListener('click', async () => {
    try {
      await api.authLogout();
    } catch {
      // ignore if network dropped
    }
    showToast('Sesión bloqueada.', 'info');
    route();
  });

  window.addEventListener('estudiatest:offline-state-changed', () => {
    setNavVisible(authState.authenticated);
    updateSyncPill();
  });

  window.addEventListener('offline', async () => {
    setOfflineMode(true);
    setNavVisible(authState.authenticated);
    await updateSyncPill();
    if (await offlineStore.hasSnapshot()) {
      showToast('Modo sin conexión activo. Puedes seguir estudiando tus tests.', 'info');
    }
  });

  window.addEventListener('online', async () => {
    setOfflineMode(false);
    setNavVisible(authState.authenticated);
    await updateSyncPill();
    if (authState.authenticated) {
      const res = await syncWithServer({ silent: true });
      await updateSyncPill();
      if (res?.ok && (res.appliedSessions > 0 || res.appliedUpdates > 0)) {
        showToast(
          `Conexión recuperada · Sincronizados ${res.appliedSessions} test(s) con tu Synology.`,
          'success'
        );
      }
    }
  });

  window.addEventListener('estudiatest:unauthorized', () => {
    if (authState.authenticated && !isOfflineMode()) {
      authState.authenticated = false;
      setNavVisible(false);
      route();
    }
  });

  window.addEventListener('hashchange', route);

  try {
    await refreshAuthStatus();
    if (authState.authenticated && !isOfflineMode()) {
      // Auto-sync on startup so offline copy is always fresh before going into airplane mode
      syncWithServer({ silent: true }).then(() => updateSyncPill()).catch(() => {});
      const st = await api.getSettings();
      if (st.theme) setTheme(st.theme);
    }
  } catch {
    // route() handles fallback
  }

  route();
}

init();
