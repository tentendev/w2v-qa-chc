'use strict';

const crypto = require('node:crypto');

const CONFIG = {"tooLarge":"The files are too large. Send at most 4 MB in total.","unreachable":"Sorry, the message could not be sent. Please try again later."};
const MAX_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 25000;
const METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'];
const PATH_PARAM = 'w2v_path';
const BLOCKED = /^\/(?:.*\/)?(?:wp-login\.php|xmlrpc\.php|wp-cron\.php|wp-signup\.php|wp-activate\.php|wp-trackback\.php|wp-admin\/(?!(?:admin-ajax|admin-post)\.php$).*)$/i;
const REQUEST_HEADERS = ['content-type', 'accept', 'accept-language', 'user-agent', 'x-requested-with'];
const RESPONSE_HEADERS = ['content-type', 'retry-after'];
const TEXT = /^(?:text\/|application\/(?:json|javascript|xml|[a-z0-9.+-]+\+json|[a-z0-9.+-]+\+xml))/i;
const PRIVATE_COOKIE = /^(?:wordpress_|wp-settings|wp_lang$|wordpressuser_|wordpresspass_|wp-postpass_)/i;

function send(res, status, code, message) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=UTF-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify({ code: code, message: message, data: { status: status } }));
}

function header(headers, name) {
  const value = headers[name];
  return Array.isArray(value) ? value.join(', ') : String(value || '');
}

function clientIp(headers) {
  const candidates = [header(headers, 'x-vercel-forwarded-for'), header(headers, 'x-real-ip'), header(headers, 'x-forwarded-for')];
  for (const candidate of candidates) {
    const first = candidate.split(',')[0].trim();
    if (first !== '') {
      return first;
    }
  }
  return '';
}

function sameOrigin(headers) {
  const origin = header(headers, 'origin');
  if (origin === '') {
    return true;
  }
  try {
    return new URL(origin).host.toLowerCase() === header(headers, 'host').toLowerCase();
  } catch (error) {
    return false;
  }
}

function rawParam(search, name) {
  for (const part of search.replace(/^\?/, '').split('&')) {
    const at = part.indexOf('=');
    if (at !== -1 && part.slice(0, at) === name) {
      return part.slice(at + 1);
    }
  }
  return null;
}

function safePath(path) {
  let decoded;
  try {
    decoded = decodeURIComponent(path);
  } catch (error) {
    return false;
  }
  return !/[\x00-\x1f\x7f\\]/.test(decoded) && !/(?:^|\/)\.\.?(?:\/|$)/.test(decoded) && !/^\/api\//i.test(decoded) && !BLOCKED.test(decoded);
}

