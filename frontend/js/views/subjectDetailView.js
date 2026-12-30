import { api } from '../api.js';
import { closeModal, escapeHtml, formatDateShort, openModal, openResetStatsModal, showToast } from '../ui.js';
import { openSessionConfigModal } from './sessionConfigModal.js';
import { openSubjectFormModal } from './subjectsView.js';

export async function renderSubjectDetailView(root, subjectId, navigate) {
  const [subject, settings] = await Promise.all([api.getSubject(subjectId), api.getSettings()]);
  const st = subject.stats;

  const topicsHtml =
    subject.topics.length === 0
      ? `
      <div class="empty-state">
        <h3>Aún no hay temas en ${escapeHtml(subject.name)}</h3>
        <p>Crea los temas de tu asignatura (por ejemplo, Tema 1, Tema 2...) para subir tus tests en PDF o generarlos desde el temario.</p>
        <button class="btn btn-primary" id="btn-empty-new-topic">+ Crear primer tema</button>
      </div>`
      : `
      <div class="topics-list">
        ${subject.topics
          .map(
            (t) => `
            <div class="topic-row">
              <div class="topic-main" data-open-topic="${t.id}">
                <h3 class="topic-name">${escapeHtml(t.name)}</h3>
                <div class="topic-meta">
                  <span><strong>${t.questions_count}</strong> preguntas</span>
                  ${t.documents?.length ? `<span>📄 <strong>${t.documents.length}</strong> ${t.documents.length === 1 ? 'PDF' : 'PDFs'}</span>` : ''}
                  ${
                    t.accuracy_pct !== null
                      ? `<span>Precisión: <strong>${t.accuracy_pct}%</strong></span>
                         <span title="Dominio del tema (≥2 aciertos seguidos)">
                           <span class="progress-mini"><span style="width:${t.mastery_pct}%;"></span></span> ${t.mastery_pct}%
                         </span>`
                      : `<span>Sin practicar aún</span>`
                  }
                  ${t.failed_count > 0 ? `<span class="badge badge-danger">${t.failed_count} fallos</span>` : ''}
                  ${t.flagged_count > 0 ? `<span class="badge badge-warning">${t.flagged_count} dudosas</span>` : ''}
                </div>
              </div>
              <div class="topic-actions">
                <button class="btn btn-primary btn-sm" data-quiz-topic="${t.id}" ${t.questions_count === 0 ? 'disabled title="Añade preguntas primero"' : ''}>
                  Hacer test
                </button>
                <button class="btn btn-secondary btn-sm" data-open-topic="${t.id}">
                  Abrir / Subir PDF
                </button>
                <button class="btn btn-ghost btn-sm" data-edit-topic="${t.id}" title="Editar tema">✎</button>
                <button class="btn btn-ghost btn-sm" data-delete-topic="${t.id}" title="Eliminar tema">🗑</button>
              </div>
            </div>`
          )
          .join('')}
      </div>`;

  const sessionsHtml =
    subject.sessions.length > 0
      ? `
      <div class="section-heading">
        <h2>Últimas sesiones de estudio</h2>
      </div>
      <div class="topics-list">
        ${subject.sessions
          .map(
            (s) => `
            <div class="topic-row" style="padding:12px 16px;">
              <div>
                <strong>${escapeHtml(s.title)}</strong>
                <div class="topic-meta">
                  <span class="badge ${s.status === 'completed' ? 'badge-success' : 'badge-warning'}">
                    ${s.status === 'completed' ? 'Finalizada' : 'En curso'}
                  </span>
                  <span>✓ ${s.correct_count} · ✗ ${s.wrong_count}${s.blank_count ? ` · Blanco ${s.blank_count}` : ''}</span>
                  ${s.repeated_correct_count ? `<span>↻ ${s.repeated_correct_count} recuperadas</span>` : ''}
                  <span>${formatDateShort(s.started_at)}</span>
                </div>
              </div>
              <div class="topic-actions">
                ${
                  s.status === 'in_progress'
                    ? `<button class="btn btn-primary btn-sm" data-goto-session="${s.id}">Continuar</button>`
                    : `<button class="btn btn-secondary btn-sm" data-goto-summary="${s.id}">Ver resumen</button>`
                }
                <button class="btn btn-ghost btn-sm" data-del-session="${s.id}" title="Eliminar sesión">✕</button>
              </div>
            </div>`
          )
          .join('')}
      </div>`
      : '';

  root.innerHTML = `
    <div class="breadcrumbs">
      <a href="#/">Asignaturas</a>
      <span>/</span>
      <span>${escapeHtml(subject.name)}</span>
    </div>

    <div class="page-header">
      <div>
        <div style="display:flex; align-items:center; gap:10px;">
          <span class="subject-dot" style="background:${escapeHtml(subject.color)}; margin-top:0; width:14px; height:14px;"></span>
          <h1 class="page-title">${escapeHtml(subject.name)}</h1>
        </div>
        ${subject.description ? `<p class="page-subtitle">${escapeHtml(subject.description)}</p>` : ''}
      </div>
      <div class="header-actions">
        <button class="btn btn-primary" id="btn-mixed-test" ${st.questions_count === 0 ? 'disabled' : ''}>
          Mezclar todos los temas
        </button>
        ${
          st.failed_count > 0
            ? `<button class="btn btn-warning-soft" id="btn-review-mistakes">Repasar fallos (${st.failed_count})</button>`
            : ''
        }
        <button class="btn btn-secondary" id="btn-new-topic">+ Nuevo tema</button>
        ${
          st.failed_count > 0 || st.accuracy_pct !== null || st.flagged_count > 0
            ? `<button class="btn btn-ghost btn-sm" id="btn-reset-subject-stats" title="Limpiar fallos o reiniciar progreso sin borrar preguntas">Reiniciar fallos</button>`
            : ''
        }
        <button class="btn btn-ghost btn-sm" id="btn-export-subject" title="Exportar asignatura en JSON">Exportar</button>
        <button class="btn btn-ghost btn-sm" id="btn-edit-subject" title="Editar asignatura">Editar</button>
        <button class="btn btn-ghost btn-sm" id="btn-delete-subject" title="Eliminar asignatura">Eliminar</button>
      </div>
    </div>

    <div class="stats-strip">
      <div class="stat-box">
        <div class="stat-label">Temas</div>
        <div class="stat-value">${st.topics_count}</div>
      </div>
      <div class="stat-box">
        <div class="stat-label">Preguntas totales</div>
        <div class="stat-value">${st.questions_count}</div>
      </div>
      <div class="stat-box">
        <div class="stat-label">Precisión global</div>
        <div class="stat-value ${st.accuracy_pct !== null && st.accuracy_pct >= 70 ? 'success' : ''}">${st.accuracy_pct !== null ? `${st.accuracy_pct}%` : '—'}</div>
      </div>
      <div class="stat-box">
        <div class="stat-label">Fallos pendientes</div>
        <div class="stat-value ${st.failed_count > 0 ? 'danger' : 'success'}">${st.failed_count}</div>
      </div>
    </div>

    <div class="section-heading">
      <h2>Temas de la asignatura</h2>
      ${
        st.questions_count > 0
          ? `<button class="btn btn-soft btn-sm" id="btn-custom-test">Test personalizado (elegir temas)</button>`
          : ''
      }
    </div>

    ${topicsHtml}
    ${sessionsHtml}
  `;

  const launchTest = (mode, topicIds = []) => {
    openSessionConfigModal({
      subject,
      initialMode: mode,
      initialTopicIds: topicIds,
      settings,
      onStart: (session) => navigate(`/sessions/${session.id}`),
    });
  };

  root.querySelector('#btn-mixed-test')?.addEventListener('click', () => launchTest('mixed', []));
  root.querySelector('#btn-custom-test')?.addEventListener('click', () => launchTest('custom_topics', subject.topics.map((t) => t.id)));
  root.querySelector('#btn-review-mistakes')?.addEventListener('click', () => launchTest('mistakes', []));

  root.querySelector('#btn-reset-subject-stats')?.addEventListener('click', () => {
    openResetStatsModal({
      title: subject.name,
      failedCount: st.failed_count,
      flaggedCount: st.flagged_count,
      onConfirm: async (mode) => {
        await api.resetSubjectStats(subject.id, mode);
        const msg =
          mode === 'errors_only'
            ? 'Fallos de la asignatura limpiados (tus preguntas y aciertos siguen intactos).'
            : mode === 'flags_only'
              ? 'Banderas de dudosas retiradas.'
              : 'Progreso de la asignatura reiniciado a 0.';
        showToast(msg, 'success');
        renderSubjectDetailView(root, subjectId, navigate);
      },
    });
  });

  const openNewTopic = () => openTopicFormModal(subject.id, null, () => renderSubjectDetailView(root, subjectId, navigate));
  root.querySelector('#btn-new-topic')?.addEventListener('click', openNewTopic);
  root.querySelector('#btn-empty-new-topic')?.addEventListener('click', openNewTopic);

  root.querySelector('#btn-edit-subject')?.addEventListener('click', () => {
    openSubjectFormModal(subject, () => renderSubjectDetailView(root, subjectId, navigate));
  });

  root.querySelector('#btn-export-subject')?.addEventListener('click', async () => {
    try {
      const data = await api.exportSubject(subject.id);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${subject.name.toLowerCase().replace(/[^a-z0-9]+/gi, '_')}_estudiatest.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      showToast('Copia JSON descargada.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  root.querySelector('#btn-delete-subject')?.addEventListener('click', async () => {
    if (!confirm(`¿Seguro que deseas eliminar "${subject.name}" junto con todos sus temas y preguntas?`)) return;
    await api.deleteSubject(subject.id);
    showToast('Asignatura eliminada.', 'success');
    navigate('/');
  });

  root.querySelectorAll('[data-open-topic]').forEach((el) => {
    el.addEventListener('click', () => navigate(`/topics/${el.dataset.openTopic}`));
  });

  root.querySelectorAll('[data-quiz-topic]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      launchTest('topic', [Number(btn.dataset.quizTopic)]);
    });
  });

  root.querySelectorAll('[data-edit-topic]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const topic = subject.topics.find((t) => t.id === Number(btn.dataset.editTopic));
      if (topic) openTopicFormModal(subject.id, topic, () => renderSubjectDetailView(root, subjectId, navigate));
    });
  });

  root.querySelectorAll('[data-delete-topic]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const topic = subject.topics.find((t) => t.id === Number(btn.dataset.deleteTopic));
      if (!confirm(`¿Eliminar "${topic?.name}" y todas sus preguntas?`)) return;
      await api.deleteTopic(btn.dataset.deleteTopic);
      showToast('Tema eliminado.', 'success');
      renderSubjectDetailView(root, subjectId, navigate);
    });
  });

  root.querySelectorAll('[data-goto-session]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(`/sessions/${btn.dataset.gotoSession}`));
  });
  root.querySelectorAll('[data-goto-summary]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(`/sessions/${btn.dataset.gotoSummary}/summary`));
  });
  root.querySelectorAll('[data-del-session]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api.deleteSession(btn.dataset.delSession);
      renderSubjectDetailView(root, subjectId, navigate);
    });
  });
}

