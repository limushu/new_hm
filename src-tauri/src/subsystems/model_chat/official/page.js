function zhihePage(
  operation,
  target,
  names = [],
  files = null,
  documentName = null,
  choice = null,
) {
  // Fixed operations on the official site's own visible controls. No page storage or network.
  const result = (state) => ({ state });
  if (window.top !== window || location.origin !== 'https://www.zhiexa.com')
    return result('layout');
  const visible = (e) =>
    !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const all = (selector, root = document) =>
    Array.from(root.querySelectorAll(selector)).filter(visible);
  const exists = (selector, root = document) => all(selector, root).length > 0;
  const login = exists('.login-dialog-wrap-v3,.login-btn,.sidebar-user-thumb.login-avatar');
  const logged = exists('.user-info .sidebar-user-thumb');
  const home =
    location.pathname.replace(/\/$/, '') === '/agents/home' && !location.search && !location.hash;
  const agent = location.pathname.replace(/\/$/, '') === '/agents/agent';
  const query = new URLSearchParams(location.search);
  const cid = query.get('cid') || query.get('conversation') || '';
  const threadOpen = agent && !!cid && exists('.message-list__inner') && exists('.chat-input');
  if (operation === 'status')
    return result(
      login ? 'login' : (logged && (home || agent)) || threadOpen ? 'ready' : 'waiting',
    );
  if (login) return result('login');
  if (!logged && !threadOpen) return result('waiting');
  if (operation === 'home')
    return result(
      home && exists('.home-page .main-input-area-input-textarea') ? 'home' : 'waiting',
    );
  const rows = all('.message-list__inner .message-list__round[data-round-id]');
  // The site can emit assistant-only rows. Count user prompts for continuation.
  const turns = rows.filter((row) => exists('.user-message__bubble', row));
  if (operation === 'thread')
    return result(
      threadOpen && cid === target.cid && turns.length >= target.count ? 'thread' : 'waiting',
    );
  let last = turns.at(-1);
  let id = last?.getAttribute('data-round-id') || '';
  const blocked = exists(
    '.agent-paywall__header-text,[aria-modal="true"],.el-overlay-dialog,.capsule-gate-dialog',
  );
  const normalize = (value) => value.replace(/\r\n?/g, '\n').trim();
  if (operation === 'next') {
    if (
      !threadOpen ||
      !target.cid ||
      target.cid !== cid ||
      !target.count ||
      turns.length < target.count
    )
      return result('waiting');
    const prior = turns[target.count - 1]?.querySelector('.user-message__bubble');
    if (!prior || normalize(prior.textContent) !== normalize(target.previousQuestion || ''))
      return result('changed');
    const next = turns[target.count];
    if (!next) return result('current');
    const question = normalize(next.querySelector('.user-message__bubble')?.textContent || '');
    return question && question.length <= 32768
      ? {
          state: 'next',
          cid,
          round: next.getAttribute('data-round-id'),
          count: target.count + 1,
          question,
        }
      : result('changed');
  }
  const cardName = (card) => {
    const title = card.querySelector('.report-file-card__title');
    const value = (title?.innerText || title?.getAttribute('title') || '').trim();
    return value ? (/\.docx$/i.test(value) ? value : value + '.docx') : '';
  };
  const cardsFor = (group) => {
    const first = group[0];
    if (!first) return [];
    const after = rows[rows.indexOf(group.at(-1)) + 1];
    // Reports can be siblings of a message row or live inside an assistant-only row.
    // The document order between consecutive user rounds binds both layouts to one turn.
    return all('.message-list__inner .report-file-card.is-docx.is-ready').filter(
      (card) =>
        Boolean(first.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING) &&
        (!after ||
          Boolean(card.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING)) &&
        !card.closest('.user-message__bubble'),
    );
  };
  if (operation === 'openDocument' || operation === 'downloadDocument') {
    if (!threadOpen || cid !== target.cid || turns.length <= target.count) return result('waiting');
    const row = turns[target.count];
    const question = row.querySelector('.user-message__bubble')?.textContent;
    if (
      !question ||
      (normalize(question) !== normalize(target.question) &&
        !normalize(question).startsWith(
          normalize(target.question) + '\n\n以下是我提供的材料摘录，请直接阅读正文。\n【',
        ))
    )
      return result('changed');
    const next = turns[target.count + 1];
    const group = rows.slice(rows.indexOf(row), next ? rows.indexOf(next) : undefined);
    const matches = cardsFor(group).filter((card) => cardName(card) === documentName);
    if (matches.length !== 1) return result('missing');
    if (operation === 'openDocument') {
      if (
        !matches[0].classList.contains('is-selected') ||
        !all('.draft-doc-topbar__title').some((title) =>
          [documentName, documentName.replace(/\.docx$/i, '')].includes(title.innerText.trim()),
        )
      )
        matches[0].click();
      return result('opened');
    }
    const bars = all('.draft-doc-topbar').filter((bar) => {
      const title = bar.querySelector('.draft-doc-topbar__title')?.innerText.trim();
      return title === documentName || title === documentName?.replace(/\.docx$/i, '');
    });
    const buttons = bars
      .flatMap((bar) => all('button,[role=button],.draft-doc-topbar__btn', bar))
      .filter((e) => e.innerText.trim() === '下载' && !e.matches(':disabled,[aria-disabled=true]'));
    if (buttons.length !== 1) return result('waiting');
    buttons[0].click();
    return result('downloading');
  }
  if (['reply', 'anchor', 'choose', 'resume'].includes(operation)) {
    if (!agent || !cid) return result('waiting');
    if (target.cid && target.cid !== cid) return result('changed');
    if (turns.length <= target.count) {
      if (
        operation === 'resume' &&
        turns.length === target.count &&
        target.round &&
        last &&
        (id === target.round ||
          normalize(last.querySelector('.user-message__bubble')?.textContent || '') ===
            target.previousQuestion) &&
        !blocked &&
        !exists('.chat-input .stop-btn,.message-list__pending') &&
        exists('.chat-input .tools-submit .send-btn')
      )
        return result('absent');
      return result(blocked ? 'blocked' : 'waiting');
    }
    const newer = turns[target.count + 1];
    if (newer && (!target.cid || operation === 'choose')) return result('changed');
    last = turns[target.count];
    id = last.getAttribute('data-round-id') || '';
    // Reloading replaces live round ids with history ids. The original thread, ordinal,
    // previous prompt and current prompt must still match when the id changes.
    if (target.round && turns[target.count - 1]?.getAttribute('data-round-id') !== target.round) {
      const prior = turns[target.count - 1]?.querySelector('.user-message__bubble')?.textContent;
      if (
        !target.previousQuestion ||
        !prior ||
        normalize(prior) !== normalize(target.previousQuestion)
      )
        return result('changed');
    }
    const bubble = last.querySelector('.user-message__bubble');
    if (!bubble) return result('waiting');
    if (normalize(bubble.textContent) !== normalize(target.question)) return result('changed');
    const group = rows.slice(rows.indexOf(last), newer ? rows.indexOf(newer) : undefined);
    const inTurn = (selector) => group.some((row) => exists(selector, row));
    const identity = { cid, round: id, count: target.count + 1 };
    if (operation === 'anchor' || operation === 'resume') return { state: 'anchored', ...identity };
    if (blocked || inTurn('.message-list__quota-block,.local-confirm-card'))
      return result('blocked');
    const panels = all(
      '.message-list__inner .ask-user-panel:not(.is-locked):not(.is-dismissed)',
    ).filter(
      (el) =>
        Boolean(last.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) &&
        !el.closest('.user-message__bubble'),
    );
    const panel = newer ? null : panels.at(-1);
    if (panel) {
      const strip = (e) => (e?.innerText || e?.getAttribute('aria-label') || '').trim();
      const actions = all('.ask-user-panel__actions', panel);
      if (actions.length !== 1) return result('blocked');
      const buttons = all('button,[role=button],.submit-btn:not(.is-submitted)', actions[0]);
      const inputs = Array.from(
        panel.querySelectorAll(
          'input[type=radio],input[type=checkbox],[role=radio],[role=checkbox]',
        ),
      ).filter((el) => visible(el) || visible(el.labels?.[0]));
      const confirm = buttons.filter(
        (el) =>
          el.matches('.submit-btn') ||
          /^(确定|确认|提交|继续|提交选择|确认选择|下一步)$/.test(strip(el)),
      );
      const tiles = all(
        '.selection-card,.ask-user-panel__option,.ask-user-panel__option-item,[role=option]',
        panel,
      );
      const controls = inputs.length ? inputs : tiles.length ? tiles : buttons;
      const labels = controls.map((el) =>
        strip(
          el.querySelector('.selection-card__body') || el.labels?.[0] || el.closest('label') || el,
        ),
      );
      const prompt = strip(
        panel.querySelector(
          '.ask-user-panel__question,.ask-user-panel__title,.ask-user-panel__header,legend,[role=heading]',
        ),
      );
      const groups = [];
      let start = 0;
      for (const section of all('.ask-user-section', panel)) {
        const set = controls.filter((el) => section.contains(el));
        if (!set.length || controls.indexOf(set[0]) !== start) return result('blocked');
        const title = strip(
          section.querySelector('.form-section-header__question,legend,[role=heading]'),
        );
        const hint = strip(
          section.querySelector('.form-section-header__hint,.form-section-header__badge'),
        );
        groups.push({
          prompt: title,
          start,
          count: set.length,
          multiple:
            set.some((el) => el.matches('input[type=checkbox],[role=checkbox]')) ||
            /多选|多个|多项/.test(hint) ||
            section.getAttribute('aria-multiselectable') === 'true',
        });
        start += set.length;
      }
      const multiple =
        groups.length > 1 ||
        groups.some((g) => g.multiple) ||
        inputs.some((el) => el.matches('input[type=checkbox],[role=checkbox]')) ||
        panel.getAttribute('aria-multiselectable') === 'true';
      if (
        !controls.length ||
        controls.length > 24 ||
        labels.some((label) => !label || label.length > 512) ||
        (groups.length ? start !== labels.length : new Set(labels).size !== labels.length) ||
        ((inputs.length || tiles.length) && confirm.length !== 1)
      )
        return result('blocked');
      if (operation !== 'choose')
        return { state: 'choice', ...identity, prompt, options: labels, multiple, groups };
      if (
        !choice ||
        choice.prompt !== prompt ||
        choice.multiple !== multiple ||
        (choice.groups ?? []).length !== groups.length ||
        groups.some((g, i) =>
          ['prompt', 'start', 'count', 'multiple'].some((k) => g[k] !== choice.groups[i][k]),
        ) ||
        JSON.stringify(choice.options) !== JSON.stringify(labels) ||
        !Array.isArray(choice.selected) ||
        !choice.selected.length ||
        (!multiple && choice.selected.length !== 1) ||
        groups.some((g) => {
          const n = choice.selected.filter((i) => i >= g.start && i < g.start + g.count).length;
          return !n || (!g.multiple && n !== 1);
        }) ||
        choice.selected.some(
          (n) =>
            !Number.isInteger(n) ||
            n < 0 ||
            n >= controls.length ||
            controls[n].matches(':disabled,[aria-disabled=true],.is-disabled'),
        )
      )
        return result('changedChoice');
      if (!inputs.length && !tiles.length) {
        controls[choice.selected[0]].click();
        return result('chosen');
      }
      const selected = (el) =>
        el.checked === true ||
        el.matches('[aria-checked=true],[aria-selected=true],.is-selected,.is-active');
      controls.forEach((el, i) => {
        const wanted = choice.selected.includes(i);
        const canToggle =
          groups.find((g) => i >= g.start && i < g.start + g.count)?.multiple ?? multiple;
        if ((canToggle || wanted) && selected(el) !== wanted) el.click();
      });
      // Submit only after the rendered selection matches the user's explicit selection.
      if (
        !controls.every((el, i) => selected(el) === choice.selected.includes(i)) ||
        confirm[0].matches(
          ':disabled,[aria-disabled=true],.submit-btn:not(.is-ready),.is-submitted',
        )
      )
        return result('selected');
      confirm[0].click();
      return result('chosen');
    }
    if (operation === 'choose') return result('changedChoice');
    if (
      inTurn(
        '.assistant-error-block,.dialogue-round-toolbar__complete.is-fail,.dialogue-round-toolbar__stopped-row',
      )
    )
      return result('failed');
    if (
      group.some((row) =>
        all('.ask-user-panel__actions', row).some(
          (el) => !el.closest('.ask-user-panel.is-locked,.ask-user-panel.is-dismissed'),
        ),
      )
    )
      return result('blocked');
    if (
      inTurn('.message-list__pending,.assistant-message__stream-dots') ||
      (!newer && exists('.chat-input .stop-btn'))
    )
      return result('waiting');
    const complete = !!newer || inTurn('.dialogue-round-toolbar__complete:not(.is-fail)');
    const idle =
      exists('.chat-input .tools-submit .send-btn') &&
      exists('.chat-input textarea:enabled,.chat-input [contenteditable=true]');
    if (!complete && (!idle || blocked)) return result(blocked ? 'blocked' : 'waiting');
    const answer = group
      .flatMap((row) => all('.assistant-message .assistant-message__text', row))
      .map((e) => e.innerText.trim())
      .filter(Boolean)
      .join('\n\n');
    const documents = [...new Set(cardsFor(group).map(cardName).filter(Boolean))];
    if ((!answer && !documents.length) || !id) return result(blocked ? 'blocked' : 'waiting');
    if (new TextEncoder().encode(answer).length > 256 * 1024) return result('oversize');
    return {
      state: complete ? 'done' : 'settling',
      cid,
      round: id,
      count: target.count + 1,
      answer: answer || documents.join('\n'),
      documents,
      suggestions: newer
        ? []
        : [
            ...new Set(
              all('.follow-up-chips__item')
                .filter((el) => {
                  const owner = el.closest('.message-list__round');
                  return owner
                    ? group.includes(owner)
                    : Boolean(
                        last.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING,
                      ) && !el.closest('aside,nav');
                })
                .map((el) => el.innerText.trim())
                .filter((s) => s && s.length <= 256),
            ),
          ].slice(0, 8),
    };
  }
  if (blocked) return result('blocked');
  if (!['fill', 'attach', 'uploads', 'canSend', 'send'].includes(operation))
    return result('layout');
  const priorText = last?.querySelector('.user-message__bubble')?.textContent;
  const previousMatches =
    id === target.round ||
    (target.previousQuestion &&
      priorText &&
      normalize(priorText) === normalize(target.previousQuestion));
  if (
    target.cid
      ? !agent || target.cid !== cid || !previousMatches || turns.length !== target.count
      : !home || rows.length
  )
    return result('changed');
  const rootSelector = home ? '.home-page' : '.chat-input';
  const root = all(rootSelector);
  if (root.length !== 1) return result('waiting');
  const editor = home ? '.main-input-area-input-textarea' : '.chat-input__textarea';
  const inputs = all(
    editor +
      ' textarea,textarea' +
      editor +
      ',.composer-inline-input [contenteditable=true],[contenteditable=true].composer-inline-input__editor',
    root[0],
  );
  const buttons = all(home ? '.send-btn-wrap .send-btn' : '.tools-submit .send-btn', root[0]);
  if (
    inputs.length !== 1 ||
    buttons.length !== 1 ||
    inputs[0].disabled ||
    inputs[0].getAttribute('aria-disabled') === 'true'
  )
    return result('waiting');
  const input = inputs[0];
  const value = () => (input.isContentEditable ? input.innerText.trim() : input.value);
  const cards = all('.single-file-item,.success-file-item,.el-upload-list__item', root[0]);
  const busyFiles = exists(
    '.upload-progress-container,.el-progress,.is-uploading,[aria-busy="true"]',
    root[0],
  );
  if (
    exists('.composer-inline-input__chip', root[0]) ||
    ((!names.length || operation === 'fill' || operation === 'attach') &&
      (cards.length || busyFiles || exists('.file-input-area .file-list-container', root[0])))
  )
    return result('dirty');
  if (operation === 'fill') {
    if (value() && value() !== target.question) return result('dirty');
    if (input.isContentEditable) input.textContent = target.question;
    else
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(
        input,
        target.question,
      );
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return result('filled');
  }
  if (value() !== target.question) return result('dirty');
  if (operation === 'attach') {
    const pickers = root[0].querySelectorAll(
      '.file-select-dropdown input[type=file],input[type=file]',
    );
    if (
      pickers.length !== 1 ||
      !files?.length ||
      pickers[0].disabled ||
      (files.length > 1 && !pickers[0].multiple)
    )
      return result('uploadFailed');
    const dt = new DataTransfer();
    for (const f of files) {
      const accepted = pickers[0].accept
        .toLowerCase()
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (
        accepted.length &&
        !accepted.some((rule) =>
          rule.startsWith('.')
            ? f.name.toLowerCase().endsWith(rule)
            : rule === f.mime || (rule.endsWith('/*') && f.mime.startsWith(rule.slice(0, -1))),
        )
      )
        return result('uploadFailed');
      dt.items.add(
        new File([Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))], f.name, { type: f.mime }),
      );
    }
    pickers[0].files = dt.files;
    pickers[0].dispatchEvent(new Event('change', { bubbles: true }));
    return result('attached');
  }
  if (names.length) {
    if (exists('.is-fail,.upload-error,.el-message--error', document))
      return result('uploadFailed');
    const completed = cards.filter((c) => !cards.some((other) => other !== c && c.contains(other)));
    if (
      busyFiles ||
      completed.length !== names.length ||
      !names.every((name) =>
        completed.some((c) =>
          [
            c,
            ...c.querySelectorAll(
              '[title],.single-file-name--preview,.el-upload-list__item-file-name',
            ),
          ].some((el) => el.title === name || el.textContent.trim() === name),
        ),
      )
    )
      return result('waiting');
    if (operation === 'uploads') return result('uploaded');
  }
  if (!buttons[0].matches('.is-ready') || buttons[0].matches(':disabled')) return result('waiting');
  if (operation === 'canSend') return result('armed');
  buttons[0].click();
  return result('sent');
}
