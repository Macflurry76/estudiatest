import { api } from './api.js';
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
  if (navHome) navHome.style.display = authenticated ? '' : 'none';
  if (navSettings) navSettings.style.display = authenticated ? '' : 'none';
  if (btnLogout) btnLogout.style.display = authenticated ? '' : 'none';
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
  authState = await api.authStatus();
  setNavVisible(authState.authenticated);
  return authState;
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
    if (!authState.authenticated) {
      await renderLoginView(root, authState, async () => {
        await refreshAuthStatus();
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
    } else if ((m = rawHash.match(/^\/sessions\/(\d+)\/summary$/))) {
      await renderSummaryView(root, Number(m[1]), navigate);
    } else if ((m = rawHash.match(/^\/sessions\/(\d+)$/))) {
      activeCleanup = await renderQuizView(root, Number(m[1]), navigate);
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

async function init() {
  setTheme(localStorage.getItem('estudiatest_theme') || 'light');

  document.getElementById('nav-home')?.addEventListener('click', () => navigate('/'));
  document.getElementById('nav-settings')?.addEventListener('click', () => navigate('/settings'));
  document.getElementById('btn-theme-toggle')?.addEventListener('click', async () => {
    const next = getTheme() === 'dark' ? 'light' : 'dark';
    setTheme(next);
    if (authState.authenticated) {
      try {
        await api.updateSettings({ theme: next });
      } catch {
        // local change already applied
      }
    }
  });

  document.getElementById('btn-logout')?.addEventListener('click', async () => {
    await api.authLogout();
    showToast('Sesión bloqueada.', 'info');
    route();
  });

  window.addEventListener('estudiatest:unauthorized', () => {
    if (authState.authenticated) {
      authState.authenticated = false;
      setNavVisible(false);
      route();
    }
  });

  window.addEventListener('hashchange', route);

  try {
    await refreshAuthStatus();
    if (authState.authenticated) {
      const st = await api.getSettings();
      if (st.theme) setTheme(st.theme);
    }
  } catch {
    // route() will handle state
  }

  route();
}

init();
