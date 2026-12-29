"use strict";

const http = require("node:http");
const https = require("node:https");
const zlib = require("node:zlib");
const crypto = require("node:crypto");

const DEFAULT_TIMEOUT_MS = 90000;
const MAX_REDIRECTS = 5;
const MAX_BODY_BYTES = 100 * 1024 * 1024;
const NOT_SENT_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"]);

const httpKeepAliveAgent = new http.Agent({ keepAlive: true, maxSockets: 16, maxFreeSockets: 8, keepAliveMsecs: 5000 });
const httpsKeepAliveAgent = new https.Agent({ keepAlive: true, maxSockets: 16, maxFreeSockets: 8, keepAliveMsecs: 5000 });

function pickAgent(target) {
  const host = target.hostname;
  if (host === "127.0.0.1" || host === "localhost" || host === "::1") return undefined;
  return target.protocol === "https:" ? httpsKeepAliveAgent : httpKeepAliveAgent;
}

function encodeMultipart(fields = {}, file) {
  const boundary = `----qhdesk${crypto.randomBytes(16).toString("hex")}`;
  const quote = (value) => String(value).replace(/["\r\n]/g, "_");
  const chunks = [Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${quote(file.field)}"; filename="${quote(file.fileName)}"\r\n`
    + `Content-Type: ${quote(file.mimeType)}\r\n\r\n`
  ), file.buffer, Buffer.from("\r\n")];
  for (const [name, value] of Object.entries(fields)) {
    if (!value) continue;
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${quote(name)}"\r\n\r\n${value}\r\n`));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { contentType: `multipart/form-data; boundary=${boundary}`, body: Buffer.concat(chunks) };
}

function buildResponse(res, raw) {
  const encoding = String(res.headers["content-encoding"] || "").toLowerCase();
  const limit = { maxOutputLength: MAX_BODY_BYTES };
  let body = raw;
  if (encoding === "gzip") body = zlib.gunzipSync(raw, limit);
  else if (encoding === "deflate") body = zlib.inflateSync(raw, limit);
  else if (encoding === "br") body = zlib.brotliDecompressSync(raw, limit);
  return {
    status: res.statusCode,
    ok: res.statusCode >= 200 && res.statusCode < 300,
    headers: {
      get: (name) => {
        const value = res.headers[String(name).toLowerCase()];
        return Array.isArray(value) ? value.join(", ") : value ?? null;
      },
      getSetCookie: () => {
        const raw = res.headers["set-cookie"];
        return Array.isArray(raw) ? raw : (raw ? [raw] : []);
      }
    },
    text: async () => body.toString("utf8"),
    json: async () => JSON.parse(body.toString("utf8")),
    arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength)
  };
}

function redirectRequest(status, location, target, method, headers) {
  if (![301, 302, 303, 307, 308].includes(status) || !location) return null;
  const readOnly = method === "GET" || method === "HEAD";
  if ((status === 307 || status === 308) && !readOnly) return null;
  const next = new URL(location, target);
  const nextHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (/^content-/i.test(name)) continue;
    if (next.origin !== target.origin && /^(authorization|cookie|origin|referer)$/i.test(name)) continue;
    nextHeaders[name] = value;
  }
  return { url: next.href, method: readOnly ? method : "GET", headers: nextHeaders };
}

function fetch(url, { method = "GET", headers = {}, body, timeoutMs = DEFAULT_TIMEOUT_MS } = {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const payload = body === undefined || body === null ? null : Buffer.from(body);
    const sendHeaders = { ...headers };
    if (payload) sendHeaders["Content-Length"] = payload.length;
    else if (method === "POST" || method === "PUT") sendHeaders["Content-Length"] = 0;
    let timer = null;
    const fail = (error) => {
      clearTimeout(timer);
      const wrapped = new Error(`网络请求失败（${target.host}${target.pathname}）：${error.message}`);
      wrapped.code = NOT_SENT_CODES.has(error.code) ? "NOT_SENT" : "NETWORK";
      reject(wrapped);
    };

    const transport = target.protocol === "https:" ? https : http;
    const req = transport.request(target, { method, headers: sendHeaders, agent: pickAgent(target) }, (res) => {
      const chunks = [];
      let size = 0;
      res.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) req.destroy(new Error("响应内容过大"));
        else chunks.push(chunk);
      });
      res.on("error", fail);
      res.on("aborted", () => fail(new Error("连接中断")));
      res.on("end", () => {
        clearTimeout(timer);
        const next = redirects < MAX_REDIRECTS
          ? redirectRequest(res.statusCode, res.headers.location, target, method, headers)
          : null;
        if (next) {
          resolve(fetch(next.url, { method: next.method, headers: next.headers, timeoutMs }, redirects + 1));
          return;
        }
        try {
          resolve(buildResponse(res, Buffer.concat(chunks)));
        } catch (error) {
          fail(error);
        }
      });
    });
    timer = setTimeout(() => req.destroy(new Error("请求超时")), timeoutMs);
    req.on("error", fail);
    if (payload) req.write(payload);
    req.end();
  });
}

module.exports = { fetch, encodeMultipart };
