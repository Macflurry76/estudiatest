import { api } from '../api.js';
import { escapeHtml, formatDuration, showToast } from '../ui.js';

/**
 * Renders the active study quiz view. Returns a cleanup function for timers & keyboard listeners.
 */
export async function renderQuizView(root, sessionId, navigate) {
  let session = await api.getSession(sessionId);
  if (session.status === 'completed' || !session.current_question) {
    navigate(`/sessions/${sessionId}/summary`);
    return () => {};
  }

  let elapsedSeconds = session.elapsed_seconds || 0;
  let lastFeedback = null; // null while waiting for answer; populated after answering in instant mode
  let submitting = false;
  let noteOpen = false;

  const timerLimitSec = (session.config?.timer_minutes || 0) * 60;
  const timerInterval = setInterval(async () => {
    elapsedSeconds += 1;
    const timerEl = document.getElementById('quiz-timer-display');
    if (timerEl) {
      if (timerLimitSec > 0) {
        const left = Math.max(0, timerLimitSec - elapsedSeconds);
        timerEl.textContent = `⏱ ${formatDuration(left)}`;
        if (left <= 60) timerEl.classList.add('badge-danger');
        if (left === 0) {
          clearInterval(timerInterval);
          showToast('Se ha agotado el tiempo del examen.', 'info');
          await api.finishSession(sessionId, { elapsed_seconds: elapsedSeconds });
          navigate(`/sessions/${sessionId}/summary`);
        }
      } else {
        timerEl.textContent = `⏱ ${formatDuration(elapsedSeconds)}`;
      }
    }
  }, 1000);

  const loadNextQuestion = async () => {
    lastFeedback = null;
    noteOpen = false;
    session = await api.getSession(sessionId);
    if (session.status === 'completed' || !session.current_question) {
      cleanup();
      navigate(`/sessions/${sessionId}/summary`);
      return;
    }
    render();
  };

  const handleSelectOption = async (canonicalKey) => {
    if (submitting || lastFeedback) return;
    submitting = true;
    try {
      const res = await api.submitAnswer(sessionId, {
        selected_key: canonicalKey,
        elapsed_seconds: elapsedSeconds,
      });

      // In exam mode (no immediate correction), go straight to the next question
      if (session.config?.exam_mode) {
        submitting = false;
        if (res.session_completed) {
          cleanup();
          navigate(`/sessions/${sessionId}/summary`);
        } else {
          await loadNextQuestion();
        }
        return;
      }

      lastFeedback = res;
      session.correct_count = res.stats.correct_count;
      session.wrong_count = res.stats.wrong_count;
      session.blank_count = res.stats.blank_count;
      session.repeated_correct_count = res.stats.repeated_correct_count;
      session.queue_length = res.queue_length;
      submitting = false;
      render();
    } catch (err) {
      submitting = false;
      showToast(err.message, 'error');
    }
  };

  const onKeyDown = (e) => {
    // Ignore shortcuts when typing in note textarea or modal open
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'textarea' || tag === 'input' || tag === 'select') return;
    if (!document.getElementById('modal-backdrop')?.classList.contains('hidden')) return;

    const q = session.current_question;
    if (!q) return;

    if (!lastFeedback) {
      const key = e.key.toUpperCase();
      let idx = -1;
      if (['1', '2', '3', '4', '5', '6'].includes(key)) idx = Number(key) - 1;
      else if (['A', 'B', 'C', 'D', 'E', 'F'].includes(key)) idx = key.charCodeAt(0) - 65;

      if (idx >= 0 && idx < q.options.length) {
        e.preventDefault();
        handleSelectOption(q.options[idx].key);
        return;
      }
      if (key === 'F') {
        e.preventDefault();
        document.getElementById('btn-flag-question')?.click();
      }
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (lastFeedback.session_completed) {
        cleanup();
        navigate(`/sessions/${sessionId}/summary`);
      } else {
        loadNextQuestion();
      }
    }
  };

  window.addEventListener('keydown', onKeyDown);

  const cleanup = () => {
    clearInterval(timerInterval);
    window.removeEventListener('keydown', onKeyDown);
  };

  const render = () => {
    const q = session.current_question;
    if (!q) return;

    const currentNumber = session.current_index + 1;
    const totalQueue = session.queue_length;
    const pct = Math.min(100, Math.round(((session.current_index + (lastFeedback ? 1 : 0)) / Math.max(1, totalQueue)) * 100));
    const timerText = timerLimitSec > 0 ? formatDuration(Math.max(0, timerLimitSec - elapsedSeconds)) : formatDuration(elapsedSeconds);

    // Repeat alert banner (explicit requirement: notify when a question is repeated!)
    let repeatBannerHtml = '';
    if (q.is_repeat) {
      const attemptLabel = `Intento #${q.repeat_count + 1} en esta sesión`;
      repeatBannerHtml = `
        <div class="repeat-banner" role="alert" id="repeat-warning-banner">
          <span class="repeat-banner-icon" aria-hidden="true">↻</span>
          <div class="repeat-banner-body">
            <strong>PREGUNTA REPETIDA · Reincidencia (${attemptLabel})</strong>
            <span>Fallaste esta pregunta anteriormente en este test y ha vuelto a salir para reforzarla.</span>
          </div>
        </div>`;
    } else if (q.previously_failed_history) {
      repeatBannerHtml = `
        <div class="history-banner" id="history-failed-banner">
          <span>⚠</span>
          <span>Esta pregunta la fallaste en sesiones anteriores (${q.times_wrong} ${q.times_wrong === 1 ? 'fallo previo' : 'fallos previos'}).</span>
        </div>`;
    }

    // Options rendering
    const optionsHtml = q.options
      .map((opt) => {
        let stateClass = '';
        if (lastFeedback) {
          if (opt.key === lastFeedback.correct_key) {
            stateClass = 'state-correct';
          } else if (opt.key === lastFeedback.selected_key && !lastFeedback.is_correct) {
            stateClass = 'state-wrong';
          } else {
            stateClass = 'state-dimmed';
          }
        }
        return `
          <button type="button" class="option-btn ${stateClass}" data-option-key="${escapeHtml(opt.key)}" ${lastFeedback ? 'disabled' : ''}>
            <span class="option-key">${escapeHtml(opt.display_key)}</span>
            <span class="option-text">${escapeHtml(opt.text)}</span>
          </button>`;
      })
      .join('');

    // Feedback panel (after answering in instant mode)
    let feedbackHtml = '';
    if (lastFeedback) {
      const correctDisplayOpt = q.options.find((o) => o.key === lastFeedback.correct_key);
      const correctDisplayLetter = correctDisplayOpt ? correctDisplayOpt.display_key : lastFeedback.correct_key;

      let title = '';
      if (lastFeedback.is_correct) {
        title = q.is_repeat
          ? '✓ ¡Recuperada! Has acertado esta pregunta repetida'
          : '✓ ¡Correcto!';
      } else if (lastFeedback.is_blank) {
        title = '○ Dejada en blanco';
      } else {
        title = '✕ Incorrecto';
      }

      let repeatNotice = '';
      if (lastFeedback.will_repeat) {
        const stepsText =
          lastFeedback.repeat_in_steps === 0
            ? 'Volverá a salir a continuación para reforzarla'
            : lastFeedback.repeat_in_steps === 1
              ? 'Volverá a salir tras 1 pregunta para reforzarla'
              : `Volverá a salir dentro de ${lastFeedback.repeat_in_steps} preguntas para reforzarla`;
        repeatNotice = `<div class="repeat-scheduled-pill" id="repeat-scheduled-pill">↻ ${stepsText}</div>`;
      }

      feedbackHtml = `
        <div class="feedback-panel ${lastFeedback.is_correct ? 'is-correct' : 'is-wrong'}" id="answer-feedback">
          <div class="feedback-title">${title}</div>
          ${
            !lastFeedback.is_correct
              ? `<div class="feedback-correct-answer">
                  <strong>Respuesta correcta (${escapeHtml(correctDisplayLetter)}):</strong> ${escapeHtml(lastFeedback.correct_option_text || '')}
                </div>`
              : ''
          }
          ${lastFeedback.explanation ? `<p class="feedback-explanation"><strong>Explicación:</strong> ${escapeHtml(lastFeedback.explanation)}</p>` : ''}
          ${repeatNotice}
        </div>`;
    }

    const noteHtml =
      noteOpen || q.user_note
        ? `
        <div class="note-box">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <strong style="font-size:13px;">📝 Tu nota personal en esta pregunta</strong>
            ${!noteOpen ? `<button type="button" class="btn btn-ghost btn-sm" id="btn-edit-note">Editar nota</button>` : ''}
          </div>
          ${
            noteOpen
              ? `<textarea id="inline-note-textarea" placeholder="Añade una regla mnemotécnica, artículo o aclaración...">${escapeHtml(q.user_note || '')}</textarea>
                 <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:8px;">
                   <button type="button" class="btn btn-secondary btn-sm" id="btn-cancel-note">Cancelar</button>
                   <button type="button" class="btn btn-primary btn-sm" id="btn-save-note">Guardar nota</button>
                 </div>`
              : `<p style="margin:6px 0 0; font-size:13.5px; color:var(--text-secondary); white-space:pre-line;">${escapeHtml(q.user_note)}</p>`
          }
        </div>`
        : '';

    root.innerHTML = `
      <div class="quiz-shell">
        <div class="quiz-header">
          <div class="quiz-title-group">
            <h1>${escapeHtml(session.title)}</h1>
            <div class="quiz-meta">
              Pregunta <strong>${currentNumber}</strong> de <strong>${totalQueue}</strong>
              ${session.pending_repeats > 0 ? ` · <span style="color:var(--warning); font-weight:600;">${session.pending_repeats} de repaso en cola</span>` : ''}
            </div>
          </div>

          <div class="quiz-live-bar">
            <span class="badge badge-success" title="Aciertos (1er intento)">✓ ${session.correct_count}</span>
            <span class="badge badge-danger" title="Fallos (1er intento)">✗ ${session.wrong_count}</span>
            ${session.repeated_correct_count > 0 ? `<span class="badge badge-warning" title="Fallos recuperados en repetición">↻ ${session.repeated_correct_count}</span>` : ''}
            <span class="badge" id="quiz-timer-display">⏱ ${timerText}</span>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-pause-exit" title="Tu progreso se queda guardado">Salir</button>
            <button type="button" class="btn btn-ghost btn-sm" id="btn-finish-now">Terminar</button>
          </div>
        </div>

        <div class="progress-track" aria-hidden="true">
          <div class="progress-fill" style="width:${pct}%;"></div>
        </div>

        ${repeatBannerHtml}

        <section class="quiz-card">
          <div class="quiz-card-top">
            <span class="badge badge-primary">${escapeHtml(q.topic_name || 'Tema')}</span>
            <div style="display:flex; align-items:center; gap:6px;">
              <button type="button" class="btn btn-ghost btn-sm" id="btn-flag-question" title="Marcar como dudosa (Atajo: F)">
                ${q.is_flagged ? '🚩 Dudosa' : '⚐ Marcar dudosa'}
              </button>
              <button type="button" class="btn btn-ghost btn-sm" id="btn-open-note">📝 Nota</button>
            </div>
          </div>

          <h2 class="quiz-question-text">${escapeHtml(q.question_text)}</h2>

          <div class="options-stack" id="options-stack">
            ${optionsHtml}
          </div>

          ${feedbackHtml}
          ${noteHtml}

          <div class="quiz-footer-bar">
            <span class="kbd-hint">
              ${
                lastFeedback
                  ? `Pulsa <span class="kbd">Enter</span> o <span class="kbd">Espacio</span> para continuar`
                  : `Atajos: <span class="kbd">A–D</span> o <span class="kbd">1–4</span> para responder · <span class="kbd">F</span> marcar`
              }
            </span>

            <div style="display:flex; align-items:center; gap:10px;">
              ${
                !lastFeedback
                  ? `<button type="button" class="btn btn-secondary" id="btn-leave-blank">Dejar en blanco</button>`
                  : `<button type="button" class="btn btn-primary btn-lg" id="btn-next-question">
                      ${lastFeedback.session_completed ? 'Ver resultados finales →' : 'Siguiente pregunta →'}
                    </button>`
              }
            </div>
          </div>
        </section>
      </div>
    `;

    // Bind events
    root.querySelectorAll('[data-option-key]').forEach((btn) => {
      btn.addEventListener('click', () => handleSelectOption(btn.dataset.optionKey));
    });

    root.querySelector('#btn-leave-blank')?.addEventListener('click', () => handleSelectOption(null));

    root.querySelector('#btn-next-question')?.addEventListener('click', () => {
      if (lastFeedback?.session_completed) {
        cleanup();
        navigate(`/sessions/${sessionId}/summary`);
      } else {
        loadNextQuestion();
      }
    });

    root.querySelector('#btn-pause-exit')?.addEventListener('click', () => {
      cleanup();
      showToast('Sesión guardada. Puedes retomarla cuando quieras.', 'info');
      navigate(`/subjects/${session.subject_id}`);
    });

    root.querySelector('#btn-finish-now')?.addEventListener('click', async () => {
      if (!confirm('¿Finalizar el test ahora y ver el resumen de las preguntas respondidas?')) return;
      await api.finishSession(sessionId, { elapsed_seconds: elapsedSeconds });
      cleanup();
      navigate(`/sessions/${sessionId}/summary`);
    });

    root.querySelector('#btn-flag-question')?.addEventListener('click', async () => {
      const updated = await api.updateQuestion(q.id, { is_flagged: !q.is_flagged });
      q.is_flagged = updated.is_flagged;
      showToast(q.is_flagged ? 'Pregunta marcada como dudosa.' : 'Marca retirada.', 'info');
      render();
    });

    root.querySelector('#btn-open-note')?.addEventListener('click', () => {
      noteOpen = !noteOpen;
      render();
      document.getElementById('inline-note-textarea')?.focus();
    });

    root.querySelector('#btn-edit-note')?.addEventListener('click', () => {
      noteOpen = true;
      render();
      document.getElementById('inline-note-textarea')?.focus();
    });

    root.querySelector('#btn-cancel-note')?.addEventListener('click', () => {
      noteOpen = false;
      render();
    });

    root.querySelector('#btn-save-note')?.addEventListener('click', async () => {
      const val = document.getElementById('inline-note-textarea')?.value || '';
      const updated = await api.updateQuestion(q.id, { user_note: val });
      q.user_note = updated.user_note;
      noteOpen = false;
      showToast('Nota guardada.', 'success');
      render();
    });
  };

  render();
  return cleanup;
}
