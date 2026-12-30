import { api } from '../api.js';
import { escapeHtml, formatDuration, showToast } from '../ui.js';
import { openSessionConfigModal } from './sessionConfigModal.js';

export async function renderSummaryView(root, sessionId, navigate) {
  const [summary, settings] = await Promise.all([
    api.getSessionSummary(sessionId),
    api.getSettings(),
  ]);
  const m = summary.metrics;
  let reviewFilter = 'all';

  const renderReviewList = () => {
    const filtered = summary.review.filter((item) => {
      if (reviewFilter === 'wrong') return !item.is_correct;
      if (reviewFilter === 'repeat') return item.is_repeat;
      return true;
    });

    if (filtered.length === 0) {
      return `<div class="alert-box">No hay preguntas en esta categoría.</div>`;
    }

    return filtered
      .map(
        (item, idx) => `
        <article class="question-bank-item">
          <div class="qbank-header">
            <div class="qbank-stem">
              ${idx + 1}. ${escapeHtml(item.question_text)}
            </div>
            <div style="display:flex; gap:6px; flex-shrink:0; flex-wrap:wrap;">
              <span class="badge badge-primary">${escapeHtml(item.topic_name)}</span>
              ${item.is_repeat ? `<span class="badge badge-warning">↻ Repetida (Intento #${item.repeat_count + 1})</span>` : ''}
              ${
                item.is_correct
                  ? '<span class="badge badge-success">✓ Acierto</span>'
                  : item.is_blank
                    ? '<span class="badge">○ En blanco</span>'
                    : '<span class="badge badge-danger">✕ Fallo</span>'
              }
            </div>
          </div>

          <ul class="qbank-options">
            ${item.options
              .map((o) => {
                const isCorr = o.key === item.correct_key;
                const isWrongSelected = o.key === item.selected_key && !item.is_correct;
                const style = isWrongSelected
                  ? 'background:var(--danger-bg); color:var(--danger); font-weight:600;'
                  : '';
                return `<li class="${isCorr ? 'is-correct' : ''}" style="${style}">
                  <strong>${escapeHtml(o.key)})</strong> ${escapeHtml(o.text)}
                  ${isCorr ? ' ✓' : ''}${isWrongSelected ? ' (Tu respuesta)' : ''}
                </li>`;
              })
              .join('')}
          </ul>

          ${item.explanation ? `<p style="margin:8px 0 0; font-size:13px; color:var(--text-secondary);"><strong>Explicación:</strong> ${escapeHtml(item.explanation)}</p>` : ''}
          ${item.user_note ? `<p style="margin:5px 0 0; font-size:13px; color:var(--primary);"><strong>Tu nota:</strong> ${escapeHtml(item.user_note)}</p>` : ''}
        </article>`
      )
      .join('');
  };

  const renderPage = () => {
    const scoreShown = m.penalty > 0 ? m.penalized_score_10 : m.raw_score_10;

    root.innerHTML = `
      <div class="breadcrumbs">
        <a href="#/">Asignaturas</a>
        <span>/</span>
        <a href="#/subjects/${summary.subject_id}">${escapeHtml(summary.subject_name)}</a>
        <span>/</span>
        <span>Resumen del test</span>
      </div>

      <div class="score-hero">
        <div>
          <span class="badge badge-primary" style="margin-bottom:8px;">Test completado</span>
          <h1 class="page-title" style="font-size:28px;">${escapeHtml(summary.title)}</h1>
          <p class="page-subtitle" style="margin-top:4px;">
            Duración: <strong>${formatDuration(summary.elapsed_seconds)}</strong> ·
            Respondidas: <strong>${m.answered_initial}</strong> de ${m.total_initial}
            ${m.penalty > 0 ? ` · Penalización aplicada: -${m.penalty}` : ''}
          </p>
        </div>

        <div style="text-align:right;">
          <div class="score-big">${scoreShown.toFixed(2)}<small> / 10</small></div>
          <div style="font-size:13.5px; color:var(--text-muted); margin-top:4px;">
            Precisión inicial: <strong>${m.accuracy_pct}%</strong>
            ${m.penalty > 0 ? ` (Sin penalizar: ${m.raw_score_10.toFixed(2)})` : ''}
          </div>
        </div>
      </div>

      <div class="stats-strip">
        <div class="stat-box">
          <div class="stat-label">Aciertos (1er intento)</div>
          <div class="stat-value success">${m.correct}</div>
        </div>
        <div class="stat-box">
          <div class="stat-label">Fallos (1er intento)</div>
          <div class="stat-value danger">${m.wrong}</div>
        </div>
        <div class="stat-box">
          <div class="stat-label">En blanco</div>
          <div class="stat-value">${m.blank}</div>
        </div>
        <div class="stat-box">
          <div class="stat-label">Recuperadas al repetir</div>
          <div class="stat-value warning">${m.repeat_recovered} / ${m.repeat_attempts}</div>
        </div>
      </div>

      <div class="header-actions" style="margin-bottom:24px;">
        ${
          m.wrong > 0
            ? `<button class="btn btn-primary" id="btn-retry-mistakes">Repasar fallos pendientes</button>`
            : ''
        }
        <button class="btn btn-secondary" id="btn-new-session-same">Nuevo test</button>
        <button class="btn btn-ghost" id="btn-back-subject">← Volver a ${escapeHtml(summary.subject_name)}</button>
      </div>

      ${
        summary.topic_breakdown.length > 1
          ? `
          <div class="card" style="margin-bottom:22px;">
            <h2 style="margin:0 0 12px; font-size:16px;">Rendimiento por tema</h2>
            <div style="display:flex; flex-direction:column; gap:10px;">
              ${summary.topic_breakdown
                .map(
                  (tb) => `
                  <div style="display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap;">
                    <span style="font-weight:600; min-width:200px;">${escapeHtml(tb.topic_name)}</span>
                    <div style="display:flex; align-items:center; gap:10px; flex:1; max-width:340px;">
                      <div class="progress-track" style="margin:0; flex:1;">
                        <div class="progress-fill" style="width:${tb.accuracy_pct}%; background:${tb.accuracy_pct >= 70 ? 'var(--success)' : tb.accuracy_pct >= 50 ? 'var(--warning)' : 'var(--danger)'};"></div>
                      </div>
                      <span style="font-size:13px; min-width:95px; text-align:right;"><strong>${tb.correct}/${tb.total}</strong> (${tb.accuracy_pct}%)</span>
                    </div>
                  </div>`
                )
                .join('')}
            </div>
          </div>`
          : ''
      }

      <div class="section-heading">
        <h2>Revisión detallada de preguntas</h2>
        <div class="filter-pills" id="summary-review-filters">
          <button class="pill-btn ${reviewFilter === 'all' ? 'active' : ''}" data-rf="all">Todas (${summary.review.length})</button>
          <button class="pill-btn ${reviewFilter === 'wrong' ? 'active' : ''}" data-rf="wrong">Solo falladas / blanco</button>
          <button class="pill-btn ${reviewFilter === 'repeat' ? 'active' : ''}" data-rf="repeat">Repetidas (${m.repeat_attempts})</button>
        </div>
      </div>

      <div id="summary-review-list">
        ${renderReviewList()}
      </div>
    `;

    root.querySelector('#btn-back-subject')?.addEventListener('click', () => {
      navigate(`/subjects/${summary.subject_id}`);
    });

    root.querySelector('#btn-retry-mistakes')?.addEventListener('click', async () => {
      try {
        const subject = await api.getSubject(summary.subject_id);
        openSessionConfigModal({
          subject,
          initialMode: 'mistakes',
          initialTopicIds: summary.topic_ids || [],
          initialDocIds: summary.config?.doc_ids || [],
          settings,
          onStart: (session) => navigate(`/sessions/${session.id}`),
        });
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    root.querySelector('#btn-new-session-same')?.addEventListener('click', async () => {
      const subject = await api.getSubject(summary.subject_id);
      const docIds = summary.config?.doc_ids || [];
      openSessionConfigModal({
        subject,
        initialMode: docIds.length > 0 ? 'documents' : (summary.mode === 'mixed' ? 'mixed' : 'custom_topics'),
        initialTopicIds: summary.topic_ids || [],
        initialDocIds: docIds,
        settings,
        onStart: (session) => navigate(`/sessions/${session.id}`),
      });
    });

    root.querySelectorAll('#summary-review-filters .pill-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        reviewFilter = btn.dataset.rf;
        renderPage();
      });
    });
  };

  renderPage();
}
