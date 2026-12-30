# EstudiaTest — App de Tests para Synology NAS + Portainer (100% sin SSH)

Aplicación web autoalojada para estudiar tests por asignaturas y temas, adaptada a **móvil (iPhone / Android), iPad / tablet y ordenador**, instalable como **PWA** en la pantalla de inicio y protegida con **contraseña maestra + Face ID / Touch ID / Huella (WebAuthn Passkeys)**.

---

## Instalación en Synology SOLO con Portainer (SIN SSH)

En tu Synology solo necesitas crear una carpeta en **File Station** y pegar la URL de este repositorio en **Portainer**.

### Paso 1: Crear la carpeta de datos en Synology (File Station)
1. Abre **File Station** en DSM y crea la carpeta:
   `/volume1/docker/estudiatest/data`
2. Como el contenedor se ejecuta **sin privilegios de root** (usuario `1000` por seguridad), da permiso de escritura solo a esa carpeta `data`:
   - Clic derecho en la carpeta `data` → **Propiedades** → pestaña **Permisos** → **Crear** → Usuario o grupo: **Everyone** (o *Todos*) → marca **Lectura** y **Escritura** → **Guardar**.
   *(El contenedor no puede ver ni tocar nada fuera de esa carpeta).*

### Paso 2: Desplegar en Portainer desde GitHub (3 clics)
1. Abre **Portainer** → menú izquierdo **Stacks** → **+ Add stack**.
2. **Name**: `estudiatest`.
3. En **Build method**, selecciona **Repository**.
4. **Repository URL**: `https://github.com/Macflurry76/estudiatest`
5. **Repository reference**: `refs/heads/main` (o déjalo vacío si Portainer usa `main` por defecto).
6. **Compose path**: `docker-compose.yml` (ya viene así por defecto).
7. Pulsa **Deploy the stack** y espera ~30 segundos mientras Portainer construye y arranca el contenedor automáticamente para la arquitectura de tu Synology (Intel, AMD o ARM64).

### Paso 3: Primer acceso y creación de tu cuenta
Abre en tu navegador:
```
http://IP_DE_TU_SYNOLOGY:8765
```
En el primer arranque te pedirá crear tu **usuario y contraseña maestra** (mínimo 8 caracteres).

---

## Activar Face ID / Touch ID / Huella y acceso seguro desde el móvil

Los navegadores móviles (Safari en iPhone/iPad y Chrome en Android) **exigen conexión HTTPS** para permitir Face ID, Touch ID o sensor de huella (WebAuthn). En Synology puedes activarlo gratis y sin tocar SSH en 2 minutos:

1. En **DSM → Panel de Control → Acceso externo → DDNS**, activa un dominio gratuito `tunombre.synology.me` (o usa **Tailscale** con HTTPS si no quieres abrir puertos en tu router — **Tailscale es la opción más segura para un NAS**).
2. En **Panel de Control → Seguridad → Certificado**, asegúrate de tener un certificado **Let's Encrypt** válido para tu dominio.
3. En **Panel de Control → Portal de inicio de sesión → Avanzado → Proxy inverso → Crear**:
   - **Origen**: Protocolo `HTTPS`, Nombre de host `tests.tunombre.synology.me` (o tu dominio), Puerto `443` (o el que prefieras).
   - **Destino**: Protocolo `HTTP`, Nombre de host `localhost`, Puerto `8765`.
4. Abre `https://tests.tunombre.synology.me` en tu iPhone, iPad o Android:
   - Inicia sesión con tu contraseña.
   - Entra en **Ajustes → Seguridad y acceso biométrico** y pulsa **+ Activar Face ID / Touch ID / Huella**.
   - *(Opcional)* Pulsa **Compartir → Añadir a pantalla de inicio** para usarla a pantalla completa como una app nativa.

---

## Modo sin conexión (Modo Avión / Metro)

Al entrar con HTTPS (`https://estudiatest.nautilus76.synology.me`), la app instala automáticamente un **Service Worker** y guarda una copia de todas tus asignaturas, temas y preguntas en tu móvil, iPad u ordenador (**IndexedDB**):

1. Verás el indicador verde **`✓ Offline listo`** en la barra superior (también puedes pulsar en él o ir a **Ajustes → Modo sin conexión** para actualizar la copia antes de salir).
2. Aunque pongas el móvil en **modo avión** o te quedes sin cobertura en el metro, la app abrirá instantáneamente y podrás hacer tests por tema o mezclando todos los temas, con corrección inmediata, **reincidencia en fallos con aviso de repetida**, notas personales y banderas.
3. En cuanto recuperes conexión (WiFi o datos móviles), la app subirá automáticamente tus sesiones completadas, aciertos, fallos y notas a tu Synology sin duplicar nada.

---

## Actualizar EstudiaTest en Portainer

Cuando haya una nueva versión en GitHub:
1. Abre **Portainer → Stacks → `estudiatest`**.
2. Pulsa **Pull and redeploy** (activando *Re-pull image / Rebuild*). Tus datos en `/volume1/docker/estudiatest/data` se mantienen intactos.

---

## Medidas de seguridad aplicadas para proteger tu NAS

- **Contenedor sin `root` (`uid 1000`) y solo lectura (`read_only: true`)**: no se puede modificar el código ni instalar nada dentro del contenedor.
- **`cap_drop: [ALL]` + `no-new-privileges:true`**: sin capacidades del kernel Linux ni posibilidad de escalar privilegios.
- **`tmpfs` con `noexec,nosuid`**, límite de RAM (`512m`) y límite de procesos (`pids_limit: 128`).
- **Red Docker aislada** (`estudiatest_net`) y **sin acceso** a `/var/run/docker.sock` ni a otras carpetas del Synology.
- **Protección de la aplicación**:
  - Todas las rutas `/api/*` requieren sesión autenticada (`HttpOnly`, `SameSite=Lax`, `Secure` en HTTPS).
  - Contraseñas cifradas con **PBKDF2-HMAC-SHA256 (600.000 iteraciones)** + sal aleatoria.
  - Bloqueo anti fuerza bruta (`429`) tras 6 intentos fallidos por IP.
  - **WebAuthn / Passkeys** con verificación criptográfica de usuario (`user_verification=REQUIRED`).
  - Cabeceras estrictas (`CSP`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `HSTS`).
  - Validación estricta de archivos subidos (solo `.pdf`, `.txt`, `.md` y verificación de cabecera `%PDF-`).
