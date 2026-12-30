import { api } from '../api.js';
import { closeModal, escapeHtml, openModal, showToast } from '../ui.js';

/**
 * Opens the interactive Test Configurator modal.
 * @param {object} opts
 * @param {object} opts.subject - Subject object with id, name, topics[] (each topic has documents[])
 * @param {string} opts.initialMode - 'topic' | 'mixed' | 'documents' | 'mistakes' | 'flagged' | 'unseen' | 'custom_topics'
 * @param {number[]} opts.initialTopicIds - preselected topic ids
 * @param {number[]} opts.initialDocIds - preselected PDF document ids
 * @param {object} opts.settings - global default study settings
 * @param {function} opts.onStart - callback(session)
 */
export function openSessionConfigModal({
  subject,
  initialMode = 'topic',
  initialTopicIds = [],
  initialDocIds = [],
  settings = {},
  onStart,
}) {
  const topics = subject.topics || [];
  const allTopicIds = topics.map((t) => t.id);

  // Flatten all PDF documents with questions across the subject's topics
  const allDocs = [];
  topics.forEach((t) => {
    (t.documents || []).forEach((d) => {
      if ((d.questions_count || 0) > 0) {
        allDocs.push({ ...d, topic_name: t.name });
      }
    });
  });

  let scope = 'single';
  if (initialDocIds.length > 0 || initialMode === 'documents') {
    scope = 'documents';
  } else if (initialMode === 'mixed') {
    scope = 'mixed';
  } else if (initialTopicIds.length === 1) {
    scope = 'single';
  } else if (initialTopicIds.length > 1) {
    scope = 'custom';
  } else if (topics.length > 0) {
    scope = 'mixed';
  }

  let selectedTopicIds = initialTopicIds.length > 0 ? [...initialTopicIds] : [...allTopicIds];
  let selectedDocIds = initialDocIds.length > 0
    ? [...initialDocIds]
    : (allDocs.length > 0 ? [allDocs[0].id] : []);
  let filterMode = ['mistakes', 'flagged', 'unseen'].includes(initialMode) ? initialMode : 'all';

  const getAvailableCount = () => {
    if (scope === 'documents') {
      const picked = allDocs.filter((d) => selectedDocIds.includes(d.id));
      if (filterMode === 'mistakes') return picked.reduce((acc, d) => acc + (d.failed_count || 0), 0);
      if (filterMode === 'flagged') return picked.reduce((acc, d) => acc + (d.flagged_count || 0), 0);
      if (filterMode === 'unseen') return picked.reduce((acc, d) => acc + (d.unseen_count || 0), 0);
      return picked.reduce((acc, d) => acc + (d.questions_count || 0), 0);
    }

    const activeIds = scope === 'mixed' ? allTopicIds : selectedTopicIds;
    const filteredTopics = topics.filter((t) => activeIds.includes(t.id));
    if (filterMode === 'mistakes') return filteredTopics.reduce((acc, t) => acc + (t.failed_count || 0), 0);
    if (filterMode === 'flagged') return filteredTopics.reduce((acc, t) => acc + (t.flagged_count || 0), 0);
    if (filterMode === 'unseen') return filteredTopics.reduce((acc, t) => acc + (t.unseen_count || 0), 0);
    return filteredTopics.reduce((acc, t) => acc + (t.questions_count || 0), 0);
  };

  const initialAvailable = getAvailableCount();
  const defaultCount = initialAvailable > 0 ? Math.min(25, initialAvailable) : 25;

  const docsPickerHtml =
    allDocs.length === 0
      ? `<div class="alert-box" style="margin-bottom:0;">
          Todavía no hay archivos PDF con preguntas importadas en esta asignatura. Sube un test en PDF dentro de cualquier tema para poder hacer tests separados por PDF.
        </div>`
      : `<div class="topic-checkbox-grid">
          ${allDocs
            .map(
              (d) => `
              <label class="checkbox-row">
                <input type="checkbox" name="custom_doc_id" value="${d.id}" ${selectedDocIds.includes(d.id) ? 'checked' : ''} />
                <span>
                  <strong>📄 ${escapeHtml(d.filename)}</strong><br />
                  <small style="color:var(--text-muted);">${escapeHtml(d.topic_name)} · ${d.questions_count} preg.${d.failed_count ? ` · ${d.failed_count} fallos` : ''}</small>
                </span>
              </label>`
            )
            .join('')}
        </div>`;

  const html = `
    <div class="modal-header">
      <h2>Configurar sesión de test</h2>
      <button class="icon-btn" type="button" data-close-modal aria-label="Cerrar">✕</button>
    </div>
    <form id="session-config-form">
      <div class="form-group">
        <label>Asignatura</label>
        <div style="font-weight:600; color: var(--primary);">${escapeHtml(subject.name)}</div>
      </div>

      <div class="form-group">
        <label>Qué quieres practicar</label>
        <div class="tabs-bar" id="scope-tabs">
          <button type="button" class="tab-btn ${scope === 'single' ? 'active' : ''}" data-scope="single">Un tema</button>
          <button type="button" class="tab-btn ${scope === 'custom' ? 'active' : ''}" data-scope="custom">Varios temas</button>
          <button type="button" class="tab-btn ${scope === 'documents' ? 'active' : ''}" data-scope="documents">Por PDF</button>
          <button type="button" class="tab-btn ${scope === 'mixed' ? 'active' : ''}" data-scope="mixed">Mezclar todos</button>
        </div>

        <div id="scope-single-wrap" style="display:${scope === 'single' ? 'block' : 'none'};">
          <select class="form-control" id="single-topic-select">
            ${topics
              .map(
                (t) =>
                  `<option value="${t.id}" ${selectedTopicIds[0] === t.id ? 'selected' : ''}>${escapeHtml(t.name)} (${t.questions_count} preg.)</option>`
              )
              .join('')}
          </select>
        </div>

        <div id="scope-custom-wrap" style="display:${scope === 'custom' ? 'block' : 'none'};">
          <div class="topic-checkbox-grid">
            ${topics
              .map(
                (t) => `
                <label class="checkbox-row">
                  <input type="checkbox" name="custom_topic_id" value="${t.id}" ${selectedTopicIds.includes(t.id) ? 'checked' : ''} />
                  <span><strong>${escapeHtml(t.name)}</strong><br><small style="color:var(--text-muted);">${t.questions_count} preg. · ${t.failed_count || 0} fallos</small></span>
                </label>`
              )
              .join('')}
          </div>
        </div>

        <div id="scope-documents-wrap" style="display:${scope === 'documents' ? 'block' : 'none'};">
          ${docsPickerHtml}
        </div>

        <div id="scope-mixed-wrap" style="display:${scope === 'mixed' ? 'block' : 'none'};">
          <div class="alert-box" style="margin-bottom:0;">
            Se mezclarán preguntas de los <strong>${topics.length} temas</strong> de ${escapeHtml(subject.name)}.
          </div>
        </div>
      </div>

      <div class="form-row">
        <div class="form-group">
          <label for="filter-mode-select">Selección de preguntas</label>
          <select class="form-control" id="filter-mode-select">
            <option value="all" ${filterMode === 'all' ? 'selected' : ''}>Todas las preguntas</option>
            <option value="mistakes" ${filterMode === 'mistakes' ? 'selected' : ''}>Solo falladas pendientes</option>
            <option value="unseen" ${filterMode === 'unseen' ? 'selected' : ''}>Solo nunca vistas</option>
            <option value="flagged" ${filterMode === 'flagged' ? 'selected' : ''}>Solo marcadas como dudosas</option>
          </select>
        </div>

        <div class="form-group">
          <label for="strategy-select">Orden / prioridad</label>
          <select class="form-control" id="strategy-select">
            <option value="smart">Inteligente (prioriza fallos y nuevas)</option>
            <option value="random">Aleatorio puro</option>
            <option value="mistakes_first">Más falladas primero</option>
            <option value="unseen_first">Sin ver primero</option>
            <option value="sequential">Orden original del banco</option>
          </select>
        </div>
      </div>

      <div class="form-group">
        <label for="question-count-input">
          Número de preguntas para esta sesión
          <span class="badge badge-primary" id="available-count-badge" style="margin-left:8px;">Disponibles: ${initialAvailable}</span>
        </label>
        <div class="count-presets" id="count-presets">
          <button type="button" class="count-chip" data-count="10">10</button>
          <button type="button" class="count-chip" data-count="25">25</button>
          <button type="button" class="count-chip" data-count="50">50</button>
          <button type="button" class="count-chip" data-count="100">100</button>
          <button type="button" class="count-chip" data-count="all">Todas</button>
        </div>
        <div style="display:flex; align-items:center; gap:12px;">
          <input type="number" class="form-control" id="question-count-input" min="1" max="2000" value="${defaultCount}" style="max-width:160px;" required />
          <span class="form-hint" id="cycle-hint" style="margin:0;"></span>
        </div>
        <label class="checkbox-row" id="allow-cycle-row" style="margin-top:8px; display:none;">
          <input type="checkbox" id="allow-cycle-check" />
          <span>El número pedido supera las disponibles: repetir preguntas del banco hasta completar el total pedido</span>
        </label>
      </div>

      <div class="form-group">
        <label>Reincidencia en fallos (Estudio activo)</label>
        <label class="checkbox-row" style="margin-bottom:8px;">
          <input type="checkbox" id="repeat-wrong-check" ${settings.default_repeat_wrong !== false ? 'checked' : ''} />
          <span>
            <strong>Volver a preguntar los fallos más tarde en este test</strong><br />
            <small style="color:var(--text-muted);">Al fallar, te muestra la correcta y vuelve a sacar la pregunta más adelante avisando que es repetida.</small>
          </span>
        </label>
        <div class="form-row" id="repeat-options-row">
          <div class="form-group" style="margin-bottom:0;">
            <label for="repeat-delay-select">Repetir tras cuántas preguntas</label>
            <select class="form-control" id="repeat-delay-select">
              <option value="2" ${Number(settings.default_repeat_delay) === 2 ? 'selected' : ''}>2 preguntas</option>
              <option value="3" ${!settings.default_repeat_delay || Number(settings.default_repeat_delay) === 3 ? 'selected' : ''}>3 preguntas (recomendado)</option>
              <option value="5" ${Number(settings.default_repeat_delay) === 5 ? 'selected' : ''}>5 preguntas</option>
              <option value="8" ${Number(settings.default_repeat_delay) === 8 ? 'selected' : ''}>8 preguntas</option>
            </select>
          </div>
          <div class="form-group" style="margin-bottom:0; display:flex; align-items:flex-end;">
            <label class="checkbox-row" style="width:100%;">
              <input type="checkbox" id="repeat-until-correct-check" ${settings.default_repeat_until_correct !== false ? 'checked' : ''} />
              <span>Reincidir hasta acertarla</span>
            </label>
          </div>
        </div>
      </div>

      <details class="details-toggle">
        <summary>Opciones avanzadas de examen (penalización, barajar respuestas, temporizador)</summary>
        <div class="form-row">
          <div class="form-group">
            <label for="penalty-select">Penalización por fallo</label>
            <select class="form-control" id="penalty-select">
              <option value="0" ${Number(settings.default_penalty || 0) === 0 ? 'selected' : ''}>Sin penalización</option>
              <option value="0.25" ${Number(settings.default_penalty) === 0.25 ? 'selected' : ''}>-0,25 (4 fallos restan 1)</option>
              <option value="0.33" ${Number(settings.default_penalty) === 0.33 ? 'selected' : ''}>-0,33 (3 fallos restan 1)</option>
              <option value="0.5" ${Number(settings.default_penalty) === 0.5 ? 'selected' : ''}>-0,50 (2 fallos restan 1)</option>
            </select>
          </div>
          <div class="form-group">
            <label for="timer-minutes-input">Cuenta atrás (minutos, 0 = cronómetro libre)</label>
            <input type="number" class="form-control" id="timer-minutes-input" min="0" max="600" value="0" />
          </div>
        </div>
        <div style="display:flex; flex-direction:column; gap:8px;">
          <label class="checkbox-row">
            <input type="checkbox" id="shuffle-options-check" ${settings.default_shuffle_options ? 'checked' : ''} />
            <span>Barajar orden de las opciones (A, B, C, D) para no memorizar por posición</span>
          </label>
          <label class="checkbox-row">
            <input type="checkbox" id="exam-mode-check" />
            <span>Modo simulacro de examen (oculta la corrección hasta terminar el test; desactiva la repetición en vivo)</span>
          </label>
        </div>
      </details>

      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" data-close-modal>Cancelar</button>
        <button type="submit" class="btn btn-primary btn-lg" id="btn-start-session">Comenzar test</button>
      </div>
    </form>
  `;

  openModal(html, {
    onOpen: (dialog) => {
      const scopeTabs = dialog.querySelectorAll('#scope-tabs .tab-btn');
      const singleWrap = dialog.querySelector('#scope-single-wrap');
      const customWrap = dialog.querySelector('#scope-custom-wrap');
      const docsWrap = dialog.querySelector('#scope-documents-wrap');
      const mixedWrap = dialog.querySelector('#scope-mixed-wrap');
      const singleSelect = dialog.querySelector('#single-topic-select');
      const customChecks = dialog.querySelectorAll('input[name="custom_topic_id"]');
      const docChecks = dialog.querySelectorAll('input[name="custom_doc_id"]');
      const filterSelect = dialog.querySelector('#filter-mode-select');
      const countInput = dialog.querySelector('#question-count-input');
      const availBadge = dialog.querySelector('#available-count-badge');
      const allowCycleRow = dialog.querySelector('#allow-cycle-row');
      const allowCycleCheck = dialog.querySelector('#allow-cycle-check');
      const cycleHint = dialog.querySelector('#cycle-hint');
      const repeatCheck = dialog.querySelector('#repeat-wrong-check');
      const repeatRow = dialog.querySelector('#repeat-options-row');
      const examCheck = dialog.querySelector('#exam-mode-check');
      const startBtn = dialog.querySelector('#btn-start-session');

      const refreshAvailability = () => {
        if (scope === 'single') {
          selectedTopicIds = singleSelect.value ? [Number(singleSelect.value)] : [];
        } else if (scope === 'custom') {
          selectedTopicIds = Array.from(customChecks)
            .filter((c) => c.checked)
            .map((c) => Number(c.value));
        } else if (scope === 'documents') {
          selectedDocIds = Array.from(docChecks)
            .filter((c) => c.checked)
            .map((c) => Number(c.value));
        } else {
          selectedTopicIds = [...allTopicIds];
        }
        filterMode = filterSelect.value;
        const avail = getAvailableCount();
        availBadge.textContent = `Disponibles: ${avail}`;
        availBadge.className = `badge ${avail > 0 ? 'badge-primary' : 'badge-danger'}`;
        startBtn.disabled = avail === 0;

        const requested = Number(countInput.value) || 0;
        if (avail > 0 && requested > avail) {
          allowCycleRow.style.display = 'flex';
          cycleHint.textContent = allowCycleCheck.checked
            ? `Se completarán ${requested} preguntas ciclando el banco.`
            : `Se harán las ${avail} disponibles.`;
        } else {
          allowCycleRow.style.display = 'none';
          cycleHint.textContent = avail === 0 ? 'No hay preguntas que coincidan con este filtro.' : '';
        }
      };

      scopeTabs.forEach((btn) => {
        btn.addEventListener('click', () => {
          scope = btn.dataset.scope;
          scopeTabs.forEach((b) => b.classList.toggle('active', b === btn));
          singleWrap.style.display = scope === 'single' ? 'block' : 'none';
          customWrap.style.display = scope === 'custom' ? 'block' : 'none';
          docsWrap.style.display = scope === 'documents' ? 'block' : 'none';
          mixedWrap.style.display = scope === 'mixed' ? 'block' : 'none';
          refreshAvailability();
        });
      });

      singleSelect.addEventListener('change', refreshAvailability);
      customChecks.forEach((c) => c.addEventListener('change', refreshAvailability));
      docChecks.forEach((c) => c.addEventListener('change', refreshAvailability));
      filterSelect.addEventListener('change', refreshAvailability);
      countInput.addEventListener('input', refreshAvailability);
      allowCycleCheck.addEventListener('change', refreshAvailability);

      dialog.querySelectorAll('#count-presets .count-chip').forEach((chip) => {
        chip.addEventListener('click', () => {
          const val = chip.dataset.count;
          const avail = getAvailableCount();
          countInput.value = val === 'all' ? Math.max(1, avail) : Number(val);
          dialog.querySelectorAll('#count-presets .count-chip').forEach((c) => c.classList.remove('active'));
          chip.classList.add('active');
          refreshAvailability();
        });
      });

      const syncRepeatToggle = () => {
        const disabled = examCheck.checked || !repeatCheck.checked;
        repeatRow.style.opacity = disabled ? '0.45' : '1';
      };
      repeatCheck.addEventListener('change', syncRepeatToggle);
      examCheck.addEventListener('change', syncRepeatToggle);

      refreshAvailability();
      syncRepeatToggle();

      dialog.querySelector('#session-config-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const avail = getAvailableCount();
        if (avail === 0) {
          showToast('No hay preguntas disponibles para esta selección.', 'error');
          return;
        }
        startBtn.disabled = true;
        startBtn.textContent = 'Preparando test...';

        let apiMode =
          scope === 'mixed'
            ? 'mixed'
            : scope === 'documents'
              ? 'documents'
              : scope === 'single'
                ? 'topic'
                : 'custom_topics';
        if (filterMode !== 'all') apiMode = filterMode;

        const chosenDocIds = scope === 'documents' ? selectedDocIds : [];
        const chosenTopicIds =
          scope === 'mixed' || scope === 'documents' ? [] : selectedTopicIds;

        const payload = {
          subject_id: subject.id,
          mode: apiMode,
          topic_ids: chosenTopicIds,
          doc_ids: chosenDocIds,
          question_count: Math.max(1, Number(countInput.value) || 25),
          selection_strategy: dialog.querySelector('#strategy-select').value,
          repeat_wrong: repeatCheck.checked && !examCheck.checked,
          repeat_delay: Number(dialog.querySelector('#repeat-delay-select').value) || 3,
          repeat_until_correct: dialog.querySelector('#repeat-until-correct-check').checked,
          penalty: Number(dialog.querySelector('#penalty-select').value) || 0,
          shuffle_options: dialog.querySelector('#shuffle-options-check').checked,
          exam_mode: examCheck.checked,
          timer_minutes: Number(dialog.querySelector('#timer-minutes-input').value) || 0,
          allow_cycle_if_fewer: allowCycleCheck.checked,
        };

        try {
          const session = await api.createSession(payload);
          closeModal();
          onStart(session);
        } catch (err) {
          showToast(err.message, 'error');
          startBtn.disabled = false;
          startBtn.textContent = 'Comenzar test';
        }
      });
    },
  });
}
