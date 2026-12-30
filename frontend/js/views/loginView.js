import { api } from '../api.js';
import { escapeHtml, showToast } from '../ui.js';
import { getBiometricSupport, loginWithBiometricPasskey } from '../webauthn.js';

export async function renderLoginView(root, authStatus, onAuthenticated) {
  const bio = await getBiometricSupport();

  if (authStatus.setup_required) {
    root.innerHTML = `
      <section class="auth-shell">
        <div class="card auth-card">
          <div class="auth-brand">
            <span class="brand-mark" aria-hidden="true">ET</span>
            <div>
              <h1 class="page-title" style="font-size:26px;">Protege tu EstudiaTest</h1>
              <p class="page-subtitle" style="margin-top:2px;">Primer inicio · Crea tu usuario y contraseña maestra</p>
            </div>
          </div>

          <div class="alert-box">
            Tu instancia está protegida desde el primer momento. Tras crear esta cuenta podrás activar <strong>Face ID, Touch ID o huella</strong> desde Ajustes.
          </div>

          <form id="setup-form">
            <div class="form-group">
              <label for="setup-username">Nombre de usuario</label>
              <input type="text" class="form-control" id="setup-username" value="admin" autocomplete="username" required minlength="2" maxlength="60" />
            </div>
            <div class="form-group">
              <label for="setup-password">Contraseña maestra (mínimo 8 caracteres)</label>
              <input type="password" class="form-control" id="setup-password" autocomplete="new-password" required minlength="8" maxlength="128" placeholder="Usa una contraseña fuerte" />
            </div>
            <div class="form-group">
              <label for="setup-password-confirm">Repetir contraseña</label>
              <input type="password" class="form-control" id="setup-password-confirm" autocomplete="new-password" required minlength="8" maxlength="128" />
            </div>
            <button type="submit" class="btn btn-primary btn-lg" id="btn-setup-submit" style="width:100%;">
              Crear cuenta y entrar
            </button>
          </form>
        </div>
      </section>
    `;

    root.querySelector('#setup-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = root.querySelector('#setup-username').value.trim();
      const password = root.querySelector('#setup-password').value;
      const confirmPw = root.querySelector('#setup-password-confirm').value;
      if (password !== confirmPw) {
        showToast('Las contraseñas no coinciden.', 'error');
        return;
      }
      const btn = root.querySelector('#btn-setup-submit');
      btn.disabled = true;
      btn.textContent = 'Creando cuenta segura...';
      try {
        await api.authSetup({ username, password });
        showToast('Cuenta protegida creada correctamente.', 'success');
        onAuthenticated();
      } catch (err) {
        showToast(err.message, 'error');
        btn.disabled = false;
        btn.textContent = 'Crear cuenta y entrar';
      }
    });
    return;
  }

  const canUseBiometrics = authStatus.has_passkeys && bio.secure && bio.supported;

  root.innerHTML = `
    <section class="auth-shell">
      <div class="card auth-card">
        <div class="auth-brand">
          <span class="brand-mark" aria-hidden="true">ET</span>
          <div>
            <h1 class="page-title" style="font-size:26px;">Iniciar sesión</h1>
            <p class="page-subtitle" style="margin-top:2px;">Acceso privado a tus tests en Synology</p>
          </div>
        </div>

        ${
          canUseBiometrics
            ? `
            <div style="margin-bottom:18px;">
              <button type="button" class="btn btn-primary btn-lg" id="btn-biometric-login" style="width:100%;">
                Entrar con Face ID / Touch ID / Huella
              </button>
              <div class="auth-divider"><span>o usa tu contraseña</span></div>
            </div>`
            : ''
        }

        ${
          authStatus.has_passkeys && !bio.secure
            ? `<div class="alert-box warning" style="font-size:13px;">
                Tienes biometría registrada, pero estás entrando por HTTP sin cifrar. Abre tu dirección HTTPS de Synology para usar Face ID o huella.
              </div>`
            : ''
        }

        <form id="login-form">
          <div class="form-group">
            <label for="login-username">Usuario</label>
            <input type="text" class="form-control" id="login-username" autocomplete="username" required placeholder="admin" />
          </div>
          <div class="form-group">
            <label for="login-password">Contraseña</label>
            <input type="password" class="form-control" id="login-password" autocomplete="current-password" required />
          </div>
          <button type="submit" class="btn ${canUseBiometrics ? 'btn-secondary' : 'btn-primary'} btn-lg" id="btn-login-submit" style="width:100%;">
            Entrar con contraseña
          </button>
        </form>
      </div>
    </section>
  `;

  root.querySelector('#btn-biometric-login')?.addEventListener('click', async () => {
    const btn = root.querySelector('#btn-biometric-login');
    btn.disabled = true;
    btn.textContent = 'Esperando verificación biométrica...';
    try {
      await loginWithBiometricPasskey();
      showToast('Acceso biométrico verificado.', 'success');
      onAuthenticated();
    } catch (err) {
      showToast(err.message || 'No se pudo completar Face ID / huella.', 'error');
      btn.disabled = false;
      btn.textContent = 'Entrar con Face ID / Touch ID / Huella';
    }
  });

  root.querySelector('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = root.querySelector('#btn-login-submit');
    btn.disabled = true;
    btn.textContent = 'Verificando...';
    try {
      await api.authLogin({
        username: root.querySelector('#login-username').value.trim(),
        password: root.querySelector('#login-password').value,
      });
      showToast('Sesión iniciada.', 'success');
      onAuthenticated();
    } catch (err) {
      showToast(err.message, 'error');
      btn.disabled = false;
      btn.textContent = 'Entrar con contraseña';
    }
  });
}
