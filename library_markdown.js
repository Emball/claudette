// Render Marked's tokens into the archived reader using a fixed set of DOM elements.
const markdownEntityDecoder = document.createElement('textarea');
const markdownContainers = {
  paragraph: 'p',
  blockquote: 'blockquote',
  strong: 'strong',
  em: 'em',
  del: 'del',
};

function markdownText(value) {
  if (!value.includes('&')) return value;
  // Only decode entities in a detached text field. Escape every possible tag opener.
  markdownEntityDecoder.innerHTML = value.replaceAll('<', '&lt;');
  return markdownEntityDecoder.value;
}

function markdownLink(href) {
  try {
    const url = new URL(markdownText(href));
    if (['http:', 'https:', 'mailto:'].includes(url.protocol)) return url.href;
  } catch {
    // A relative or malformed link has no original page context in the archive.
  }
  return null;
}

function setMarkdownLink(link, href, title) {
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  if (title) link.title = markdownText(title);
}

function renderMarkdownLink(token) {
  const href = markdownLink(token.href);
  const element = document.createElement(href ? 'a' : 'span');
  if (href) setMarkdownLink(element, href, token.title);
  renderMarkdownTokens(element, token.tokens);
  return element;
}

function renderMarkdownImage(token) {
  const label = markdownText(token.text) || 'Image';
  const source = markdownText(token.href);
  if (/^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,[a-z0-9+/=]+$/i.test(source)) {
    const image = document.createElement('img');
    image.alt = label;
    image.src = source;
    image.loading = 'lazy';
    return image;
  }
  // The reader only loads data already in the archive. Hosted images can be opened on demand.
  const href = markdownLink(source);
  const element = document.createElement(href ? 'a' : 'span');
  if (href) setMarkdownLink(element, href, token.title);
  element.textContent = `Image: ${label}`;
  return element;
}

function renderMarkdownTable(token) {
  const wrapper = document.createElement('div');
  wrapper.className = 'archive-table';
  const table = document.createElement('table');
  const head = document.createElement('thead');
  const body = document.createElement('tbody');
  const renderRow = (parent, cells, tag) => {
    const row = document.createElement('tr');
    for (const cell of cells) {
      const element = document.createElement(tag);
      if (tag === 'th') element.scope = 'col';
      if (cell.align) element.style.textAlign = cell.align;
      renderMarkdownTokens(element, cell.tokens);
      row.append(element);
    }
    parent.append(row);
  };
  renderRow(head, token.header, 'th');
  for (const row of token.rows) renderRow(body, row, 'td');
  table.append(head, body);
  wrapper.append(table);
  return wrapper;
}

function renderMarkdownList(token) {
  const list = document.createElement(token.ordered ? 'ol' : 'ul');
  if (token.ordered && token.start !== 1) list.start = token.start;
  for (const item of token.items) {
    const row = document.createElement('li');
    if (item.task) row.className = 'archive-task';
    renderMarkdownTokens(row, item.tokens);
    list.append(row);
  }
  return list;
}

function archiveCode(text) {
  const pre = document.createElement('pre');
  const code = document.createElement('code');
  code.textContent = text;
  pre.append(code);
  return pre;
}

function renderMarkdownTokens(parent, tokens) {
  for (const token of tokens) {
    if (Object.hasOwn(markdownContainers, token.type) || token.type === 'heading') {
      // Keep the chat title as the page's primary heading.
      const tag = token.type === 'heading' ? `h${Math.min(6, token.depth + 1)}` : markdownContainers[token.type];
      const element = document.createElement(tag);
      renderMarkdownTokens(element, token.tokens);
      parent.append(element);
      continue;
    }

    switch (token.type) {
      case 'space':
      case 'def':
        break;
      case 'code':
        parent.append(archiveCode(token.text));
        break;
      case 'codespan': {
        const code = document.createElement('code');
        code.textContent = token.text;
        parent.append(code);
        break;
      }
      case 'list':
        parent.append(renderMarkdownList(token));
        break;
      case 'table':
        parent.append(renderMarkdownTable(token));
        break;
      case 'br':
      case 'hr':
        parent.append(document.createElement(token.type));
        break;
      case 'checkbox': {
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.disabled = true;
        checkbox.checked = token.checked;
        parent.append(checkbox, document.createTextNode(' '));
        break;
      }
      case 'link':
        parent.append(renderMarkdownLink(token));
        break;
      case 'image':
        parent.append(renderMarkdownImage(token));
        break;
      case 'html':
        parent.append(document.createTextNode(token.text));
        break;
      default:
        if (token.tokens) renderMarkdownTokens(parent, token.tokens);
        else parent.append(document.createTextNode(markdownText(token.text ?? token.raw ?? '')));
    }
  }
}

function appendArchiveMarkdown(parent, text) {
  if (typeof text !== 'string' || !text) return;
  const content = document.createElement('div');
  content.className = 'archive-markdown';
  try {
    renderMarkdownTokens(content, marked.lexer(text, { gfm: true }));
  } catch (err) {
    console.warn('[library chat] Markdown rendering failed:', err.message);
    content.classList.add('archive-verbatim');
    content.textContent = text;
  }
  parent.append(content);
}
