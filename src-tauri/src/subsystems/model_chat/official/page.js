function zhihePage(operation, target, names = [], files = null, documentName = null) {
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
  const last = turns.at(-1);
  const id = last?.getAttribute('data-round-id') || '';
  const blocked = exists(
    '.agent-paywall__header-text,[aria-modal="true"],.el-overlay-dialog,.capsule-gate-dialog',
  );
  const normalize = (value) => value.replace(/\r\n?/g, '\n').trim();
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
  if (operation === 'reply') {
    if (!agent || !cid) return result('waiting');
    if (target.cid && target.cid !== cid) return result('changed');
    if (turns.length <= target.count) return result(blocked ? 'blocked' : 'waiting');
    if (turns.length !== target.count + 1) return result('changed');
    // Reloading replaces live round ids with history ids. The original thread, ordinal,
    // previous prompt and current prompt must still match when the id changes.
    if (target.round && turns.at(-2)?.getAttribute('data-round-id') !== target.round) {
      const prior = turns.at(-2)?.querySelector('.user-message__bubble')?.textContent;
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
    const group = rows.slice(rows.indexOf(last));
    const inTurn = (selector) => group.some((row) => exists(selector, row));
    if (
      inTurn(
        '.assistant-error-block,.dialogue-round-toolbar__complete.is-fail,.dialogue-round-toolbar__stopped-row',
      )
    )
      return result('failed');
    if (inTurn('.message-list__quota-block,.ask-user-panel__actions,.local-confirm-card'))
      return result('blocked');
    if (
      inTurn('.message-list__pending,.assistant-message__stream-dots') ||
      exists('.chat-input .stop-btn')
    )
      return result('waiting');
    const complete = inTurn('.dialogue-round-toolbar__complete:not(.is-fail)');
    const idle =
      exists('.chat-input .tools-submit .send-btn') &&
      exists(
        '.chat-input .chat-input__textarea textarea:enabled,.chat-input textarea.chat-input__textarea:enabled',
      );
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
      count: turns.length,
      answer: answer || documents.join('\n'),
      documents,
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
  const inputs = all(editor + ' textarea,textarea' + editor, root[0]);
  const buttons = all(home ? '.send-btn-wrap .send-btn' : '.tools-submit .send-btn', root[0]);
  if (inputs.length !== 1 || buttons.length !== 1 || inputs[0].disabled) return result('waiting');
  const input = inputs[0];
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
    if (input.value && input.value !== target.question) return result('dirty');
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    set.call(input, target.question);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return result('filled');
  }
  if (input.value !== target.question) return result('dirty');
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
