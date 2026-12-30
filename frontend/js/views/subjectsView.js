import { api } from '../api.js';
import { SUBJECT_COLORS, closeModal, escapeHtml, formatDateShort, openModal, showToast } from '../ui.js';

export async function renderSubjectsView(root, navigate) {
  const [subjects, activeSessions] = await Promise.all([
    api.listSubjects(),
    api.listSessions({ status: 'in_progress', limit: 5 }),
  ]);

  const resumeSection =
    activeSessions.length > 0
      ? `
      <section class="resume-strip" aria-label="Sesiones en curso">
        <div class="resume-strip-title">Tests en curso (puedes continuar donde lo dejaste)</div>
        ${activeSessions
          .map(
            (s) => `
            <div class="resume-row">
              <div class="resume-meta">
                <strong>${escapeHtml(s.title)}</strong>
                <span>${escapeHtml(s.subject_name)} · Pregunta ${Math.min(s.current_index + 1, s.queue_length)} de ${s.queue_length} · ✓ ${s.correct_count} · ✗ ${s.wrong_count} · ${formatDateShort(s.started_at)}</span>
              </div>
              <div style="display:flex; gap:8px;">
                <button class="btn btn-primary btn-sm" data-resume-session="${s.id}">Continuar test →</button>
                <button class="btn btn-ghost btn-sm" data-delete-session="${s.id}" title="Descartar sesión">✕</button>
              </div>
            </div>`
          )
          .join('')}
      </section>`
      : '';

  const subjectsHtml =
    subjects.length === 0
      ? `
      <div class="empty-state">
        <h3>Empieza creando tu primera asignatura</h3>
        <p>Organiza tus oposiciones o asignaturas por temas, sube tus tests en PDF con las soluciones aparte o genera preguntas automáticamente desde tu temario.</p>
        <button class="btn btn-primary btn-lg" id="btn-empty-new-subject">+ Crear primera asignatura</button>
      </div>`
      : `
      <div class="subjects-grid">
        ${subjects
          .map(
            (s) => `
            <article class="card card-interactive subject-card" data-open-subject="${s.id}">
              <div class="subject-card-top">
                <div class="subject-title-wrap">
                  <span class="subject-dot" style="background:${escapeHtml(s.color)};"></span>
                  <div>
                    <h3>${escapeHtml(s.name)}</h3>
                    ${s.description ? `<p class="subject-desc">${escapeHtml(s.description)}</p>` : ''}
                  </div>
                </div>
                ${
                  s.accuracy_pct !== null
                    ? `<span class="badge ${s.accuracy_pct >= 70 ? 'badge-success' : s.accuracy_pct >= 50 ? 'badge-warning' : 'badge-danger'}">${s.accuracy_pct}%</span>`
                    : `<span class="badge">Sin empezar</span>`
                }
              </div>

              <div class="subject-metrics">
                <span class="metric-item"><strong>${s.topics_count}</strong> ${s.topics_count === 1 ? 'tema' : 'temas'}</span>
                <span class="metric-item"><strong>${s.questions_count}</strong> preguntas</span>
                ${
                  s.failed_count > 0
                    ? `<span class="badge badge-danger">${s.failed_count} para repasar</span>`
                    : ''
                }
              </div>
            </article>`
          )
          .join('')}
      </div>`;

  root.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">Mis Asignaturas</h1>
        <p class="page-subtitle">Accede a cada asignatura y sus temas, realiza sesiones de test a tu ritmo y refuerza automáticamente las preguntas falladas.</p>
      </div>
      <div class="header-actions">
        <button class="btn btn-secondary" id="btn-import-json" type="button">Importar copia JSON</button>
        <input type="file" id="input-import-json" accept=".json" hidden />
        <button class="btn btn-primary" id="btn-new-subject" type="button">+ Nueva asignatura</button>
      </div>
    </div>

    ${resumeSection}
    ${subjectsHtml}
  `;

  const openCreateModal = () => openSubjectFormModal(null, () => renderSubjectsView(root, navigate));

  root.querySelector('#btn-new-subject')?.addEventListener('click', openCreateModal);
  root.querySelector('#btn-empty-new-subject')?.addEventListener('click', openCreateModal);

  root.querySelectorAll('[data-open-subject]').forEach((card) => {
    card.addEventListener('click', () => navigate(`/subjects/${card.dataset.openSubject}`));
  });

  root.querySelectorAll('[data-resume-session]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(`/sessions/${btn.dataset.resumeSession}`));
  });

  root.querySelectorAll('[data-delete-session]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('¿Descartar esta sesión en curso?')) return;
      await api.deleteSession(btn.dataset.deleteSession);
      renderSubjectsView(root, navigate);
    });
  });

  const jsonBtn = root.querySelector('#btn-import-json');
  const jsonInput = root.querySelector('#input-import-json');
  jsonBtn?.addEventListener('click', () => jsonInput.click());
  jsonInput?.addEventListener('change', async () => {
    const file = jsonInput.files[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const res = await api.importSubject(parsed);
      showToast(`Asignatura "${res.name}" importada (${res.imported_topics} temas, ${res.imported_questions} preguntas).`, 'success');
      renderSubjectsView(root, navigate);
    } catch (err) {
      showToast(`Error al importar JSON: ${err.message}`, 'error');
    }
  });
}

export function openSubjectFormModal(existing, onSaved) {
  let selectedColor = existing?.color || SUBJECT_COLORS[0];
  const isEdit = Boolean(existing);

  const html = `
    <div class="modal-header">
      <h2>${isEdit ? 'Editar asignatura' : 'Nueva asignatura'}</h2>
      <button class="icon-btn" type="button" data-close-modal aria-label="Cerrar">✕</button>
    </div>
    <form id="subject-form">
      <div class="form-group">
        <label for="subj-name">Nombre de la asignatura</label>
        <input type="text" class="form-control" id="subj-name" value="${escapeHtml(existing?.name || '')}" placeholder="Ej. Derecho Constitucional, Auxiliar Administrativo, Anatomía..." required autofocus />
      </div>
      <div class="form-group">
        <label for="subj-desc">Descripción o convocatoria (opcional)</label>
        <textarea class="form-control" id="subj-desc" rows="2" placeholder="Ej. Temario oficial 2026 · Bloque I">${escapeHtml(existing?.description || '')}</textarea>
      </div>
      <div class="form-group">
        <label>Color identificativo</label>
        <div class="color-swatches" id="color-swatches">
          ${SUBJECT_COLORS.map(
            (c) => `<button type="button" class="color-swatch ${c === selectedColor ? 'selected' : ''}" data-color="${c}" style="background:${c};" aria-label="Color ${c}"></button>`
          ).join('')}
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" data-close-modal>Cancelar</button>
        <button type="submit" class="btn btn-primary">${isEdit ? 'Guardar cambios' : 'Crear asignatura'}</button>
      </div>
    </form>
  `;

  openModal(html, {
    onOpen: (dialog) => {
      dialog.querySelectorAll('.color-swatch').forEach((btn) => {
        btn.addEventListener('click', () => {
          selectedColor = btn.dataset.color;
          dialog.querySelectorAll('.color-swatch').forEach((b) => b.classList.toggle('selected', b === btn));
        });
      });

      dialog.querySelector('#subject-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const payload = {
          name: dialog.querySelector('#subj-name').value.trim(),
          description: dialog.querySelector('#subj-desc').value.trim(),
          color: selectedColor,
        };
        try {
          if (isEdit) {
            await api.updateSubject(existing.id, payload);
            showToast('Asignatura actualizada.', 'success');
          } else {
            await api.createSubject(payload);
            showToast('Asignatura creada.', 'success');
          }
          closeModal();
          onSaved();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    },
  });
}