export function openTopicFormModal(subjectId, existing, onSaved) {
  const isEdit = Boolean(existing);
  const html = `
    <div class="modal-header">
      <h2>${isEdit ? 'Editar tema' : 'Nuevo tema'}</h2>
      <button class="icon-btn" type="button" data-close-modal aria-label="Cerrar">✕</button>
    </div>
    <form id="topic-form">
      <div class="form-group">
        <label for="topic-name">Nombre del tema</label>
        <input type="text" class="form-control" id="topic-name" value="${escapeHtml(existing?.name || '')}" placeholder="Ej. Tema 1: La Constitución Española de 1978" required autofocus />
      </div>
      <div class="form-group">
        <label for="topic-desc">Descripción / notas del tema (opcional)</label>
        <textarea class="form-control" id="topic-desc" rows="2" placeholder="Ej. Títulos Preliminar y I">${escapeHtml(existing?.description || '')}</textarea>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" data-close-modal>Cancelar</button>
        <button type="submit" class="btn btn-primary">${isEdit ? 'Guardar cambios' : 'Crear tema'}</button>
      </div>
    </form>
  `;

  openModal(html, {
    onOpen: (dialog) => {
      dialog.querySelector('#topic-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const payload = {
          name: dialog.querySelector('#topic-name').value.trim(),
          description: dialog.querySelector('#topic-desc').value.trim(),
        };
        try {
          if (isEdit) {
            await api.updateTopic(existing.id, payload);
            showToast('Tema actualizado.', 'success');
          } else {
            await api.createTopic(subjectId, payload);
            showToast('Tema creado.', 'success');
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
