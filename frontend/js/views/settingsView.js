import { api, isOfflineMode } from '../api.js';
import { escapeHtml, formatDateShort, setTheme, showToast } from '../ui.js';
import { detectDeviceLabel, getBiometricSupport, registerBiometricPasskey } from '../webauthn.js';

export async function renderSettingsView(root, navigate) {
  const offlineNow = isOfflineMode();
  const [settings, offlineStatus, bio] = await Promise.all([
    api.getSettings(),
    api.getOfflineStatus(),
    getBiometricSupport(),
  ]);

  let authStatus = { username: 'offline' };
  let credentials = [];
  if (!offlineNow) {
    try {
      [authStatus, credentials] = await Promise.all([
        api.authStatus(),
        api.webauthnListCredentials(),
      ]);
    } catch {
      // handled gracefully
    }
  }

  const renderPage = (st, creds, offSt) => {
    const httpsActive = bio.secure;
    const defaultDevice = detectDeviceLabel();
    const isOff = isOfflineMode();

    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">Ajustes y Seguridad</h1>
          <p class="page-subtitle">Gestiona el modo sin conexión (modo avión), Face ID / Touch ID / huella, contraseña maestra, generador de tests y preferencias.</p>
        </div>
      </div>

      <div style="display:flex; flex-direction:column; gap:20px; max-width:780px;">
        <!-- Modo Sin Conexión (Modo Avión / Metro) -->
        <section class="card">
          <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px; margin-bottom:10px;">
            <h2 style="margin:0; font-size:18px;">Modo sin conexión (Modo Avión / Metro)</h2>
            <span class="badge ${isOff ? 'badge-warning' : offSt.hasSnapshot ? 'badge-success' : ''}">
              ${isOff ? '✈ Sin conexión ahora' : offSt.hasSnapshot ? '✓ Listo para modo avión' : 'No descargado aún'}
            </span>
          </div>

          <p style="margin:0 0 14px; font-size:13.5px; color:var(--text-muted);">
            Guarda una copia de todas tus asignaturas, temas y preguntas en este dispositivo para hacer tests sin cobertura móvil. Al recuperar conexión, tus aciertos, fallos, notas y sesiones se sincronizan automáticamente con tu Synology.
          </p>

          <div class="stats-strip" style="margin-bottom:14px;">
            <div class="stat-box">
              <div class="stat-label">Asignaturas guardadas</div>
              <div class="stat-value">${offSt.subjectsCount}</div>
            </div>
            <div class="stat-box">
              <div class="stat-label">Preguntas offline</div>
              <div class="stat-value">${offSt.questionsCount}</div>
            </div>
            <div class="stat-box">
              <div class="stat-label">Pendientes de subir</div>
              <div class="stat-value ${offSt.pendingCount > 0 ? 'warning' : 'success'}">${offSt.pendingCount}</div>
            </div>
          </div>

          ${
            offSt.syncedAt
              ? `<p class="form-hint" style="margin:0 0 12px;">Última sincronización en este dispositivo: <strong>${formatDateShort(offSt.syncedAt)}</strong></p>`
              : ''
          }

          <div style="display:flex; flex-wrap:wrap; gap:10px;">
            <button type="button" class="btn btn-primary" id="btn-settings-sync-now" ${isOff && !navigator.onLine ? 'disabled' : ''}>
              ${offSt.pendingCount > 0 ? `↻ Sincronizar ahora (${offSt.pendingCount})` : '↓ Actualizar copia offline ahora'}
            </button>
            <button type="button" class="btn btn-secondary" id="btn-force-refresh-app" ${isOff && !navigator.onLine ? 'disabled' : ''}>
              ↻ Recargar versión nueva de la app
            </button>
            ${
              offSt.hasSnapshot
                ? `<button type="button" class="btn btn-danger-soft" id="btn-clear-offline-cache">Borrar datos offline de este dispositivo</button>`
                : ''
            }
          </div>
        </section>

        ${
          isOff
            ? `<div class="alert-box warning">
                Estás en <strong>Modo Sin Conexión</strong>. Los ajustes de biometría, contraseña maestra y proveedor de IA solo se pueden modificar cuando vuelvas a tener conexión con tu Synology.
              </div>`
            : `
        <!-- Seguridad y Biometría -->
        <section class="card">
          <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px; margin-bottom:10px;">
            <h2 style="margin:0; font-size:18px;">Seguridad y acceso biométrico (Face ID / Huella)</h2>
            <span class="badge ${httpsActive ? 'badge-success' : 'badge-warning'}">
              ${httpsActive ? '🔒 Conexión segura (HTTPS / Local)' : '⚠ HTTP sin cifrar'}
            </span>
          </div>

          <p style="margin:0 0 14px; font-size:13.5px; color:var(--text-muted);">
            Sesión actual: <strong>${escapeHtml(authStatus.username || 'admin')}</strong>.
            Puedes registrar Face ID, Touch ID, huella Android o Windows Hello en cada dispositivo para entrar sin escribir la contraseña.
          </p>

          ${
            !httpsActive
              ? `<div class="alert-box warning">
                  <strong>Para activar Face ID / Touch ID / Huella desde el móvil o iPad:</strong><br />
                  Apple y Android exigen por seguridad que la web se abra por <strong>HTTPS</strong>.
                  En Synology puedes activarlo gratis desde <em>Panel de Control → Portal de inicio de sesión → Avanzado → Proxy inverso</em> apuntando tu dominio <code>*.synology.me</code> (con certificado Let's Encrypt) al puerto <code>8765</code>, o usando <strong>Tailscale</strong>.
                </div>`
              : ''
          }

          <div class="form-row" style="align-items:flex-end; margin-bottom:14px;">
            <div class="form-group" style="margin-bottom:0;">
              <label for="bio-device-name">Nombre de este dispositivo</label>
              <input type="text" class="form-control" id="bio-device-name" value="${escapeHtml(defaultDevice)}" maxlength="80" />
            </div>
            <div>
              <button type="button" class="btn btn-primary" id="btn-register-biometrics" ${!httpsActive || !bio.supported ? 'disabled' : ''} style="width:100%;">
                + Activar Face ID / Touch ID / Huella
              </button>
            </div>
          </div>

          <div style="margin-bottom:18px;">
            <div style="font-size:13px; font-weight:600; color:var(--text-secondary); margin-bottom:8px;">
              Dispositivos biométricos autorizados (${creds.length})
            </div>
            ${
              creds.length === 0
                ? `<div class="form-hint">Todavía no has registrado ningún dispositivo con Face ID o huella.</div>`
                : `<div style="display:flex; flex-direction:column; gap:8px;">
                    ${creds
                      .map(
                        (c) => `
                        <div class="resume-row">
                          <div class="resume-meta">
                            <strong>${escapeHtml(c.device_name)}</strong>
                            <span>Añadido: ${formatDateShort(c.created_at)}${c.last_used_at ? ` · Último uso: ${formatDateShort(c.last_used_at)}` : ''}</span>
                          </div>
                          <button type="button" class="btn btn-danger-soft btn-sm" data-del-cred="${c.id}">Revocar</button>
                        </div>`
                      )
                      .join('')}
                  </div>`
            }
          </div>

          <details class="details-toggle">
            <summary>Cambiar contraseña maestra o cerrar sesiones en otros dispositivos</summary>
            <form id="change-password-form" style="margin-bottom:14px;">
              <div class="form-row">
                <div class="form-group">
                  <label for="cp-current">Contraseña actual</label>
                  <input type="password" class="form-control" id="cp-current" autocomplete="current-password" required />
                </div>
                <div class="form-group">
                  <label for="cp-new">Nueva contraseña (mín. 8 caracteres)</label>
                  <input type="password" class="form-control" id="cp-new" autocomplete="new-password" minlength="8" required />
                </div>
              </div>
              <button type="submit" class="btn btn-secondary btn-sm">Actualizar contraseña</button>
            </form>
            <div style="padding-top:12px; border-top:1px solid var(--border); display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:10px;">
              <span class="form-hint" style="margin:0;">Cierra inmediatamente el acceso en todos los móviles, tablets y PCs conectados.</span>
              <button type="button" class="btn btn-danger-soft btn-sm" id="btn-logout-all">Cerrar todas las sesiones</button>
            </div>
          </details>
        </section>

        <!-- Configuración IA y Preferencias de Estudio -->
        <form id="settings-form" style="display:flex; flex-direction:column; gap:20px;">
          <section class="card">
            <h2 style="margin:0 0 6px; font-size:18px;">Motor de generación de tests desde temario (IA opcional)</h2>
            <p style="margin:0 0 16px; font-size:13.5px; color:var(--text-muted);">
              EstudiaTest funciona al 100% sin API externa para importar PDFs de tests + soluciones y generar preguntas en Modo Local.
              Si deseas generar preguntas avanzadas tipo oposición a partir de tus temarios en PDF, puedes conectar Google Gemini, OpenAI o tu propio servidor <strong>Ollama</strong> en la red local.
            </p>

            <div class="form-group">
              <label for="st-ai-provider">Proveedor de IA</label>
              <select class="form-control" id="st-ai-provider">
                <option value="none" ${st.ai_provider === 'none' ? 'selected' : ''}>Sin IA (Modo Local offline integrado)</option>
                <option value="gemini" ${st.ai_provider === 'gemini' ? 'selected' : ''}>Google Gemini API (recomendado · capa gratuita disponible)</option>
                <option value="openai" ${st.ai_provider === 'openai' ? 'selected' : ''}>OpenAI / Endpoint compatible</option>
                <option value="ollama" ${st.ai_provider === 'ollama' ? 'selected' : ''}>Ollama local (autoalojado en Synology / red local)</option>
              </select>
            </div>

            <div id="ai-config-fields" style="display:${st.ai_provider === 'none' ? 'none' : 'block'};">
              <div class="form-group" id="ai-key-group" style="display:${st.ai_provider === 'ollama' ? 'none' : 'block'};">
                <label for="st-ai-key">API Key ${st.ai_has_api_key ? `<span class="badge badge-success">Guardada (${escapeHtml(st.ai_api_key_masked)})</span>` : ''}</label>
                <input type="password" class="form-control" id="st-ai-key" placeholder="${st.ai_has_api_key ? 'Dejar vacío para mantener la clave actual' : 'Pega tu API key aquí'}" autocomplete="off" />
              </div>

              <div class="form-row">
                <div class="form-group">
                  <label for="st-ai-model">Modelo (opcional)</label>
                  <input type="text" class="form-control" id="st-ai-model" value="${escapeHtml(st.ai_model || '')}" placeholder="Ej. gemini-2.5-flash, gpt-4o-mini, llama3.1" />
                  <div class="form-hint">Si lo dejas vacío se usa el modelo recomendado del proveedor.</div>
                </div>

                <div class="form-group" id="ai-url-group" style="display:${st.ai_provider === 'gemini' ? 'none' : 'block'};">
                  <label for="st-ai-url">URL base (Ollama o API compatible)</label>
                  <input type="text" class="form-control" id="st-ai-url" value="${escapeHtml(st.ai_base_url || 'http://host.docker.internal:11434')}" placeholder="http://192.168.1.50:11434" />
                </div>
              </div>

              <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
                <button type="button" class="btn btn-secondary btn-sm" id="btn-test-ai">Probar conexión con IA</button>
                <span id="ai-test-result" style="font-size:13px;"></span>
              </div>
            </div>
          </section>

          <section class="card">
            <h2 style="margin:0 0 14px; font-size:18px;">Preferencias por defecto para los tests</h2>

            <div class="form-group">
              <label class="checkbox-row">
                <input type="checkbox" id="st-repeat-wrong" ${st.default_repeat_wrong ? 'checked' : ''} />
                <span>Activar reincidencia automática al fallar una pregunta (volverá a preguntarla más tarde avisando que es repetida)</span>
              </label>
            </div>

            <div class="form-row">
              <div class="form-group">
                <label for="st-repeat-delay">Distancia de repetición (en preguntas)</label>
                <input type="number" class="form-control" id="st-repeat-delay" min="1" max="20" value="${st.default_repeat_delay}" />
              </div>

              <div class="form-group">
                <label for="st-penalty">Penalización por defecto</label>
                <select class="form-control" id="st-penalty">
                  <option value="0" ${st.default_penalty === 0 ? 'selected' : ''}>Sin penalización</option>
                  <option value="0.25" ${st.default_penalty === 0.25 ? 'selected' : ''}>-0,25 por fallo</option>
                  <option value="0.33" ${st.default_penalty === 0.33 ? 'selected' : ''}>-0,33 por fallo</option>
                  <option value="0.5" ${st.default_penalty === 0.5 ? 'selected' : ''}>-0,50 por fallo</option>
                </select>
              </div>
            </div>

            <div style="display:flex; flex-direction:column; gap:8px; margin-bottom:14px;">
              <label class="checkbox-row">
                <input type="checkbox" id="st-repeat-until" ${st.default_repeat_until_correct ? 'checked' : ''} />
                <span>Seguir repitiendo una pregunta fallada hasta acertarla</span>
              </label>
              <label class="checkbox-row">
                <input type="checkbox" id="st-shuffle" ${st.default_shuffle_options ? 'checked' : ''} />
                <span>Barajar orden de opciones (A/B/C/D) por defecto</span>
              </label>
            </div>

            <div class="form-group" style="margin-bottom:0;">
              <label for="st-theme">Tema visual</label>
              <select class="form-control" id="st-theme" style="max-width:240px;">
                <option value="light" ${st.theme === 'light' ? 'selected' : ''}>Claro (papel cálido)</option>
                <option value="dark" ${st.theme === 'dark' ? 'selected' : ''}>Oscuro (estudio nocturno)</option>
              </select>
            </div>
          </section>

          <div>
            <button type="submit" class="btn btn-primary btn-lg" id="btn-save-settings">Guardar ajustes</button>
          </div>
        </form>`
        }
      </div>
    `;

    // Offline sync actions
    root.querySelector('#btn-settings-sync-now')?.addEventListener('click', async () => {
      const btn = root.querySelector('#btn-settings-sync-now');
      btn.disabled = true;
      btn.textContent = 'Sincronizando...';
      try {
        const res = await api.syncWithServer({ silent: false });
        const refreshed = await api.getOfflineStatus();
        showToast(
          res.appliedSessions > 0
            ? `Subidos ${res.appliedSessions} test(s) y guardadas ${refreshed.questionsCount} preguntas para modo avión.`
            : `Copia offline actualizada (${refreshed.questionsCount} preguntas listas).`,
          'success'
        );
        renderPage(st, creds, refreshed);
      } catch (err) {
        showToast(err.message || 'Error al sincronizar.', 'error');
        btn.disabled = false;
        btn.textContent = '↓ Actualizar copia offline ahora';
      }
    });

    root.querySelector('#btn-force-refresh-app')?.addEventListener('click', async () => {
      const btn = root.querySelector('#btn-force-refresh-app');
      btn.disabled = true;
      btn.textContent = 'Actualizando...';
      try {
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(keys.map((k) => caches.delete(k)));
        }
        if ('serviceWorker' in navigator) {
          const regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.map((r) => r.update().catch(() => {})));
        }
        await api.syncWithServer({ silent: true }).catch(() => {});
        window.location.reload();
      } catch {
        window.location.reload();
      }
    });

    root.querySelector('#btn-clear-offline-cache')?.addEventListener('click', async () => {
      if (!confirm('¿Borrar todos los tests guardados en este dispositivo para modo avión? (Los datos de tu Synology no se borran).')) return;
      await api.clearOfflineData();
      const refreshed = await api.getOfflineStatus();
      showToast('Caché offline eliminada de este dispositivo.', 'info');
      renderPage(st, creds, refreshed);
    });

    if (isOff) return;

    // Biometrics registration
    root.querySelector('#btn-register-biometrics')?.addEventListener('click', async () => {
      const btn = root.querySelector('#btn-register-biometrics');
      const devName = root.querySelector('#bio-device-name').value.trim();
      btn.disabled = true;
      btn.textContent = 'Verifica con tu Face ID / huella...';
      try {
        await registerBiometricPasskey(devName);
        showToast('Dispositivo biométrico registrado correctamente.', 'success');
        const refreshedCreds = await api.webauthnListCredentials();
        renderPage(st, refreshedCreds, offSt);
      } catch (err) {
        showToast(err.message || 'No se pudo registrar la biometría.', 'error');
        btn.disabled = false;
        btn.textContent = '+ Activar Face ID / Touch ID / Huella';
      }
    });

    root.querySelectorAll('[data-del-cred]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('¿Revocar el acceso biométrico de este dispositivo?')) return;
        await api.webauthnDeleteCredential(btn.dataset.delCred);
        showToast('Dispositivo revocado.', 'info');
        const refreshedCreds = await api.webauthnListCredentials();
        renderPage(st, refreshedCreds, offSt);
      });
    });

    // Change password
    root.querySelector('#change-password-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api.authChangePassword({
          current_password: root.querySelector('#cp-current').value,
          new_password: root.querySelector('#cp-new').value,
        });
        root.querySelector('#cp-current').value = '';
        root.querySelector('#cp-new').value = '';
        showToast('Contraseña actualizada y demás sesiones cerradas.', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    root.querySelector('#btn-logout-all')?.addEventListener('click', async () => {
      if (!confirm('¿Cerrar sesión en todos los dispositivos ahora? Tendrás que volver a iniciar sesión.')) return;
      await api.authLogoutAll();
      showToast('Todas las sesiones han sido revocadas.', 'info');
      if (navigate) navigate('/');
      else window.location.reload();
    });

    // AI & study settings
    const providerSel = root.querySelector('#st-ai-provider');
    const aiFields = root.querySelector('#ai-config-fields');
    const keyGroup = root.querySelector('#ai-key-group');
    const urlGroup = root.querySelector('#ai-url-group');

    providerSel.addEventListener('change', () => {
      const p = providerSel.value;
      aiFields.style.display = p === 'none' ? 'none' : 'block';
      keyGroup.style.display = p === 'ollama' ? 'none' : 'block';
      urlGroup.style.display = p === 'gemini' ? 'none' : 'block';
    });

    const saveCurrent = async () => {
      const keyVal = root.querySelector('#st-ai-key').value.trim();
      const payload = {
        ai_provider: providerSel.value,
        ai_model: root.querySelector('#st-ai-model').value.trim(),
        ai_base_url: root.querySelector('#st-ai-url').value.trim(),
        default_repeat_wrong: root.querySelector('#st-repeat-wrong').checked,
        default_repeat_delay: Number(root.querySelector('#st-repeat-delay').value) || 3,
        default_repeat_until_correct: root.querySelector('#st-repeat-until').checked,
        default_penalty: Number(root.querySelector('#st-penalty').value) || 0,
        default_shuffle_options: root.querySelector('#st-shuffle').checked,
        theme: root.querySelector('#st-theme').value,
      };
      if (keyVal) payload.ai_api_key = keyVal;
      const updated = await api.updateSettings(payload);
      setTheme(updated.theme);
      return updated;
    };

    root.querySelector('#settings-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const updated = await saveCurrent();
        showToast('Ajustes guardados correctamente.', 'success');
        renderPage(updated, creds, offSt);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    root.querySelector('#btn-test-ai')?.addEventListener('click', async () => {
      const out = root.querySelector('#ai-test-result');
      out.textContent = 'Probando conexión...';
      out.style.color = 'var(--text-muted)';
      try {
        await saveCurrent();
        const res = await api.testAiConnection();
        out.textContent = res.message;
        out.style.color = res.ok ? 'var(--success)' : 'var(--danger)';
      } catch (err) {
        out.textContent = err.message;
        out.style.color = 'var(--danger)';
      }
    });
  };

  renderPage(settings, credentials, offlineStatus);
}
