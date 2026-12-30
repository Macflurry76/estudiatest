import { api } from '../api.js';
import { closeModal, escapeHtml, openModal, showToast } from '../ui.js';

/**
 * Opens the Upload Test+Solutions / Generate from Syllabus modal with interactive preview & edit.
 */
export function openImportModal({ topic, settings = {}, initialTab = 'test', onImported }) {
  let activeTab = initialTab; // 'test' | 'syllabus'
  let previewData = null; // { questions: [], source_doc_id, warnings, notes, stats, engine }

  const aiEnabled =
    settings.ai_provider &&
    settings.ai_provider !== 'none' &&
    (settings.ai_provider === 'ollama' || settings.ai_has_api_key);

  const renderUploadStep = () => `
    <div class="modal-header">
      <h2>Importar o generar test · ${escapeHtml(topic.name)}</h2>
      <button class="icon-btn" type="button" data-close-modal aria-label="Cerrar">✕</button>
    </div>

    <div class="tabs-bar" id="import-tabs">
      <button type="button" class="tab-btn ${activeTab === 'test' ? 'active' : ''}" data-tab="test">
        Subir Test + Soluciones (PDF/TXT)
      </button>
      <button type="button" class="tab-btn ${activeTab === 'syllabus' ? 'active' : ''}" data-tab="syllabus">
        Generar desde Temario (PDF/TXT)
      </button>
    </div>

    <div id="tab-test-panel" style="display:${activeTab === 'test' ? 'block' : 'none'};">
      <form id="parse-test-form">
        <div class="form-row">
          <div class="form-group">
            <label>1. Archivo del test (preguntas)</label>
            <div class="dropzone" id="dz-test">
              <div>Arrastra tu <strong>PDF o TXT de preguntas</strong> aquí o haz clic</div>
              <div class="dropzone-file" id="dz-test-name">Ningún archivo seleccionado</div>
              <input type="file" id="input-test-file" accept=".pdf,.txt,.md" hidden />
            </div>
          </div>

          <div class="form-group">
            <label>2. Archivo de soluciones aparte (opcional)</label>
            <div class="dropzone" id="dz-sol">
              <div>Sube el <strong>PDF o TXT con las soluciones</strong> aparte</div>
              <div class="dropzone-file" id="dz-sol-name">Opcional si vienen al final del test</div>
              <input type="file" id="input-sol-file" accept=".pdf,.txt,.md" hidden />
            </div>
          </div>
        </div>

        <details class="details-toggle" style="margin-bottom:14px;">
          <summary>O pegar texto del test / soluciones manualmente</summary>
          <div class="form-group">
            <label for="paste-test-text">Texto de preguntas</label>
            <textarea class="form-control" id="paste-test-text" rows="4" placeholder="1. ¿Cuál es...?&#10;a) Opción A&#10;b) Opción B&#10;c) Opción C&#10;d) Opción D"></textarea>
          </div>
          <div class="form-group" style="margin-bottom:0;">
            <label for="paste-sol-text">Texto de soluciones (opcional)</label>
            <textarea class="form-control" id="paste-sol-text" rows="3" placeholder="1. B&#10;2. A&#10;3. D"></textarea>
          </div>
        </details>

        ${
          aiEnabled
            ? `<label class="checkbox-row" style="margin-bottom:14px;">
                <input type="checkbox" id="use-ai-parse-check" />
                <span>Usar IA (${escapeHtml(settings.ai_provider.toUpperCase())}) si el PDF tiene formato irregular o difícil de leer</span>
              </label>`
            : ''
        }

        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" data-close-modal>Cancelar</button>
          <button type="submit" class="btn btn-primary" id="btn-parse-test">Analizar preguntas y soluciones</button>
        </div>
      </form>
    </div>

    <div id="tab-syllabus-panel" style="display:${activeTab === 'syllabus' ? 'block' : 'none'};">
      <div class="alert-box ${aiEnabled ? 'success' : 'warning'}">
        ${
          aiEnabled
            ? `Motor activo: <strong>IA (${escapeHtml(settings.ai_provider.toUpperCase())}${settings.ai_model ? ' · ' + escapeHtml(settings.ai_model) : ''})</strong>. Generará preguntas de examen con distractores y explicaciones.`
            : `Motor activo: <strong>Modo Local (sin IA)</strong>. Extraerá definiciones, datos y conceptos clave del PDF sin internet. Si deseas preguntas más naturales tipo oposición, configura Gemini, OpenAI u Ollama en <a href="#/settings" data-close-modal>Ajustes</a>.`
        }
      </div>

      <form id="generate-syllabus-form">
        <div class="form-group">
          <label>Archivo del temario (PDF, TXT o Markdown)</label>
          <div class="dropzone" id="dz-syllabus">
            <div>Arrastra tu <strong>PDF del temario</strong> aquí o haz clic para seleccionarlo</div>
            <div class="dropzone-file" id="dz-syllabus-name">Ningún archivo seleccionado</div>
            <input type="file" id="input-syllabus-file" accept=".pdf,.txt,.md" hidden />
          </div>
        </div>

        <details class="details-toggle" style="margin-bottom:14px;">
          <summary>O pegar texto del temario directamente</summary>
          <textarea class="form-control" id="paste-syllabus-text" rows="5" placeholder="Pega aquí los apuntes o artículos del tema..."></textarea>
        </details>

        <div class="form-row">
          <div class="form-group">
            <label for="gen-count-input">Número de preguntas a generar</label>
            <input type="number" class="form-control" id="gen-count-input" min="1" max="100" value="20" />
          </div>
          <div class="form-group">
            <label for="gen-diff-select">Nivel de dificultad</label>
            <select class="form-control" id="gen-diff-select">
              <option value="basica">Básica (definiciones y conceptos)</option>
              <option value="media" selected>Media (universidad / formación)</option>
              <option value="alta">Alta (tipo oposición, matices y trampas)</option>
            </select>
          </div>
        </div>

        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" data-close-modal>Cancelar</button>
          <button type="submit" class="btn btn-primary" id="btn-gen-syllabus">Generar test desde temario</button>
        </div>
      </form>
    </div>
  `;

  const renderPreviewStep = () => {
    const qs = previewData.questions || [];
    const matched = qs.filter((q) => q.has_verified_solution).length;
    const missing = qs.length - matched;

    return `
      <div class="modal-header">
        <h2>Revisar preguntas antes de guardar (${qs.length})</h2>
        <button class="icon-btn" type="button" data-close-modal aria-label="Cerrar">✕</button>
      </div>

      <div style="display:flex; flex-wrap:wrap; gap:8px; margin-bottom:12px;">
        <span class="badge badge-primary">Detectadas: ${qs.length}</span>
        <span class="badge badge-success">Con solución: ${matched}</span>
        ${missing > 0 ? `<span class="badge badge-warning">Sin solución verificada: ${missing}</span>` : ''}
      </div>

      ${(previewData.warnings || [])
        .map((w) => `<div class="alert-box warning">${escapeHtml(w)}</div>`)
        .join('')}
      ${(previewData.notes || [])
        .map((n) => `<div class="alert-box">${escapeHtml(n)}</div>`)
        .join('')}

      ${
        qs.length === 0
          ? `<div class="empty-state" style="padding:28px;">
              <h3>No se encontraron preguntas válidas</h3>
              <p>Prueba a revisar el formato del PDF o activar la interpretación con IA en Ajustes.</p>
            </div>`
          : `<div class="preview-list" id="preview-questions-list">
              ${qs
                .map(
                  (q, idx) => `
                  <div class="preview-item ${q.has_verified_solution ? '' : 'missing-sol'}" data-idx="${idx}">
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px;">
                      <strong>Pregunta #${idx + 1}${q.has_verified_solution ? '' : ' · ⚠ Revisa la solución'}</strong>
                      <div style="display:flex; align-items:center; gap:8px;">
                        <label style="font-size:12.5px; display:flex; align-items:center; gap:5px; margin:0;">
                          Correcta:
                          <select class="form-control preview-correct" data-idx="${idx}" style="width:auto; padding:3px 8px;">
                            ${q.options
                              .map(
                                (o) =>
                                  `<option value="${escapeHtml(o.key)}" ${q.correct_key === o.key ? 'selected' : ''}>${escapeHtml(o.key)}</option>`
                              )
                              .join('')}
                          </select>
                        </label>
                        <button type="button" class="btn btn-danger-soft btn-sm preview-remove" data-idx="${idx}">Quitar</button>
                      </div>
                    </div>
                    <textarea class="form-control preview-stem" data-idx="${idx}" rows="2" style="margin-bottom:8px;">${escapeHtml(q.question_text)}</textarea>
                    <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap:6px; margin-bottom:8px;">
                      ${q.options
                        .map(
                          (o, oi) => `
                          <div style="display:flex; align-items:center; gap:6px;">
                            <span class="badge ${q.correct_key === o.key ? 'badge-success' : ''}">${escapeHtml(o.key)}</span>
                            <input type="text" class="form-control preview-opt" data-idx="${idx}" data-oi="${oi}" value="${escapeHtml(o.text)}" style="padding:5px 8px; font-size:13px;" />
                          </div>`
                        )
                        .join('')}
                    </div>
                    <input type="text" class="form-control preview-expl" data-idx="${idx}" value="${escapeHtml(q.explanation || '')}" placeholder="Explicación o referencia (opcional)" style="padding:5px 8px; font-size:12.5px;" />
                  </div>`
                )
                .join('')}
            </div>`
      }

      <div class="modal-footer" style="justify-content:space-between;">
        <button type="button" class="btn btn-secondary" id="btn-back-upload">← Volver atrás</button>
        <div style="display:flex; align-items:center; gap:10px;">
          <label style="font-size:13px; display:flex; align-items:center; gap:6px; cursor:pointer;">
            <input type="checkbox" id="skip-duplicates-check" checked />
            Omitir duplicadas
          </label>
          <button type="button" class="btn btn-primary" id="btn-commit-import" ${qs.length === 0 ? 'disabled' : ''}>
            Guardar ${qs.length} preguntas en el tema
          </button>
        </div>
      </div>
    `;
  };

  const bindDropzone = (dialog, dzId, inputId, labelId) => {
    const dz = dialog.querySelector(`#${dzId}`);
    const input = dialog.querySelector(`#${inputId}`);
    const label = dialog.querySelector(`#${labelId}`);
    if (!dz || !input) return;

    const updateLabel = () => {
      if (input.files && input.files[0]) {
        label.textContent = `✓ ${input.files[0].name} (${Math.max(1, Math.round(input.files[0].size / 1024))} KB)`;
      }
    };
    dz.addEventListener('click', () => input.click());
    input.addEventListener('change', updateLabel);
    dz.addEventListener('dragover', (e) => {
      e.preventDefault();
      dz.classList.add('dragover');
    });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('dragover');
      if (e.dataTransfer.files && e.dataTransfer.files[0]) {
        input.files = e.dataTransfer.files;
        updateLabel();
      }
    });
  };

  const showUploadDialog = () => {
    openModal(renderUploadStep(), {
      wide: true,
      onOpen: (dialog) => {
        const tabs = dialog.querySelectorAll('#import-tabs .tab-btn');
        const testPanel = dialog.querySelector('#tab-test-panel');
        const sylPanel = dialog.querySelector('#tab-syllabus-panel');
        tabs.forEach((btn) => {
          btn.addEventListener('click', () => {
            activeTab = btn.dataset.tab;
            tabs.forEach((b) => b.classList.toggle('active', b === btn));
            testPanel.style.display = activeTab === 'test' ? 'block' : 'none';
            sylPanel.style.display = activeTab === 'syllabus' ? 'block' : 'none';
          });
        });

        bindDropzone(dialog, 'dz-test', 'input-test-file', 'dz-test-name');
        bindDropzone(dialog, 'dz-sol', 'input-sol-file', 'dz-sol-name');
        bindDropzone(dialog, 'dz-syllabus', 'input-syllabus-file', 'dz-syllabus-name');

        // Form 1: Parse test + solutions
        dialog.querySelector('#parse-test-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          const btn = dialog.querySelector('#btn-parse-test');
          const testFile = dialog.querySelector('#input-test-file').files[0];
          const solFile = dialog.querySelector('#input-sol-file').files[0];
          const testText = dialog.querySelector('#paste-test-text').value.trim();
          const solText = dialog.querySelector('#paste-sol-text').value.trim();
          const useAi = dialog.querySelector('#use-ai-parse-check')?.checked || false;

          if (!testFile && !testText) {
            showToast('Sube un PDF/TXT del test o pega las preguntas.', 'error');
            return;
          }

          btn.disabled = true;
          btn.textContent = useAi ? 'Analizando con IA...' : 'Analizando archivos...';
          const fd = new FormData();
          fd.append('topic_id', String(topic.id));
          if (testFile) fd.append('test_file', testFile);
          if (solFile) fd.append('solutions_file', solFile);
          if (testText) fd.append('test_text', testText);
          if (solText) fd.append('solutions_text', solText);
          fd.append('use_ai', useAi ? 'true' : 'false');

          try {
            previewData = await api.parseTestFiles(fd);
            showPreviewDialog();
          } catch (err) {
            showToast(err.message, 'error');
            btn.disabled = false;
            btn.textContent = 'Analizar preguntas y soluciones';
          }
        });

        // Form 2: Generate from syllabus
        dialog.querySelector('#generate-syllabus-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          const btn = dialog.querySelector('#btn-gen-syllabus');
          const sylFile = dialog.querySelector('#input-syllabus-file').files[0];
          const sylText = dialog.querySelector('#paste-syllabus-text').value.trim();
          const numQ = Number(dialog.querySelector('#gen-count-input').value) || 20;
          const diff = dialog.querySelector('#gen-diff-select').value;

          if (!sylFile && !sylText) {
            showToast('Sube un archivo del temario o pega el contenido.', 'error');
            return;
          }

          btn.disabled = true;
          btn.textContent = aiEnabled ? 'Generando preguntas con IA (puede tardar unos segundos)...' : 'Generando preguntas...';
          const fd = new FormData();
          fd.append('topic_id', String(topic.id));
          if (sylFile) fd.append('syllabus_file', sylFile);
          if (sylText) fd.append('syllabus_text', sylText);
          fd.append('num_questions', String(numQ));
          fd.append('difficulty', diff);

          try {
            previewData = await api.generateFromSyllabus(fd);
            showPreviewDialog();
          } catch (err) {
            showToast(err.message, 'error');
            btn.disabled = false;
            btn.textContent = 'Generar test desde temario';
          }
        });
      },
    });
  };

  const showPreviewDialog = () => {
    openModal(renderPreviewStep(), {
      wide: true,
      onOpen: (dialog) => {
        dialog.querySelector('#btn-back-upload').addEventListener('click', showUploadDialog);

        dialog.querySelectorAll('.preview-stem').forEach((el) => {
          el.addEventListener('input', () => {
            previewData.questions[Number(el.dataset.idx)].question_text = el.value;
          });
        });
        dialog.querySelectorAll('.preview-opt').forEach((el) => {
          el.addEventListener('input', () => {
            previewData.questions[Number(el.dataset.idx)].options[Number(el.dataset.oi)].text = el.value;
          });
        });
        dialog.querySelectorAll('.preview-expl').forEach((el) => {
          el.addEventListener('input', () => {
            previewData.questions[Number(el.dataset.idx)].explanation = el.value;
          });
        });
        dialog.querySelectorAll('.preview-correct').forEach((el) => {
          el.addEventListener('change', () => {
            const idx = Number(el.dataset.idx);
            previewData.questions[idx].correct_key = el.value;
            previewData.questions[idx].has_verified_solution = true;
            showPreviewDialog();
          });
        });
        dialog.querySelectorAll('.preview-remove').forEach((el) => {
          el.addEventListener('click', () => {
            previewData.questions.splice(Number(el.dataset.idx), 1);
            showPreviewDialog();
          });
        });

        dialog.querySelector('#btn-commit-import').addEventListener('click', async () => {
          const btn = dialog.querySelector('#btn-commit-import');
          btn.disabled = true;
          btn.textContent = 'Guardando...';
          const skipDup = dialog.querySelector('#skip-duplicates-check').checked;

          try {
            const res = await api.commitImport({
              topic_id: topic.id,
              source_doc_id: previewData.source_doc_id || null,
              skip_duplicates: skipDup,
              questions: previewData.questions.map((q) => ({
                question_text: q.question_text,
                options: q.options,
                correct_key: q.correct_key,
                explanation: q.explanation || '',
              })),
            });
            closeModal();
            showToast(
              `Importadas ${res.inserted} preguntas${res.skipped ? ` (${res.skipped} omitidas/duplicadas)` : ''}.`,
              'success'
            );
            onImported(res);
          } catch (err) {
            showToast(err.message, 'error');
            btn.disabled = false;
            btn.textContent = `Guardar ${previewData.questions.length} preguntas en el tema`;
          }
        });
      },
    });
  };

  showUploadDialog();
}
