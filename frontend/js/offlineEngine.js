import { offlineStore } from './offlineStore.js';

const MAX_REPEATS_PER_QUESTION = 6;

function nowSqlUtc() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

function makeClientId(prefix) {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now()}_${rand}`;
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function isFailedQuestion(q) {
  return (q.times_wrong || 0) > 0 && (q.last_result === 'wrong' || (q.consecutive_correct || 0) === 0);
}

function selectQuestions(pool, count, strategy, allowCycle) {
  let items = [...pool];
  if (!items.length) return [];

  let selected = [];
  if (strategy === 'sequential') {
    selected = items.slice(0, count);
  } else if (strategy === 'random') {
    selected = shuffleArray(items).slice(0, count);
  } else if (strategy === 'mistakes_first') {
    items = shuffleArray(items);
    items.sort((a, b) => {
      const af = isFailedQuestion(a) ? 0 : 1;
      const bf = isFailedQuestion(b) ? 0 : 1;
      if (af !== bf) return af - bf;
      if ((b.times_wrong || 0) !== (a.times_wrong || 0)) return (b.times_wrong || 0) - (a.times_wrong || 0);
      return (a.times_answered || 0) - (b.times_answered || 0);
    });
    selected = items.slice(0, count);
  } else if (strategy === 'unseen_first') {
    items = shuffleArray(items);
    items.sort((a, b) => {
      if ((a.times_answered || 0) !== (b.times_answered || 0)) return (a.times_answered || 0) - (b.times_answered || 0);
      return (b.times_wrong || 0) - (a.times_wrong || 0);
    });
    selected = items.slice(0, count);
  } else {
    // smart priority
    const scored = items.map((q) => {
      let priority = 1.5;
      if (q.last_result === 'wrong') priority = 4.0 + Math.min(q.times_wrong || 0, 5) * 0.5;
      else if ((q.times_answered || 0) === 0) priority = 3.2;
      else if ((q.consecutive_correct || 0) === 0 && (q.times_wrong || 0) > 0) priority = 3.5;
      else if ((q.consecutive_correct || 0) === 1) priority = 2.0;
      else priority = Math.max(0.5, 1.5 - (q.consecutive_correct || 0) * 0.2);
      return { score: priority + Math.random() * 1.6, q };
    });
    scored.sort((a, b) => b.score - a.score);
    selected = shuffleArray(scored.slice(0, count).map((s) => s.q));
  }

  if (allowCycle && selected.length < count && pool.length > 0) {
    while (selected.length < count) {
      const extra = shuffleArray(pool);
      selected.push(...extra.slice(0, count - selected.length));
    }
  }
  return selected;
}

function buildOptionOrder(options, shuffleOpts) {
  const keys = (options || []).map((o) => o.key);
  return shuffleOpts ? shuffleArray(keys) : keys;
}

async function requireSnapshot() {
  const snap = await offlineStore.getSnapshot();
  if (!snap) {
    throw new Error('No hay datos descargados en este dispositivo. Conéctate una vez a tu Synology y pulsa "Descargar offline".');
  }
  return snap;
}

export const offlineEngine = {
  async listSubjects() {
    const snap = await requireSnapshot();
    const sessions = await offlineStore.getAllSessions();

    return snap.subjects.map((s) => {
      const topics = snap.topics.filter((t) => t.subject_id === s.id);
      const topicIds = new Set(topics.map((t) => t.id));
      const qs = snap.questions.filter((q) => topicIds.has(q.topic_id));
      const totalCorrect = qs.reduce((a, q) => a + (q.times_correct || 0), 0);
      const totalAttempts = qs.reduce((a, q) => a + (q.times_answered || 0), 0);
      const activeSessions = sessions.filter((ss) => ss.subject_id === s.id && ss.status === 'in_progress').length;

      return {
        ...s,
        topics_count: topics.length,
        questions_count: qs.length,
        answered_count: qs.filter((q) => (q.times_answered || 0) > 0).length,
        failed_count: qs.filter(isFailedQuestion).length,
        accuracy_pct: totalAttempts > 0 ? Math.round((totalCorrect / totalAttempts) * 1000) / 10 : null,
        active_sessions_count: activeSessions,
      };
    });
  },

  async getSubject(subjectId) {
    const sid = Number(subjectId);
    const snap = await requireSnapshot();
    const subject = snap.subjects.find((s) => s.id === sid);
    if (!subject) throw new Error('Asignatura no encontrada en caché offline.');

    const topicsRaw = snap.topics.filter((t) => t.subject_id === sid);
    let totalQ = 0;
    let totalFailed = 0;
    let totalFlagged = 0;
    let totalUnseen = 0;
    let totalCorrect = 0;
    let totalAttempts = 0;

    const allDocs = snap.documents || [];
    const buildTopicDocs = (topicId) =>
      allDocs
        .filter((d) => d.topic_id === topicId && (d.doc_type === 'test' || d.doc_type === 'syllabus'))
        .map((d) => {
          const dqs = snap.questions.filter((q) => q.source_doc_id === d.id);
          const dCnt = dqs.length;
          const dAns = dqs.filter((q) => (q.times_answered || 0) > 0).length;
          const dMast = dqs.filter((q) => (q.consecutive_correct || 0) >= 2).length;
          const dCorr = dqs.reduce((a, q) => a + (q.times_correct || 0), 0);
          const dAtt = dqs.reduce((a, q) => a + (q.times_answered || 0), 0);
          return {
            ...d,
            questions_count: dCnt,
            answered_count: dAns,
            unseen_count: dCnt - dAns,
            failed_count: dqs.filter(isFailedQuestion).length,
            flagged_count: dqs.filter((q) => q.is_flagged).length,
            mastered_count: dMast,
            accuracy_pct: dAtt > 0 ? Math.round((dCorr / dAtt) * 1000) / 10 : null,
            mastery_pct: dCnt > 0 ? Math.round((dMast / dCnt) * 1000) / 10 : 0.0,
          };
        })
        .filter((d) => d.questions_count > 0);

    const topics = topicsRaw.map((t) => {
      const qs = snap.questions.filter((q) => q.topic_id === t.id);
      const qCnt = qs.length;
      const answered = qs.filter((q) => (q.times_answered || 0) > 0).length;
      const unseen = qCnt - answered;
      const failed = qs.filter(isFailedQuestion).length;
      const flagged = qs.filter((q) => q.is_flagged).length;
      const mastered = qs.filter((q) => (q.consecutive_correct || 0) >= 2).length;
      const corr = qs.reduce((a, q) => a + (q.times_correct || 0), 0);
      const att = qs.reduce((a, q) => a + (q.times_answered || 0), 0);

      totalQ += qCnt;
      totalFailed += failed;
      totalFlagged += flagged;
      totalUnseen += unseen;
      totalCorrect += corr;
      totalAttempts += att;

      return {
        ...t,
        questions_count: qCnt,
        answered_count: answered,
        unseen_count: unseen,
        failed_count: failed,
        flagged_count: flagged,
        mastered_count: mastered,
        accuracy_pct: att > 0 ? Math.round((corr / att) * 1000) / 10 : null,
        mastery_pct: qCnt > 0 ? Math.round((mastered / qCnt) * 1000) / 10 : 0.0,
        documents: buildTopicDocs(t.id),
      };
    });

    const allSessions = await offlineStore.getAllSessions();
    const subjectSessions = allSessions
      .filter((ss) => ss.subject_id === sid)
      .sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)))
      .slice(0, 12)
      .map((s) => ({
        id: s.id,
        title: s.title,
        mode: s.mode,
        status: s.status,
        total_initial: s.total_initial,
        queue_length: s.queue.length,
        current_index: s.current_index,
        correct_count: s.correct_count,
        wrong_count: s.wrong_count,
        blank_count: s.blank_count,
        repeated_correct_count: s.repeated_correct_count,
        elapsed_seconds: s.elapsed_seconds,
        started_at: s.started_at,
        completed_at: s.completed_at,
      }));

    return {
      ...subject,
      stats: {
        topics_count: topics.length,
        questions_count: totalQ,
        failed_count: totalFailed,
        flagged_count: totalFlagged,
        unseen_count: totalUnseen,
        accuracy_pct: totalAttempts > 0 ? Math.round((totalCorrect / totalAttempts) * 1000) / 10 : null,
      },
      topics,
      sessions: subjectSessions,
    };
  },

  async getTopic(topicId) {
    const tid = Number(topicId);
    const snap = await requireSnapshot();
    const topic = snap.topics.find((t) => t.id === tid);
    if (!topic) throw new Error('Tema no encontrado en caché offline.');
    const subject = snap.subjects.find((s) => s.id === topic.subject_id);
    const qs = snap.questions.filter((q) => q.topic_id === tid);

    const qCnt = qs.length;
    const answered = qs.filter((q) => (q.times_answered || 0) > 0).length;
    const mastered = qs.filter((q) => (q.consecutive_correct || 0) >= 2).length;
    const corr = qs.reduce((a, q) => a + (q.times_correct || 0), 0);
    const att = qs.reduce((a, q) => a + (q.times_answered || 0), 0);

    const docs = (snap.documents || [])
      .filter((d) => d.topic_id === tid)
      .map((d) => {
        const dqs = qs.filter((q) => q.source_doc_id === d.id);
        const dCnt = dqs.length;
        const dAns = dqs.filter((q) => (q.times_answered || 0) > 0).length;
        const dMast = dqs.filter((q) => (q.consecutive_correct || 0) >= 2).length;
        const dCorr = dqs.reduce((a, q) => a + (q.times_correct || 0), 0);
        const dAtt = dqs.reduce((a, q) => a + (q.times_answered || 0), 0);
        return {
          ...d,
          questions_count: dCnt,
          answered_count: dAns,
          unseen_count: dCnt - dAns,
          failed_count: dqs.filter(isFailedQuestion).length,
          flagged_count: dqs.filter((q) => q.is_flagged).length,
          mastered_count: dMast,
          accuracy_pct: dAtt > 0 ? Math.round((dCorr / dAtt) * 1000) / 10 : null,
          mastery_pct: dCnt > 0 ? Math.round((dMast / dCnt) * 1000) / 10 : 0.0,
        };
      });

    return {
      ...topic,
      subject_name: subject?.name || '',
      subject_color: subject?.color || '#1D4E78',
      manual_questions_count: qs.filter((q) => !q.source_doc_id).length,
      stats: {
        questions_count: qCnt,
        answered_count: answered,
        unseen_count: qCnt - answered,
        failed_count: qs.filter(isFailedQuestion).length,
        flagged_count: qs.filter((q) => q.is_flagged).length,
        mastered_count: mastered,
        accuracy_pct: att > 0 ? Math.round((corr / att) * 1000) / 10 : null,
        mastery_pct: qCnt > 0 ? Math.round((mastered / qCnt) * 1000) / 10 : 0.0,
      },
      documents: docs,
    };
  },

  async listQuestions(topicId, { search = '', filterBy = 'all', docId = '' } = {}) {
    const tid = Number(topicId);
    const snap = await requireSnapshot();
    const topic = snap.topics.find((t) => t.id === tid);
    const docMap = new Map((snap.documents || []).map((d) => [d.id, d.filename]));
    let qs = snap.questions.filter((q) => q.topic_id === tid);

    if (docId === 'manual') {
      qs = qs.filter((q) => !q.source_doc_id);
    } else if (docId && /^\d+$/.test(String(docId))) {
      const targetDoc = Number(docId);
      qs = qs.filter((q) => q.source_doc_id === targetDoc);
    }

    if (filterBy === 'failed') qs = qs.filter(isFailedQuestion);
    else if (filterBy === 'flagged') qs = qs.filter((q) => q.is_flagged);
    else if (filterBy === 'unseen') qs = qs.filter((q) => (q.times_answered || 0) === 0);
    else if (filterBy === 'mastered') qs = qs.filter((q) => (q.consecutive_correct || 0) >= 2);

    if (search && search.trim()) {
      const term = search.trim().toLowerCase();
      qs = qs.filter(
        (q) =>
          q.question_text.toLowerCase().includes(term) ||
          (q.explanation || '').toLowerCase().includes(term) ||
          (q.user_note || '').toLowerCase().includes(term) ||
          (q.options || []).some((o) => o.text.toLowerCase().includes(term))
      );
    }

    return qs.map((q) => ({
      ...q,
      topic_name: topic?.name || '',
      source_doc_name: q.source_doc_id ? docMap.get(q.source_doc_id) || null : null,
    }));
  },

  async updateQuestion(questionId, updates) {
    const qid = Number(questionId);
    const snap = await requireSnapshot();
    const q = snap.questions.find((item) => item.id === qid);
    if (!q) throw new Error('Pregunta no encontrada en caché offline.');

    if (updates.is_flagged !== undefined) q.is_flagged = Boolean(updates.is_flagged);
    if (updates.user_note !== undefined) q.user_note = String(updates.user_note).trim();

    await offlineStore.saveSnapshot(snap);
    await offlineStore.enqueueSyncEvent({
      client_event_id: makeClientId('qupd'),
      type: 'question_update',
      payload: {
        question_id: qid,
        is_flagged: updates.is_flagged,
        user_note: updates.user_note,
      },
      created_at: nowSqlUtc(),
    });

    return { ...q };
  },

  async getSettings() {
    const snap = await offlineStore.getSnapshot();
    return {
      ai_provider: 'none',
      ai_has_api_key: false,
      ai_api_key_masked: '',
      ai_model: '',
      ai_base_url: '',
      default_repeat_wrong: snap?.settings?.default_repeat_wrong ?? true,
      default_repeat_delay: snap?.settings?.default_repeat_delay ?? 3,
      default_repeat_until_correct: snap?.settings?.default_repeat_until_correct ?? true,
      default_penalty: snap?.settings?.default_penalty ?? 0,
      default_shuffle_options: snap?.settings?.default_shuffle_options ?? false,
      theme: snap?.settings?.theme || localStorage.getItem('estudiatest_theme') || 'light',
    };
  },

  async listSessions({ subject_id = null, status = null, limit = 20 } = {}) {
    const snap = await offlineStore.getSnapshot();
    const all = await offlineStore.getAllSessions();
    const subjMap = new Map((snap?.subjects || []).map((s) => [s.id, s]));

    let filtered = all;
    if (subject_id !== null && subject_id !== undefined) {
      filtered = filtered.filter((s) => s.subject_id === Number(subject_id));
    }
    if (status) {
      filtered = filtered.filter((s) => s.status === status);
    }

    filtered.sort((a, b) => {
      if (a.status !== b.status) return a.status === 'in_progress' ? -1 : 1;
      return String(b.started_at).localeCompare(String(a.started_at));
    });

    return filtered.slice(0, limit).map((s) => {
      const subj = subjMap.get(s.subject_id);
      return {
        id: s.id,
        subject_id: s.subject_id,
        subject_name: subj?.name || s.subject_name || '',
        subject_color: subj?.color || '#1D4E78',
        title: s.title,
        mode: s.mode,
        status: s.status,
        total_initial: s.total_initial,
        queue_length: s.queue.length,
        current_index: s.current_index,
        correct_count: s.correct_count,
        wrong_count: s.wrong_count,
        blank_count: s.blank_count,
        repeated_correct_count: s.repeated_correct_count,
        elapsed_seconds: s.elapsed_seconds,
        started_at: s.started_at,
        completed_at: s.completed_at,
      };
    });
  },

  async createSession(payload) {
    const snap = await requireSnapshot();
    const sid = Number(payload.subject_id);
    const subject = snap.subjects.find((s) => s.id === sid);
    if (!subject) throw new Error('Asignatura no encontrada en caché offline.');

    const allSubjTopics = snap.topics.filter((t) => t.subject_id === sid);
    let topics = allSubjTopics;
    if (payload.mode !== 'mixed' && Array.isArray(payload.topic_ids) && payload.topic_ids.length > 0) {
      const wanted = new Set(payload.topic_ids.map(Number));
      topics = allSubjTopics.filter((t) => wanted.has(t.id));
    }
    if (!topics.length) throw new Error('No hay temas disponibles en esta asignatura.');

    const topicIdSet = new Set(topics.map((t) => t.id));
    let available = snap.questions.filter((q) => topicIdSet.has(q.topic_id));

    const docIds = Array.isArray(payload.doc_ids) ? [...new Set(payload.doc_ids.map(Number))] : [];
    const docNames = [];
    if (docIds.length > 0) {
      const docSet = new Set(docIds);
      const matchedDocs = (snap.documents || []).filter((d) => docSet.has(d.id) && topicIdSet.has(d.topic_id));
      matchedDocs.forEach((d) => docNames.push(d.filename));
      available = available.filter((q) => docSet.has(q.source_doc_id));
    }

    if (payload.mode === 'mistakes') available = available.filter(isFailedQuestion);
    else if (payload.mode === 'flagged') available = available.filter((q) => q.is_flagged);
    else if (payload.mode === 'unseen') available = available.filter((q) => (q.times_answered || 0) === 0);

    if (!available.length) {
      const msgs = {
        mistakes: 'No tienes preguntas falladas pendientes en esta selección.',
        flagged: 'No hay preguntas marcadas como dudosas en esta selección.',
        unseen: 'Ya has respondido todas las preguntas disponibles en esta selección.',
      };
      throw new Error(msgs[payload.mode] || 'No hay preguntas disponibles en la selección elegida.');
    }

    const selected = selectQuestions(
      available,
      Number(payload.question_count) || 25,
      payload.selection_strategy || 'smart',
      Boolean(payload.allow_cycle_if_fewer)
    );

    const queue = selected.map((q) => ({
      question_id: q.id,
      is_repeat: false,
      repeat_count: 0,
      repeat_origin: 'initial',
      option_order: buildOptionOrder(q.options, Boolean(payload.shuffle_options)),
    }));

    const scopeLabel =
      docNames.length === 1
        ? docNames[0]
        : docNames.length > 1
          ? `${docNames.length} PDFs`
          : topics.length === 1
            ? topics[0].name
            : subject.name;

    let title = payload.title?.trim();
    if (!title) {
      if (payload.mode === 'mixed') title = `Mezcla total · ${subject.name}`;
      else if (payload.mode === 'mistakes') title = `Repaso de fallos · ${scopeLabel}`;
      else if (payload.mode === 'flagged') title = `Preguntas dudosas · ${scopeLabel}`;
      else if (payload.mode === 'unseen') title = `Preguntas nuevas · ${scopeLabel}`;
      else if (docNames.length > 0) title = docNames.length === 1 ? docNames[0] : `Mezcla (${docNames.length} PDFs) · ${subject.name}`;
      else if (topics.length === 1) title = topics[0].name;
      else title = `Mezcla (${topics.length} temas) · ${subject.name}`;
    }

    const sessionId = makeClientId('off');
    const sessionRecord = {
      id: sessionId,
      client_event_id: sessionId,
      subject_id: sid,
      subject_name: subject.name,
      subject_color: subject.color,
      title,
      mode: payload.mode || 'topic',
      topic_ids: topics.map((t) => t.id),
      config: {
        requested_count: Number(payload.question_count) || 25,
        available_count: available.length,
        doc_ids: docIds,
        selection_strategy: payload.selection_strategy || 'smart',
        repeat_wrong: payload.repeat_wrong !== false,
        repeat_delay: Number(payload.repeat_delay) || 3,
        repeat_until_correct: payload.repeat_until_correct !== false,
        penalty: Number(payload.penalty) || 0,
        shuffle_options: Boolean(payload.shuffle_options),
        exam_mode: Boolean(payload.exam_mode),
        timer_minutes: Number(payload.timer_minutes) || 0,
      },
      queue,
      answers: [],
      current_index: 0,
      status: 'in_progress',
      total_initial: queue.length,
      correct_count: 0,
      wrong_count: 0,
      blank_count: 0,
      repeated_correct_count: 0,
      elapsed_seconds: 0,
      started_at: nowSqlUtc(),
      completed_at: null,
      queued_for_sync: false,
    };

    await offlineStore.saveSession(sessionRecord);
    return this.getSession(sessionId);
  },

  async getSession(sessionId) {
    const ss = await offlineStore.getSession(String(sessionId));
    if (!ss) throw new Error('Sesión offline no encontrada.');
    const snap = await requireSnapshot();
    const topicMap = new Map(snap.topics.map((t) => [t.id, t.name]));

    let currentQuestion = null;
    if (ss.status === 'in_progress' && ss.current_index < ss.queue.length) {
      const item = ss.queue[ss.current_index];
      const q = snap.questions.find((x) => x.id === item.question_id);
      if (q) {
        const optMap = new Map((q.options || []).map((o) => [o.key, o]));
        const order = item.option_order || (q.options || []).map((o) => o.key);
        const orderedOpts = [];
        order.forEach((origKey, idx) => {
          if (optMap.has(origKey)) {
            orderedOpts.push({
              key: origKey,
              display_key: String.fromCharCode(65 + idx),
              text: optMap.get(origKey).text,
            });
          }
        });
        currentQuestion = {
          id: q.id,
          topic_id: q.topic_id,
          topic_name: topicMap.get(q.topic_id) || 'Tema',
          question_text: q.question_text,
          options: orderedOpts,
          user_note: q.user_note || '',
          is_flagged: Boolean(q.is_flagged),
          times_answered: q.times_answered || 0,
          times_correct: q.times_correct || 0,
          times_wrong: q.times_wrong || 0,
          last_result: q.last_result || null,
          is_repeat: Boolean(item.is_repeat),
          repeat_count: Number(item.repeat_count || 0),
          repeat_origin: item.repeat_origin || 'initial',
          previously_failed_history: Boolean((q.times_wrong || 0) > 0 && !item.is_repeat),
        };
      }
    }

    const pendingRepeats = ss.queue.slice(ss.current_index).filter((it) => it.is_repeat).length;

    return {
      id: ss.id,
      subject_id: ss.subject_id,
      subject_name: ss.subject_name,
      subject_color: ss.subject_color,
      title: ss.title,
      mode: ss.mode,
      status: ss.status,
      config: ss.config,
      total_initial: ss.total_initial,
      queue_length: ss.queue.length,
      current_index: ss.current_index,
      remaining_count: Math.max(0, ss.queue.length - ss.current_index),
      pending_repeats: pendingRepeats,
      correct_count: ss.correct_count,
      wrong_count: ss.wrong_count,
      blank_count: ss.blank_count,
      repeated_correct_count: ss.repeated_correct_count,
      elapsed_seconds: ss.elapsed_seconds,
      started_at: ss.started_at,
      completed_at: ss.completed_at,
      current_question: currentQuestion,
    };
  },

  async submitAnswer(sessionId, payload) {
    const ss = await offlineStore.getSession(String(sessionId));
    if (!ss) throw new Error('Sesión offline no encontrada.');
    if (ss.status !== 'in_progress') throw new Error('Esta sesión ya está finalizada.');
    if (ss.current_index >= ss.queue.length) throw new Error('No quedan preguntas pendientes.');

    const snap = await requireSnapshot();
    const item = ss.queue[ss.current_index];
    const q = snap.questions.find((x) => x.id === item.question_id);
    if (!q) throw new Error('Pregunta no encontrada.');

    const correctKey = String(q.correct_key || 'A').toUpperCase();
    const selectedKey = payload.selected_key ? String(payload.selected_key).trim().toUpperCase() : null;
    const isBlank = selectedKey === null;
    const isCorrect = !isBlank && selectedKey === correctKey;
    const isRepeat = Boolean(item.is_repeat);
    const repeatCount = Number(item.repeat_count || 0);
    const answeredAt = nowSqlUtc();

    // Update local snapshot stats immediately
    if (!isBlank) {
      q.times_answered = (q.times_answered || 0) + 1;
      if (isCorrect) {
        q.times_correct = (q.times_correct || 0) + 1;
        q.consecutive_correct = (q.consecutive_correct || 0) + 1;
        q.last_result = 'correct';
      } else {
        q.times_wrong = (q.times_wrong || 0) + 1;
        q.consecutive_correct = 0;
        q.last_result = 'wrong';
      }
      q.last_answered_at = answeredAt;
      await offlineStore.saveSnapshot(snap);
    }

    ss.answers.push({
      question_id: q.id,
      queue_position: ss.current_index,
      selected_key: selectedKey,
      is_correct: isCorrect,
      is_blank: isBlank,
      is_repeat: isRepeat,
      repeat_count: repeatCount,
      answered_at: answeredAt,
    });

    // Reincidencia scheduling
    const examMode = Boolean(ss.config.exam_mode);
    let willRepeat = false;
    let repeatInSteps = null;
    const shouldRepeat =
      !isCorrect &&
      !examMode &&
      Boolean(ss.config.repeat_wrong) &&
      ((Boolean(ss.config.repeat_until_correct) && repeatCount < MAX_REPEATS_PER_QUESTION) || repeatCount === 0);

    const nextIdx = ss.current_index + 1;
    if (shouldRepeat) {
      const delay = Math.max(1, Number(ss.config.repeat_delay || 3));
      const insertPos = Math.min(ss.queue.length, nextIdx + delay);
      ss.queue.splice(insertPos, 0, {
        question_id: q.id,
        is_repeat: true,
        repeat_count: repeatCount + 1,
        repeat_origin: 'session_wrong',
        option_order: buildOptionOrder(q.options, Boolean(ss.config.shuffle_options)),
      });
      willRepeat = true;
      repeatInSteps = insertPos - nextIdx;
    }

    if (isCorrect && !isRepeat) ss.correct_count += 1;
    if (!isCorrect && !isBlank && !isRepeat) ss.wrong_count += 1;
    if (isBlank && !isRepeat) ss.blank_count += 1;
    if (isCorrect && isRepeat) ss.repeated_correct_count += 1;
    if (payload.elapsed_seconds !== undefined && payload.elapsed_seconds !== null) {
      ss.elapsed_seconds = Number(payload.elapsed_seconds);
    }

    ss.current_index = nextIdx;
    const isCompleted = nextIdx >= ss.queue.length;
    if (isCompleted) {
      ss.status = 'completed';
      ss.completed_at = answeredAt;
      await this._enqueueCompletedSession(ss);
    }

    await offlineStore.saveSession(ss);

    const correctOpt = (q.options || []).find((o) => String(o.key).toUpperCase() === correctKey);
    return {
      session_id: ss.id,
      question_id: q.id,
      selected_key: selectedKey,
      is_blank: isBlank,
      is_correct: isCorrect,
      is_repeat: isRepeat,
      repeat_count: repeatCount,
      correct_key: examMode ? null : correctKey,
      correct_option_text: examMode ? null : (correctOpt?.text || ''),
      explanation: examMode ? null : (q.explanation || ''),
      user_note: q.user_note || '',
      is_flagged: Boolean(q.is_flagged),
      will_repeat: willRepeat,
      repeat_in_steps: repeatInSteps,
      session_completed: isCompleted,
      queue_length: ss.queue.length,
      next_index: nextIdx,
      stats: {
        correct_count: ss.correct_count,
        wrong_count: ss.wrong_count,
        blank_count: ss.blank_count,
        repeated_correct_count: ss.repeated_correct_count,
      },
    };
  },

  async finishSession(sessionId, payload = {}) {
    const ss = await offlineStore.getSession(String(sessionId));
    if (!ss) throw new Error('Sesión offline no encontrada.');
    if (payload.elapsed_seconds !== undefined && payload.elapsed_seconds !== null) {
      ss.elapsed_seconds = Number(payload.elapsed_seconds);
    }
    ss.status = 'completed';
    if (!ss.completed_at) ss.completed_at = nowSqlUtc();
    await this._enqueueCompletedSession(ss);
    await offlineStore.saveSession(ss);
    return this.getSessionSummary(sessionId);
  },

  async _enqueueCompletedSession(ss) {
    if (ss.queued_for_sync || !ss.answers.length) return;
    ss.queued_for_sync = true;
    await offlineStore.enqueueSyncEvent({
      client_event_id: ss.client_event_id || ss.id,
      type: 'completed_session',
      payload: {
        client_event_id: ss.client_event_id || ss.id,
        subject_id: ss.subject_id,
        title: ss.title,
        mode: ss.mode,
        topic_ids: ss.topic_ids,
        config: ss.config,
        total_initial: ss.total_initial,
        correct_count: ss.correct_count,
        wrong_count: ss.wrong_count,
        blank_count: ss.blank_count,
        repeated_correct_count: ss.repeated_correct_count,
        elapsed_seconds: ss.elapsed_seconds,
        started_at: ss.started_at,
        completed_at: ss.completed_at || nowSqlUtc(),
        answers: ss.answers,
      },
      created_at: nowSqlUtc(),
    });
  },

  async getSessionSummary(sessionId) {
    const ss = await offlineStore.getSession(String(sessionId));
    if (!ss) throw new Error('Sesión offline no encontrada.');
    const snap = await requireSnapshot();
    const qMap = new Map(snap.questions.map((q) => [q.id, q]));
    const topicMap = new Map(snap.topics.map((t) => [t.id, t.name]));

    const penalty = Number(ss.config.penalty || 0);
    const firstPass = ss.answers.filter((a) => !a.is_repeat);
    const repeatPass = ss.answers.filter((a) => a.is_repeat);

    const fpTotal = firstPass.length;
    const fpCorrect = firstPass.filter((a) => a.is_correct).length;
    const fpWrong = firstPass.filter((a) => !a.is_correct && !a.is_blank).length;
    const fpBlank = firstPass.filter((a) => a.is_blank).length;

    const rawScore10 = fpTotal > 0 ? Math.round((fpCorrect / fpTotal) * 1000) / 100 : 0;
    const netPts = Math.max(0, fpCorrect - fpWrong * penalty);
    const penalizedScore10 = fpTotal > 0 ? Math.round((netPts / fpTotal) * 1000) / 100 : 0;
    const accuracyPct = fpTotal > 0 ? Math.round((fpCorrect / fpTotal) * 1000) / 10 : 0;

    const tbMap = new Map();
    for (const a of firstPass) {
      const q = qMap.get(a.question_id);
      const tid = q?.topic_id || 0;
      if (!tbMap.has(tid)) {
        tbMap.set(tid, {
          topic_id: tid,
          topic_name: topicMap.get(tid) || 'Tema',
          total: 0,
          correct: 0,
          wrong: 0,
          blank: 0,
        });
      }
      const row = tbMap.get(tid);
      row.total += 1;
      if (a.is_correct) row.correct += 1;
      else if (a.is_blank) row.blank += 1;
      else row.wrong += 1;
    }

    const topicBreakdown = Array.from(tbMap.values()).map((r) => ({
      ...r,
      accuracy_pct: r.total > 0 ? Math.round((r.correct / r.total) * 1000) / 10 : 0,
    }));

    const failedIds = [];
    const seenFailed = new Set();
    const review = ss.answers.map((a, idx) => {
      const q = qMap.get(a.question_id);
      if (!a.is_correct && !seenFailed.has(a.question_id)) {
        seenFailed.add(a.question_id);
        failedIds.push(a.question_id);
      }
      return {
        answer_id: idx + 1,
        question_id: a.question_id,
        topic_id: q?.topic_id || 0,
        topic_name: topicMap.get(q?.topic_id) || 'Tema',
        queue_position: a.queue_position,
        question_text: q?.question_text || '',
        options: q?.options || [],
        correct_key: q?.correct_key || 'A',
        selected_key: a.selected_key,
        is_correct: Boolean(a.is_correct),
        is_blank: Boolean(a.is_blank),
        is_repeat: Boolean(a.is_repeat),
        repeat_count: a.repeat_count || 0,
        explanation: q?.explanation || '',
        user_note: q?.user_note || '',
        is_flagged: Boolean(q?.is_flagged),
      };
    });

    return {
      id: ss.id,
      subject_id: ss.subject_id,
      subject_name: ss.subject_name,
      subject_color: ss.subject_color,
      title: ss.title,
      mode: ss.mode,
      status: ss.status,
      config: ss.config,
      topic_ids: ss.topic_ids,
      elapsed_seconds: ss.elapsed_seconds,
      started_at: ss.started_at,
      completed_at: ss.completed_at,
      metrics: {
        total_initial: ss.total_initial,
        answered_initial: fpTotal,
        correct: fpCorrect,
        wrong: fpWrong,
        blank: fpBlank,
        repeat_attempts: repeatPass.length,
        repeat_recovered: repeatPass.filter((a) => a.is_correct).length,
        accuracy_pct: accuracyPct,
        raw_score_10: rawScore10,
        penalized_score_10: penalizedScore10,
        penalty,
      },
      topic_breakdown: topicBreakdown,
      failed_question_ids: failedIds,
      review,
    };
  },

  async deleteSession(sessionId) {
    await offlineStore.deleteSession(String(sessionId));
    return { deleted: true, id: sessionId };
  },
};
