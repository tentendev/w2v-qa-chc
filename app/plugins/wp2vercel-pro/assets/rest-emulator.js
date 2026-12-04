(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else if (root && root.wp2vercelRest) {
    api.install(root, root.wp2vercelRest);
  }
})(typeof window === 'undefined' ? null : window, function () {
  'use strict';

  var PAGING = ['page', 'per_page', 'offset', 'order', 'orderby', 'search', 'include', 'exclude', 'lang', '_embed', '_fields', 'acf_format', 'context', '_locale'];

  function list(params, name) {
    var values = params.getAll(name).concat(params.getAll(name + '[]'));
    var out = [];
    values.forEach(function (value) {
      String(value).split(',').forEach(function (part) {
        part = part.trim();
        if (part !== '') {
          out.push(part);
        }
      });
    });
    return out;
  }

  function text(item, key) {
    var value = item[key];
    if (value && typeof value === 'object') {
      value = value.rendered;
    }
    return String(value || '').replace(/<[^>]*>/g, ' ').toLowerCase();
  }

  function extra(item, group, key) {
    var data = item.wp2vercel && item.wp2vercel[group];
    return data ? data[key] : undefined;
  }

  function matchesText(item, needle) {
    needle = needle.toLowerCase();
    return ['title', 'excerpt', 'content'].some(function (key) {
      return text(item, key).indexOf(needle) !== -1;
    });
  }

  function termNames(items, taxonomy) {
    var names = {};
    items.forEach(function (item) {
      var slugs = extra(item, 'terms', taxonomy) || [];
      var groups = (item._embedded && item._embedded['wp:term']) || [];
      groups.forEach(function (group) {
        (group || []).forEach(function (term) {
          if (term && slugs.indexOf(term.slug) !== -1) {
            names[term.slug] = String(term.name || '').toLowerCase();
          }
        });
      });
    });
    return names;
  }

  function digits(value) {
    return String(value || '').replace(/[^0-9]/g, '').slice(0, 8);
  }

  var RULES = {
    tax: function (items, values, arg) {
      return items.filter(function (item) {
        var slugs = extra(item, 'terms', arg) || [];
        return values.some(function (value) { return slugs.indexOf(value) !== -1; });
      });
    },
    'year-in': function (items, values, arg) {
      return items.filter(function (item) {
        return values.indexOf(String(item[arg] || '').slice(0, 4)) !== -1;
      });
    },
    'range-json': function (items, values, arg) {
      var range;
      try {
        range = JSON.parse(values.join(','));
      } catch (error) {
        return items;
      }
      var from = range && range.from ? String(range.from) + '0101' : '';
      var to = range && range.to ? String(range.to) + '1231' : '';
      if (from === '' && to === '') {
        return items;
      }
      return items.filter(function (item) {
        var date = digits(extra(item, 'meta', arg));
        if (date.length !== 8) {
          return false;
        }
        return (from === '' || date >= from) && (to === '' || date <= to);
      });
    },
    'term-search': function (items, values, arg) {
      var hits = termHits(items, values, arg);
      if (hits.length > 0) {
        return RULES.tax(items, hits, arg);
      }
      var needle = values.join(',').toLowerCase();
      return items.filter(function (item) { return matchesText(item, needle); });
    },
  };

  function termHits(items, values, arg) {
    var needle = values.join(',').toLowerCase();
    var names = termNames(items, arg);
    return Object.keys(names).filter(function (slug) { return names[slug].indexOf(needle) !== -1; });
  }

  function compare(orderby) {
    return function (a, b) {
      var left;
      var right;
      if (orderby === 'title') {
        left = text(a, 'title');
        right = text(b, 'title');
      } else if (orderby === 'id') {
        left = a.id;
        right = b.id;
      } else if (orderby === 'menu_order') {
        left = a.menu_order || 0;
        right = b.menu_order || 0;
      } else {
        left = String(a.date || '');
        right = String(b.date || '');
      }
      return left < right ? -1 : left > right ? 1 : 0;
    };
  }

  function strip(item) {
    var copy = {};
    Object.keys(item).forEach(function (key) {
      if (key !== 'wp2vercel') {
        copy[key] = item[key];
      }
    });
    return copy;
  }

  function answer(collection, entry, params, rules) {
    var items = (collection.items || []).slice();
    rules = rules || {};

    var include = list(params, 'include').map(Number);
    var exclude = list(params, 'exclude').map(Number);
    if (include.length > 0) {
      items = items.filter(function (item) { return include.indexOf(item.id) !== -1; });
    }
    if (exclude.length > 0) {
      items = items.filter(function (item) { return exclude.indexOf(item.id) === -1; });
    }
    var search = (params.get('search') || '').trim();
    if (search !== '') {
      items = items.filter(function (item) { return matchesText(item, search); });
    }
    var all = items;
    var termMatched = Object.keys(rules).some(function (name) {
      var values = list(params, name);
      return rules[name].kind === 'term-search' && values.length > 0 && termHits(all, values, rules[name].arg).length > 0;
    });
    Object.keys(rules).forEach(function (name) {
      var rule = rules[name];
      var values = list(params, name);
      if (termMatched && rule.kind === 'tax') {
        return;
      }
      if (values.length > 0 && rule.kind === 'term-search' && termMatched) {
        items = RULES.tax(items, termHits(all, values, rule.arg), rule.arg);
      } else if (values.length > 0 && RULES[rule.kind]) {
        items = RULES[rule.kind](items, values, rule.arg);
      }
    });
    Array.from(new Set(Array.from(params.keys()).map(function (key) { return key.replace(/\[\]$/, ''); }))).forEach(function (name) {
      if (rules[name] || PAGING.indexOf(name) !== -1 || !Array.isArray(items[0] && items[0][name])) {
        return;
      }
      var ids = list(params, name).map(Number);
      if (ids.length > 0) {
        items = items.filter(function (item) {
          return (item[name] || []).some(function (id) { return ids.indexOf(id) !== -1; });
        });
      }
    });

    var orderby = params.get('orderby') || entry.orderby || 'date';
    var order = (params.get('order') || entry.order || 'desc').toLowerCase();
    if (orderby === 'include' && include.length > 0) {
      items.sort(function (a, b) { return include.indexOf(a.id) - include.indexOf(b.id); });
    } else {
      items.sort(compare(orderby));
      if (order === 'desc') {
        items.reverse();
      }
    }

    var perPage = Math.min(100, Math.max(1, parseInt(params.get('per_page') || '10', 10) || 10));
    var page = Math.max(1, parseInt(params.get('page') || '1', 10) || 1);
    var offset = params.has('offset') ? Math.max(0, parseInt(params.get('offset'), 10) || 0) : (page - 1) * perPage;
    var total = items.length;
    var totalPages = Math.ceil(total / perPage);
    var headers = { 'Content-Type': 'application/json; charset=UTF-8', 'X-WP-Total': String(total), 'X-WP-TotalPages': String(totalPages) };
    if (page > 1 && page > totalPages) {
      return { status: 400, headers: { 'Content-Type': headers['Content-Type'] }, body: { code: 'rest_post_invalid_page_number', message: 'The page number requested is larger than the number of pages available.', data: { status: 400 } } };
    }
    return { status: 200, headers: headers, body: items.slice(offset, offset + perPage).map(strip) };
  }

  function route(url, base) {
    var parsed;
    var home;
    try {
      home = new URL(base);
      parsed = new URL(url, home);
    } catch (error) {
      return null;
    }
    if (parsed.origin !== home.origin) {
      return null;
    }
    var rest = parsed.searchParams.get('rest_route');
    if (rest) {
      return rest.replace(/\/+$/, '') || null;
    }
    var at = parsed.pathname.indexOf('/wp-json/');
    if (at === -1) {
      return null;
    }
    return parsed.pathname.slice(at + 8).replace(/\/+$/, '') || null;
  }

  function pick(manifest, path, params, documentLanguage) {
    var language = params.get('lang') || String(documentLanguage || '').toLowerCase().split('-')[0];
    var candidates = (manifest.collections || []).filter(function (entry) { return entry.route === path; });
    var match = candidates.filter(function (entry) {
      return Object.keys(entry.match || {}).every(function (key) {
        var wanted = key === 'lang' ? language : params.get(key);
        return String(wanted || '') === String(entry.match[key]);
      });
    });
    return match[0] || null;
  }

  function forwardUrl(url, method, base, forward) {
    if (!forward || !forward.endpoint || ['GET', 'HEAD', 'OPTIONS'].indexOf(String(method || 'GET').toUpperCase()) !== -1) {
      return null;
    }
    var parsed;
    var home;
    try {
      home = new URL(base);
      parsed = new URL(url, home);
    } catch (error) {
      return null;
    }
    if (parsed.origin !== home.origin) {
      return null;
    }
    var prefix = String(forward.rest || '/wp-json').replace(/\/+$/, '');
    var path = null;
    var rest = parsed.searchParams.get('rest_route');
    if (rest) {
      path = prefix + '/' + rest.replace(/^\/+/, '');
      parsed.searchParams.delete('rest_route');
    } else if (parsed.pathname === prefix || parsed.pathname.indexOf(prefix + '/') === 0) {
      path = parsed.pathname;
    }
    if (path === null) {
      return null;
    }
    var query = parsed.searchParams.toString();
    return forward.endpoint + '?' + (forward.param || 'w2v_path') + '=' + encodeURIComponent(path) + (query ? '&' + query : '');
  }

  function install(window, config) {
    var original = window.fetch ? window.fetch.bind(window) : null;
    var manifestPromise = null;
    var files = {};

    function load(url) {
      return original(url, { credentials: 'same-origin' }).then(function (response) {
        if (!response.ok) {
          throw new Error('HTTP ' + response.status);
        }
        return response.json();
      });
    }

    function resolve(url, method) {
      if (!original || !config.manifest || String(method || 'GET').toUpperCase() !== 'GET') {
        return null;
      }
      var path = route(url, window.location.href);
      if (path === null) {
        return null;
      }
      var params = new URL(url, window.location.href).searchParams;
      manifestPromise = manifestPromise || load(config.manifest);
      return manifestPromise.then(function (manifest) {
        var entry = pick(manifest, path, params, window.document.documentElement.lang);
        if (!entry) {
          return null;
        }
        files[entry.file] = files[entry.file] || load(entry.file);
        return files[entry.file].then(function (collection) {
          return answer(collection, entry, params, (manifest.params || {})[path]);
        });
      }).catch(function () {
        return null;
      });
    }

    if (original) {
      window.fetch = function (input, init) {
        var url = typeof input === 'string' ? input : input && input.url;
        var method = (init && init.method) || (input && input.method) || 'GET';
        var forwarded = url ? forwardUrl(url, method, window.location.href, config.forward) : null;
        if (forwarded) {
          return original(typeof input === 'string' || !window.Request ? forwarded : new window.Request(forwarded, input), init);
        }
        var pending = url ? resolve(url, method) : null;
        if (!pending) {
          return original(input, init);
        }
        return pending.then(function (result) {
          if (!result) {
            return original(input, init);
          }
          return new window.Response(JSON.stringify(result.body), { status: result.status, headers: result.headers });
        });
      };
    }

    var XHR = window.XMLHttpRequest;
    if (!XHR) {
      return;
    }
    var open = XHR.prototype.open;
    var send = XHR.prototype.send;
    XHR.prototype.open = function (method, url) {
      var forwarded = forwardUrl(url, method, window.location.href, config.forward);
      var args = Array.prototype.slice.call(arguments);
      if (forwarded) {
        args[1] = forwarded;
      }
      this.__wp2vercel = { method: method, url: args[1] };
      return open.apply(this, args);
    };
    XHR.prototype.send = function () {
      var xhr = this;
      var args = arguments;
      var request = xhr.__wp2vercel;
      var pending = request ? resolve(request.url, request.method) : null;
      if (!pending) {
        return send.apply(xhr, args);
      }
      pending.then(function (result) {
        if (!result) {
          send.apply(xhr, args);
          return;
        }
        var body = JSON.stringify(result.body);
        var raw = Object.keys(result.headers).map(function (name) { return name.toLowerCase() + ': ' + result.headers[name]; }).join('\r\n');
        var define = function (name, value) { Object.defineProperty(xhr, name, { configurable: true, get: function () { return value; } }); };
        define('readyState', 4);
        define('status', result.status);
        define('statusText', result.status === 200 ? 'OK' : 'Bad Request');
        define('responseURL', new URL(request.url, window.location.href).href);
        define('responseText', body);
        define('response', xhr.responseType === 'json' ? result.body : body);
        xhr.getAllResponseHeaders = function () { return raw + '\r\n'; };
        xhr.getResponseHeader = function (name) {
          var key = Object.keys(result.headers).find(function (header) { return header.toLowerCase() === String(name).toLowerCase(); });
          return key ? result.headers[key] : null;
        };
        ['readystatechange', 'load', 'loadend'].forEach(function (type) {
          xhr.dispatchEvent(new window.Event(type));
        });
      });
    };
  }

  return { answer: answer, route: route, pick: pick, install: install, forwardUrl: forwardUrl };
});
