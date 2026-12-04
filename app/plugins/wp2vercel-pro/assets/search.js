(function () {
  'use strict';

  const config = window.wp2vercelSearch;
  if (!config || !config.index) {
    return;
  }

  const labels = config.labels || {};
  const MAX_RESULTS = 20;
  const SNIPPET = 140;
  const pageLanguage = (document.documentElement.lang || '').toLowerCase();
  let index = null;
  let loading = null;
  let dialog = null;
  let input = null;
  let list = null;
  let status = null;
  let opener = null;

  const STYLE = [
    '.wp2v-search{position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.45);display:flex;align-items:flex-start;justify-content:center;padding:8vh 16px 16px}',
    '.wp2v-search[hidden]{display:none}',
    '.wp2v-search__panel{background:#fff;color:#1d2327;border-radius:8px;box-shadow:0 12px 40px rgba(0,0,0,.3);width:100%;max-width:640px;max-height:80vh;display:flex;flex-direction:column;font:16px/1.5 system-ui,sans-serif}',
    '.wp2v-search__bar{display:flex;gap:8px;padding:12px;border-bottom:1px solid #dcdcde}',
    '.wp2v-search__input{flex:1;font:inherit;padding:8px 10px;border:1px solid #8c8f94;border-radius:4px;background:#fff;color:inherit}',
    '.wp2v-search__close{font:inherit;padding:8px 12px;border:1px solid #8c8f94;border-radius:4px;background:#f6f7f7;color:inherit;cursor:pointer}',
    '.wp2v-search__status{margin:0;padding:8px 14px;color:#50575e;font-size:14px}',
    '.wp2v-search__list{list-style:none;margin:0;padding:0 0 8px;overflow:auto}',
    '.wp2v-search__list a{display:block;padding:10px 14px;color:inherit;text-decoration:none}',
    '.wp2v-search__list a:hover,.wp2v-search__list a:focus{background:#f0f6fc;outline:none}',
    '.wp2v-search__title{display:block;font-weight:600;color:#135e96}',
    '.wp2v-search__text{display:block;font-size:14px;color:#50575e}',
    '.wp2v-search mark{background:#fcf0c3;color:inherit}',
  ].join('');

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) {
      element.className = className;
    }
    if (text) {
      element.textContent = text;
    }
    return element;
  }

  function loadIndex() {
    if (!loading) {
      loading = fetch(config.index, { credentials: 'omit' })
        .then(function (response) {
          if (!response.ok) {
            throw new Error(String(response.status));
          }
          return response.json();
        })
        .then(function (entries) {
          const all = entries.map(function (entry) {
            return { title: entry.t || '', url: entry.u || '/', text: entry.x || '', language: entry.l || '', lowTitle: (entry.t || '').toLowerCase(), lowText: (entry.x || '').toLowerCase() };
          });
          const inLanguage = all.filter(function (entry) { return entry.language === '' || entry.language === pageLanguage; });
          index = inLanguage.length > 0 ? inLanguage : all;
          return index;
        })
        .catch(function (error) {
          loading = null;
          throw error;
        });
    }
    return loading;
  }

  function terms(query) {
    return query.toLowerCase().split(/\s+/).filter(Boolean);
  }

  function occurrences(haystack, needle) {
    let count = 0;
    let position = haystack.indexOf(needle);
    while (position !== -1 && count < 20) {
      count += 1;
      position = haystack.indexOf(needle, position + needle.length);
    }
    return count;
  }

  function search(query) {
    const wanted = terms(query);
    if (wanted.length === 0) {
      return [];
    }
    const hits = [];
    index.forEach(function (entry) {
      let score = 0;
      for (let i = 0; i < wanted.length; i += 1) {
        const inTitle = occurrences(entry.lowTitle, wanted[i]);
        const inText = occurrences(entry.lowText, wanted[i]);
        if (inTitle + inText === 0) {
          return;
        }
        score += inTitle * 8 + inText;
      }
      hits.push({ entry: entry, score: score });
    });
    hits.sort(function (a, b) { return b.score - a.score; });
    return hits.slice(0, MAX_RESULTS).map(function (hit) { return hit.entry; });
  }

  function highlighted(text, wanted, className) {
    const holder = node('span', className);
    const low = text.toLowerCase();
    let cursor = 0;
    while (cursor < text.length) {
      let next = -1;
      let length = 0;
      wanted.forEach(function (term) {
        const found = low.indexOf(term, cursor);
        if (found !== -1 && (next === -1 || found < next)) {
          next = found;
          length = term.length;
        }
      });
      if (next === -1) {
        break;
      }
      holder.appendChild(document.createTextNode(text.slice(cursor, next)));
      holder.appendChild(node('mark', '', text.slice(next, next + length)));
      cursor = next + length;
    }
    holder.appendChild(document.createTextNode(text.slice(cursor)));
    return holder;
  }

  function snippet(entry, wanted) {
    let first = -1;
    wanted.forEach(function (term) {
      const found = entry.lowText.indexOf(term);
      if (found !== -1 && (first === -1 || found < first)) {
        first = found;
      }
    });
    const start = Math.max(0, first - 40);
    const piece = entry.text.slice(start, start + SNIPPET);
    return (start > 0 ? '…' : '') + piece + (start + SNIPPET < entry.text.length ? '…' : '');
  }

  function show(query) {
    const wanted = terms(query);
    list.replaceChildren();
    if (wanted.length === 0) {
      status.textContent = '';
      return;
    }
    loadIndex()
      .then(function () {
        if (input.value !== query) {
          return;
        }
        const results = search(query);
        status.textContent = results.length === 0
          ? (labels.empty || 'No pages match your search.')
          : results.length === 1
            ? (labels.one || '1 result')
            : (labels.count || '%d results').replace('%d', String(results.length));
        results.forEach(function (entry) {
          const item = node('li');
          const link = node('a');
          link.href = entry.url;
          link.appendChild(highlighted(entry.title || entry.url, wanted, 'wp2v-search__title'));
          link.appendChild(highlighted(snippet(entry, wanted), wanted, 'wp2v-search__text'));
          item.appendChild(link);
          list.appendChild(item);
        });
      })
      .catch(function () {
        status.textContent = labels.failed || 'Search is not available right now.';
      });
  }

  function close() {
    if (!dialog || dialog.hidden) {
      return;
    }
    dialog.hidden = true;
    if (opener && document.contains(opener)) {
      opener.focus();
    }
  }

  function build() {
    document.head.appendChild(node('style', '', STYLE));
    dialog = node('div', 'wp2v-search');
    dialog.hidden = true;
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', labels.title || 'Search');

    const panel = node('div', 'wp2v-search__panel');
    const bar = node('div', 'wp2v-search__bar');
    input = node('input', 'wp2v-search__input');
    input.type = 'search';
    input.placeholder = labels.placeholder || '';
    input.setAttribute('aria-label', labels.title || 'Search');
    const closeButton = node('button', 'wp2v-search__close', labels.close || 'Close');
    closeButton.type = 'button';
    status = node('p', 'wp2v-search__status');
    status.setAttribute('role', 'status');
    list = node('ul', 'wp2v-search__list');

    bar.appendChild(input);
    bar.appendChild(closeButton);
    panel.appendChild(bar);
    panel.appendChild(status);
    panel.appendChild(list);
    dialog.appendChild(panel);
    document.body.appendChild(dialog);

    let timer = null;
    input.addEventListener('input', function () {
      window.clearTimeout(timer);
      timer = window.setTimeout(function () { show(input.value); }, 120);
    });
    closeButton.addEventListener('click', close);
    dialog.addEventListener('click', function (event) {
      if (event.target === dialog) {
        close();
      }
    });
    document.addEventListener('keydown', function (event) {
      if (dialog.hidden) {
        return;
      }
      if (event.key === 'Escape') {
        close();
      }
      if (event.key === 'Tab') {
        keepFocusInside(event);
      }
    });
  }

  function keepFocusInside(event) {
    const stops = Array.prototype.slice.call(dialog.querySelectorAll('input, button, a[href]'));
    const first = stops[0];
    const last = stops[stops.length - 1];
    const active = document.activeElement;
    if (!dialog.contains(active)) {
      event.preventDefault();
      first.focus();
    } else if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function open(query, from) {
    if (!dialog) {
      build();
    }
    opener = from || document.activeElement;
    dialog.hidden = false;
    input.value = query || '';
    input.focus();
    show(input.value);
  }

  function searchField(form) {
    return form.querySelector('input[name="s"]');
  }

  document.addEventListener('submit', function (event) {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) {
      return;
    }
    const field = searchField(form);
    if (!field) {
      return;
    }
    event.preventDefault();
    open(field.value, field);
  });

  document.addEventListener('focusin', function (event) {
    if (event.target instanceof HTMLInputElement && event.target.name === 's') {
      loadIndex().catch(function () {});
    }
  });

  const initial = new URLSearchParams(window.location.search).get('s');
  if (initial) {
    const start = function () { open(initial, null); };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', start);
    } else {
      start();
    }
  }
})();
