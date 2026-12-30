import { api } from '../api.js';
import { closeModal, escapeHtml, formatDateShort, openModal, openResetStatsModal, showToast } from '../ui.js';
import { openImportModal } from './importModal.js';
import { openSessionConfigModal } from './sessionConfigModal.js';

export async function renderTopicDetailView(root, topicId, navigate) {
  let currentFilter = 'all';
  let currentSearch = '';
  let currentDocId = '';

  const loadAll = async () => {
    const topic = await api.getTopic(topicId);
    const [subject, settings, questions] = await Promise.all([
      api.getSubject(topic.subject_id),
      api.getSettings(),
      api.listQuestions(topicId, { search: currentSearch, filterBy: currentFilter, docId: currentDocId }),
    ]);

    const st = topic.stats;
    const pdfTests = (topic.documents || []).filter((d) => (d.questions_count || 0) > 0);

    const pdfTestsSection =
      pdfTests.length > 0
        ? `
        <div class="section-heading" style="margin-top:6px;">
          <h2>Tests por documento PDF (${pdfTests.length})</h2>
        </div>
        <div class="topics-list" style="margin-bottom:22px;">
          ${pdfTests
            .map(
              (d) => `
              <div class="topic-row ${String(currentDocId) === String(d.id) ? 'doc-row-selected' : ''}">
                <div class="topic-main" data-filter-doc="${d.id}">
                  <h3 class="topic-name" style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                    <span>📄 ${escapeHtml(d.filename)}</span>
                    <span class="badge">${d.doc_type === 'syllabus' ? 'Temario' : 'PDF Test'}</span>
                  </h3>
                  <div class="topic-meta">
                    <span><strong>${d.questions_count}</strong> preguntas</span>
                    ${
                      d.accuracy_pct !== null
                        ? `<span>Precisión: <strong>${d.accuracy_pct}%</strong></span>
                           <span title="Dominio (≥2 aciertos seguidos)">
                             <span class="progress-mini"><span style="width:${d.mastery_pct}%;"></span></span> ${d.mastery_pct}%
                           </span>`
                        : `<span>Sin practicar aún</span>`
                    }
                    ${d.failed_count > 0 ? `<span class="badge badge-danger">${d.failed_count} fallos</span>` : ''}
                    ${d.flagged_count > 0 ? `<span class="badge badge-warning">${d.flagged_count} dudosas</span>` : ''}
                  </div>
                </div>
                <div class="topic-actions">
                  <button class="btn btn-primary btn-sm" data-quiz-doc="${d.id}">Hacer test</button>
                  <button class="btn btn-secondary btn-sm" data-filter-doc="${d.id}">
                    ${String(currentDocId) === String(d.id) ? 'Viendo este PDF' : 'Ver preguntas'}
                  </button>
                  ${
                    d.failed_count > 0 || d.answered_count > 0 || d.flagged_count > 0
                      ? `<button class="btn btn-ghost btn-sm" data-reset-doc="${d.id}" title="Limpiar fallos o reiniciar progreso de este PDF">Reiniciar fallos</button>`
                      : ''
                  }
                </div>
              </div>`
            )
            .join('')}
        </div>`
        : '';

    const docFilterSelect =
      pdfTests.length > 0
        ? `
        <select class="form-control" id="q-doc-filter" style="width:auto; max-width:260px;" aria-label="Filtrar por documento PDF">
          <option value="" ${currentDocId === '' ? 'selected' : ''}>Todos los PDFs del tema (${st.questions_count})</option>
          ${pdfTests
            .map(
              (d) =>
                `<option value="${d.id}" ${String(currentDocId) === String(d.id) ? 'selected' : ''}>📄 ${escapeHtml(d.filename)} (${d.questions_count})</option>`
            )
            .join('')}
          ${
            topic.manual_questions_count > 0
              ? `<option value="manual" ${currentDocId === 'manual' ? 'selected' : ''}>Preguntas manuales / pegadas (${topic.manual_questions_count})</option>`
              : ''
          }
        </select>`
        : '';

    root.innerHTML = `
      <div class="breadcrumbs">
        <a href="#/">Asignaturas</a>
        <span>/</span>
        <a href="#/subjects/${topic.subject_id}">${escapeHtml(topic.subject_name)}</a>
        <span>/</span>
        <span>${escapeHtml(topic.name)}</span>
      </div>

      <div class="page-header">
        <div>
          <h1 class="page-title">${escapeHtml(topic.name)}</h1>
          ${topic.description ? `<p class="page-subtitle">${escapeHtml(topic.description)}</p>` : ''}
        </div>
        <div class="header-actions">
          <button class="btn btn-primary" id="btn-topic-start-test" ${st.questions_count === 0 ? 'disabled' : ''}>
            Hacer test de todo el tema
          </button>
          <button class="btn btn-secondary" id="btn-upload-test">Subir Test + Soluciones (PDF)</button>
          <button class="btn btn-soft" id="btn-upload-syllabus">Generar desde Temario (PDF)</button>
          <button class="btn btn-secondary" id="btn-add-question">+ Pregunta manual</button>
        </div>
      </div>

      <div class="stats-strip">
        <div class="stat-box">
          <div class="stat-label">Preguntas</div>
          <div class="stat-value">${st.questions_count}</div>
        </div>
        <div class="stat-box">
          <div class="stat-label">Sin ver</div>
          <div class="stat-value">${st.unseen_count}</div>
        </div>
        <div class="stat-box">
          <div class="stat-label">Fallos pendientes</div>
          <div class="stat-value ${st.failed_count > 0 ? 'danger' : 'success'}">${st.failed_count}</div>
        </div>
        <div class="stat-box">
          <div class="stat-label">Precisión</div>
          <div class="stat-value ${st.accuracy_pct !== null && st.accuracy_pct >= 70 ? 'success' : ''}">${st.accuracy_pct !== null ? `${st.accuracy_pct}%` : '—'}</div>
        </div>
        <div class="stat-box">
          <div class="stat-label">Dominadas</div>
          <div class="stat-value success">${st.mastered_count}</div>
        </div>
      </div>

      ${pdfTestsSection}

      ${
        topic.documents.length > 0
          ? `
          <details class="details-toggle" style="margin-bottom:18px;">
            <summary>Historial de archivos subidos a este tema (${topic.documents.length})</summary>
            <div style="display:flex; flex-direction:column; gap:6px; font-size:13.5px;">
              ${topic.documents
                .map(
                  (d) => `
                  <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                    <span><strong>${escapeHtml(d.filename)}</strong> <span class="badge">${d.doc_type === 'test' ? 'Test' : d.doc_type === 'solutions' ? 'Soluciones' : 'Temario'}</span></span>
                    <span style="color:var(--text-muted);">${Math.round((d.extracted_chars || 0) / 1000)}k caracteres · ${formatDateShort(d.created_at)}</span>
                  </div>`
                )
                .join('')}
            </div>
          </details>`
          : ''
      }

      <div class="section-heading" id="question-bank-heading">
        <h2>Banco de preguntas${currentDocId ? ' (filtrado por documento)' : ''}</h2>
      </div>

      <div class="toolbar">
        <div class="filter-pills" id="q-filters">
          <button class="pill-btn ${currentFilter === 'all' ? 'active' : ''}" data-filter="all">Todas (${st.questions_count})</button>
          <button class="pill-btn ${currentFilter === 'failed' ? 'active' : ''}" data-filter="failed">Falladas (${st.failed_count})</button>
          <button class="pill-btn ${currentFilter === 'flagged' ? 'active' : ''}" data-filter="flagged">Dudosas (${st.flagged_count})</button>
          <button class="pill-btn ${currentFilter === 'unseen' ? 'active' : ''}" data-filter="unseen">Sin ver (${st.unseen_count})</button>
          <button class="pill-btn ${currentFilter === 'mastered' ? 'active' : ''}" data-filter="mastered">Dominadas (${st.mastered_count})</button>
        </div>

        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          ${docFilterSelect}
          <input type="search" class="search-input" id="q-search-input" value="${escapeHtml(currentSearch)}" placeholder="Buscar en preguntas..." />
          ${
            st.answered_count > 0 || st.failed_count > 0 || st.flagged_count > 0
              ? `<button class="btn btn-ghost btn-sm" id="btn-reset-stats" title="Limpiar fallos o reiniciar progreso sin borrar preguntas">Reiniciar fallos</button>`
              : ''
          }
        </div>
      </div>

      <div id="questions-container">
        ${
          questions.length === 0
            ? `
            <div class="empty-state">
              <h3>${st.questions_count === 0 ? 'Este tema todavía no tiene preguntas' : 'No hay preguntas con este filtro'}</h3>
              <p>${
                st.questions_count === 0
                  ? 'Sube un PDF con preguntas y su PDF de soluciones aparte, genera un test a partir del temario o añade preguntas manualmente.'
                  : 'Prueba a cambiar el filtro o borrar el texto de búsqueda.'
              }</p>
              ${
                st.questions_count === 0
                  ? `<div style="display:flex; justify-content:center; gap:10px; flex-wrap:wrap;">
                      <button class="btn btn-primary" id="btn-empty-upload-test">Subir Test + Soluciones (PDF)</button>
                      <button class="btn btn-soft" id="btn-empty-upload-syl">Generar desde Temario</button>
                    </div>`
                  : ''
              }
            </div>`
            : questions
                .map(
                  (q, idx) => `
                  <article class="question-bank-item">
                    <div class="qbank-header">
                      <div class="qbank-stem">${idx + 1}. ${escapeHtml(q.question_text)}</div>
                      <div style="display:flex; align-items:center; gap:6px; flex-shrink:0; flex-wrap:wrap;">
                        ${q.source_doc_name && !currentDocId ? `<span class="badge">📄 ${escapeHtml(q.source_doc_name)}</span>` : ''}
                        ${q.is_flagged ? '<span class="badge badge-warning">🚩 Dudosa</span>' : ''}
                        ${q.last_result === 'wrong' ? '<span class="badge badge-danger">Última: Fallo</span>' : ''}
                        ${q.consecutive_correct >= 2 ? '<span class="badge badge-success">Dominada</span>' : ''}
                      </div>
                    </div>
                    <ul class="qbank-options">
                      ${q.options
                        .map(
                          (o) =>
                            `<li class="${o.key === q.correct_key ? 'is-correct' : ''}"><strong>${escapeHtml(o.key)})</strong> ${escapeHtml(o.text)}</li>`
                        )
                        .join('')}
                    </ul>
                    ${q.explanation ? `<p style="margin:8px 0 0; font-size:13px; color:var(--text-secondary);"><strong>Explicación:</strong> ${escapeHtml(q.explanation)}</p>` : ''}
                    ${q.user_note ? `<p style="margin:6px 0 0; font-size:13px; color:var(--primary);"><strong>Tu nota:</strong> ${escapeHtml(q.user_note)}</p>` : ''}
                    <div class="qbank-footer">
                      <span>Respondida: ${q.times_answered} · Aciertos: ${q.times_correct} · Fallos: ${q.times_wrong}</span>
                      <div style="display:flex; gap:6px; flex-wrap:wrap;">
                        ${
                          q.times_wrong > 0
                            ? `<button class="btn btn-ghost btn-sm" data-clear-error="${q.id}" title="Quitar de fallos pendientes">✓ Limpiar fallo</button>`
                            : ''
                        }
                        <button class="btn btn-ghost btn-sm" data-toggle-flag="${q.id}">${q.is_flagged ? 'Quitar bandera' : '🚩 Marcar'}</button>
                        <button class="btn btn-ghost btn-sm" data-edit-q="${q.id}">Editar</button>
                        <button class="btn btn-ghost btn-sm" data-delete-q="${q.id}">Eliminar</button>
                      </div>
                    </div>
                  </article>`
                )
                .join('')
        }
      </div>
    `;

    // Wire actions
    root.querySelector('#btn-topic-start-test')?.addEventListener('click', () => {
      openSessionConfigModal({
        subject,
        initialMode: 'topic',
        initialTopicIds: [topic.id],
        settings,
        onStart: (session) => navigate(`/sessions/${session.id}`),
      });
    });

    root.querySelectorAll('[data-quiz-doc]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openSessionConfigModal({
          subject,
          initialMode: 'documents',
          initialDocIds: [Number(btn.dataset.quizDoc)],
          settings,
          onStart: (session) => navigate(`/sessions/${session.id}`),
        });
      });
    });

    root.querySelectorAll('[data-filter-doc]').forEach((el) => {
      el.addEventListener('click', async () => {
        const docVal = String(el.dataset.filterDoc);
        currentDocId = currentDocId === docVal ? '' : docVal;
        await loadAll();
        document.getElementById('question-bank-heading')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });

    root.querySelectorAll('[data-reset-doc]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const doc = pdfTests.find((d) => d.id === Number(btn.dataset.resetDoc));
        if (!doc) return;
        openResetStatsModal({
          title: doc.filename,
          failedCount: doc.failed_count,
          flaggedCount: doc.flagged_count,
          onConfirm: async (mode) => {
            await api.resetDocumentStats(doc.id, mode);
            showToast(`Estadísticas de "${doc.filename}" actualizadas.`, 'success');
            loadAll();
          },
        });
      });
    });

    root.querySelector('#q-doc-filter')?.addEventListener('change', (e) => {
      currentDocId = e.target.value;
      loadAll();
    });

    const openImport = (tab) => {
      openImportModal({
        topic,
        settings,
        initialTab: tab,
        onImported: () => loadAll(),
      });
    };

    root.querySelector('#btn-upload-test')?.addEventListener('click', () => openImport('test'));
    root.querySelector('#btn-empty-upload-test')?.addEventListener('click', () => openImport('test'));
    root.querySelector('#btn-upload-syllabus')?.addEventListener('click', () => openImport('syllabus'));
    root.querySelector('#btn-empty-upload-syl')?.addEventListener('click', () => openImport('syllabus'));

    root.querySelector('#btn-add-question')?.addEventListener('click', () => {
      openQuestionEditorModal(topic.id, null, () => loadAll());
    });

    root.querySelector('#btn-reset-stats')?.addEventListener('click', () => {
      openResetStatsModal({
        title: topic.name,
        failedCount: st.failed_count,
        flaggedCount: st.flagged_count,
        onConfirm: async (mode) => {
          await api.resetTopicStats(topic.id, mode);
          const msg =
            mode === 'errors_only'
              ? 'Fallos del tema limpiados (tus preguntas y aciertos siguen intactos).'
              : mode === 'flags_only'
                ? 'Banderas de dudosas retiradas.'
                : 'Progreso del tema reiniciado a 0.';
          showToast(msg, 'success');
          loadAll();
        },
      });
    });

    root.querySelectorAll('#q-filters .pill-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        currentFilter = btn.dataset.filter;
        loadAll();
      });
    });

    const searchInput = root.querySelector('#q-search-input');
    let searchTimer = null;
    searchInput?.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        currentSearch = searchInput.value;
        loadAll();
      }, 260);
    });

    root.querySelectorAll('[data-clear-error]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api.clearQuestionError(Number(btn.dataset.clearError));
          showToast('Fallo limpiado de esta pregunta.', 'success');
          loadAll();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    root.querySelectorAll('[data-toggle-flag]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const q = questions.find((item) => item.id === Number(btn.dataset.toggleFlag));
        if (!q) return;
        await api.updateQuestion(q.id, { is_flagged: !q.is_flagged });
        loadAll();
      });
    });

    root.querySelectorAll('[data-edit-q]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const q = questions.find((item) => item.id === Number(btn.dataset.editQ));
        if (q) openQuestionEditorModal(topic.id, q, () => loadAll());
      });
    });

    root.querySelectorAll('[data-delete-q]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('¿Eliminar esta pregunta?')) return;
        await api.deleteQuestion(btn.dataset.deleteQ);
        showToast('Pregunta eliminada.', 'success');
        loadAll();
      });
    });
  };

  await loadAll();
}

