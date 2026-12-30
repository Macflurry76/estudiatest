export const SUBJECT_COLORS = [
  '#1D4E78', // Azul académico
  '#1E774A', // Verde bosque
  '#9A4B2E', // Terracota
  '#7D5A1C', // Ocre
  '#3A5B6B', // Pizarra
  '#8C3346', // Burdeos
  '#2E6F73', // Verde azulado
  '#555248', // Grafito cálido
];

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatDuration(totalSeconds) {
  const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

export function formatDateShort(isoStr) {
  if (!isoStr) return '';
  const dt = new Date(isoStr.replace(' ', 'T') + (isoStr.includes('Z') ? '' : 'Z'));
  if (Number.isNaN(dt.getTime())) return isoStr;
  return dt.toLocaleDateString('es-ES', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.2s ease';
    setTimeout(() => el.remove(), 220);
  }, 3400);
}

export function openModal(html, { wide = false, onOpen = null } = {}) {
  const backdrop = document.getElementById('modal-backdrop');
  const dialog = document.getElementById('modal-dialog');
  dialog.className = `modal-dialog${wide ? ' modal-wide' : ''}`;
  dialog.innerHTML = html;
  backdrop.classList.remove('hidden');

  const closeBtns = dialog.querySelectorAll('[data-close-modal]');
  closeBtns.forEach((btn) => btn.addEventListener('click', closeModal));

  backdrop.onclick = (e) => {
    if (e.target === backdrop) closeModal();
  };

  if (typeof onOpen === 'function') {
    onOpen(dialog);
  }
  return dialog;
}

export function closeModal() {
  const backdrop = document.getElementById('modal-backdrop');
  const dialog = document.getElementById('modal-dialog');
  backdrop.classList.add('hidden');
  dialog.innerHTML = '';
}

export function setTheme(theme) {
  const resolved = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', resolved);
  localStorage.setItem('estudiatest_theme', resolved);
  const icon = document.getElementById('theme-icon');
  if (icon) icon.textContent = resolved === 'dark' ? '☀' : '☾';
}

export function getTheme() {
  return document.documentElement.getAttribute('data-theme') || localStorage.getItem('estudiatest_theme') || 'light';
}