function targetPath(url) {
  const at = url.indexOf('?');
  const pathname = at === -1 ? url : url.slice(0, at);
  const search = at === -1 ? '' : url.slice(at + 1);
  const raw = rawParam(search, PATH_PARAM);
  let path;
  if (raw === null) {
    path = pathname;
  } else {
    try {
      path = decodeURIComponent(raw);
    } catch (error) {
      return null;
    }
  }
  if (!/^\/(?!\/)[^?#]*$/.test(path) || /[\x00-\x1f\x7f\\]/.test(path) || !safePath(path)) {
    return null;
  }
  const rest = search.split('&').filter(function (part) { return part !== '' && part.split('=')[0] !== PATH_PARAM; }).join('&');
  return path + (rest === '' ? '' : '?' + rest);
}

function resolve(wordpress, path) {
  let target;
  try {
    target = new URL(wordpress + path);
  } catch (error) {
    return null;
  }
  const base = new URL(wordpress);
  if (target.origin !== base.origin || !target.pathname.startsWith(base.pathname.replace(/\/+$/, '') + '/') || !safePath(target.pathname)) {
    return null;
  }
  return target;
}

function sign(secret, timestamp, method, host, path, ip) {
  return 'sha256=' + crypto.createHmac('sha256', secret).update([timestamp, method, host.toLowerCase(), path, ip].join('\n')).digest('hex');
}

function readBody(req) {
  return new Promise(function (resolve, reject) {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', function (chunk) {
      size += chunk.length;
      if (size > MAX_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) {
        chunks.push(chunk);
      }
    });
    req.on('end', function () {
      if (tooLarge) {
        reject(new Error('too_large'));
        return;
      }
      resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

function wordpressOrigin() {
  const value = String(process.env.WP2VERCEL_FORM_ORIGIN || '').trim().replace(/\/+$/, '');
  return /^https:\/\/[a-z0-9.-]+(?::\d{1,5})?(?:\/[^\s?#]*)?$/i.test(value) ? value : '';
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function rewrite(text, from, to) {
  let output = text;
  const toHost = to.replace(/^https?:\/\//i, '');
  for (const origin of from) {
    const host = origin.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    if (host === '') {
      continue;
    }
    const plain = new RegExp('(https?:)?(\\\\?/\\\\?/)' + escapeRegExp(host).replace(/\//g, '\\\\?/') + '(?![\\w.-])', 'gi');
    output = output.replace(plain, function (match, scheme, slashes) {
      const escaped = slashes.indexOf('\\') !== -1;
      const value = (scheme ? 'https:' : '') + '//' + toHost;
      return escaped ? value.replace(/\//g, '\\/') : value;
    });
    const encoded = new RegExp('(https?%3A)?%2F%2F' + escapeRegExp(encodeURIComponent(host)) + '(?![\\w.-])', 'gi');
    output = output.replace(encoded, function (match, scheme) {
      return (scheme ? 'https%3A' : '') + '%2F%2F' + encodeURIComponent(toHost);
    });
  }
  return output;
}

function setCookies(answer) {
  const values = typeof answer.headers.getSetCookie === 'function' ? answer.headers.getSetCookie() : [];
  return values.filter(function (cookie) {
    return !PRIVATE_COOKIE.test(cookie.split('=')[0].trim());
  }).map(function (cookie) {
    return cookie.replace(/;\s*domain=[^;]*/ig, '');
  });
}

async function handler(req, res) {
  const method = String(req.method || '').toUpperCase();
  if (METHODS.indexOf(method) === -1) {
    return send(res, 404, 'rest_no_route', 'Not found.');
  }
  const wordpress = wordpressOrigin();
  const secret = process.env.WP2VERCEL_FORM_SECRET || '';
  const host = header(req.headers, 'host').toLowerCase();
  if (wordpress === '' || secret === '' || new URL(wordpress).host.toLowerCase() === host) {
    return send(res, 503, 'wp2vercel_not_configured', 'Forms are not set up on this site yet.');
  }
  if (!sameOrigin(req.headers)) {
    return send(res, 403, 'wp2vercel_origin', 'This form can only be sent from this site.');
  }
  const path = targetPath(req.url || '/');
  const target = path === null ? null : resolve(wordpress, path);
  if (target === null) {
    return send(res, 404, 'rest_no_route', 'Not found.');
  }
  const tooLarge = CONFIG.tooLarge || 'The files are too large. Send at most 4 MB in total.';
  if (Number(header(req.headers, 'content-length') || 0) > MAX_BYTES) {
    return send(res, 413, 'wp2vercel_too_large', tooLarge);
  }
  let body;
  try {
    body = await readBody(req);
  } catch (error) {
    return send(res, 413, 'wp2vercel_too_large', tooLarge);
  }

  const publicOrigin = 'https://' + host;
  const headers = {};
  for (const name of REQUEST_HEADERS) {
    const value = header(req.headers, name);
    if (value !== '') {
      headers[name] = value;
    }
  }
  for (const name of ['origin', 'referer']) {
    const value = header(req.headers, name);
    if (value !== '') {
      headers[name] = rewrite(value, [publicOrigin], new URL(wordpress).origin);
    }
  }
  const cookies = header(req.headers, 'cookie').split(';').map(function (part) { return part.trim(); }).filter(function (part) {
    return part !== '' && !PRIVATE_COOKIE.test(part.split('=')[0]);
  });
  if (cookies.length > 0) {
    headers.cookie = cookies.join('; ');
  }
  const ip = clientIp(req.headers);
  const timestamp = String(Math.floor(Date.now() / 1000));
  headers['x-wp2vercel-timestamp'] = timestamp;
  headers['x-wp2vercel-client-ip'] = ip;
  headers['x-wp2vercel-signature'] = sign(secret, timestamp, method, target.host, target.pathname + target.search, ip);

  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(); }, TIMEOUT_MS);
  let answer;
  try {
    answer = await fetch(target, {
      method: method,
      headers: headers,
      body: body.length > 0 ? body : undefined,
      redirect: 'manual',
      signal: controller.signal,
    });
  } catch (error) {
    return send(res, 502, 'wp2vercel_unreachable', CONFIG.unreachable || 'The form could not be sent right now. Please try again later.');
  } finally {
    clearTimeout(timer);
  }

  const replaced = [wordpress, String(process.env.WP2VERCEL_FORM_HOME || '').trim()].filter(Boolean);
  res.statusCode = answer.status;
  res.setHeader('Cache-Control', 'no-store');
  for (const name of RESPONSE_HEADERS) {
    const value = answer.headers.get(name);
    if (value) {
      res.setHeader(name, value);
    }
  }
  const location = answer.headers.get('location');
  if (location) {
    res.setHeader('Location', rewrite(location, replaced, publicOrigin));
  }
  const cookiesBack = setCookies(answer);
  if (cookiesBack.length > 0) {
    res.setHeader('Set-Cookie', cookiesBack);
  }
  const raw = Buffer.from(await answer.arrayBuffer());
  if (TEXT.test(answer.headers.get('content-type') || '')) {
    return res.end(rewrite(raw.toString('utf8'), replaced, publicOrigin));
  }
  return res.end(raw);
}

module.exports = handler;
module.exports.targetPath = targetPath;
module.exports.resolve = resolve;
module.exports.sign = sign;
module.exports.rewrite = rewrite;
module.exports.clientIp = clientIp;
module.exports.sameOrigin = sameOrigin;