function openQuestionEditorModal(topicId, existing, onSaved) {
  const isEdit = Boolean(existing);
  const opts = existing?.options || [
    { key: 'A', text: '' },
    { key: 'B', text: '' },
    { key: 'C', text: '' },
    { key: 'D', text: '' },
  ];
  const correctKey = existing?.correct_key || 'A';

  const html = `
    <div class="modal-header">
      <h2>${isEdit ? 'Editar pregunta' : 'Nueva pregunta manual'}</h2>
      <button class="icon-btn" type="button" data-close-modal aria-label="Cerrar">✕</button>
    </div>
    <form id="q-editor-form">
      <div class="form-group">
        <label for="qe-stem">Enunciado de la pregunta</label>
        <textarea class="form-control" id="qe-stem" rows="3" required>${escapeHtml(existing?.question_text || '')}</textarea>
      </div>

      <div class="form-group">
        <label>Opciones de respuesta (marca la correcta)</label>
        <div style="display:flex; flex-direction:column; gap:8px;">
          ${opts
            .map(
              (o) => `
              <div style="display:flex; align-items:center; gap:8px;">
                <input type="radio" name="qe_correct" value="${escapeHtml(o.key)}" ${o.key === correctKey ? 'checked' : ''} />
                <strong style="width:20px;">${escapeHtml(o.key)})</strong>
                <input type="text" class="form-control qe-opt-input" data-key="${escapeHtml(o.key)}" value="${escapeHtml(o.text)}" placeholder="Texto de la opción ${escapeHtml(o.key)}" ${o.key === 'A' || o.key === 'B' ? 'required' : ''} />
              </div>`
            )
            .join('')}
        </div>
      </div>

      <div class="form-group">
        <label for="qe-expl">Explicación / artículo de referencia (opcional)</label>
        <textarea class="form-control" id="qe-expl" rows="2">${escapeHtml(existing?.explanation || '')}</textarea>
      </div>

      <div class="form-group">
        <label for="qe-note">Tu nota personal o regla mnemotécnica (opcional)</label>
        <textarea class="form-control" id="qe-note" rows="2">${escapeHtml(existing?.user_note || '')}</textarea>
      </div>

      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" data-close-modal>Cancelar</button>
        <button type="submit" class="btn btn-primary">${isEdit ? 'Guardar cambios' : 'Añadir pregunta'}</button>
      </div>
    </form>
  `;

  openModal(html, {
    onOpen: (dialog) => {
      dialog.querySelector('#q-editor-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const options = Array.from(dialog.querySelectorAll('.qe-opt-input'))
          .map((inp) => ({ key: inp.dataset.key, text: inp.value.trim() }))
          .filter((o) => o.text.length > 0);

        if (options.length < 2) {
          showToast('Introduce al menos 2 opciones de respuesta.', 'error');
          return;
        }
        let chosen = dialog.querySelector('input[name="qe_correct"]:checked')?.value || options[0].key;
        if (!options.some((o) => o.key === chosen)) {
          chosen = options[0].key;
        }

        const payload = {
          question_text: dialog.querySelector('#qe-stem').value.trim(),
          options,
          correct_key: chosen,
          explanation: dialog.querySelector('#qe-expl').value.trim(),
          user_note: dialog.querySelector('#qe-note').value.trim(),
        };

        try {
          if (isEdit) {
            await api.updateQuestion(existing.id, payload);
            showToast('Pregunta actualizada.', 'success');
          } else {
            await api.createQuestion(topicId, payload);
            showToast('Pregunta añadida.', 'success');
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
