//=====================================================================================
// Egern 原生模式适配层
//
// Egern 的脚本入口是 export default async function (ctx)，参数从 ctx.env 读；
// 而 Loon / Shadowrocket 用的仍是 Surge 兼容全局（$request / $response / $done /
// $persistentStore / $argument）。为了三端共用同一份脚本主体，这里把 ctx 适配成
// 那几个全局变量，脚本主体一行都不用改。
//
// 参数：env_schema 生成的设置项会以字符串写进 ctx.env，直接作为 $argument 交给脚本；
// 各脚本的 flag() / asBool() 已经能处理 "true" / "false" 字符串。
//=====================================================================================

export default async function (ctx) {
  const plainHeaders = (headers) => {
    const out = {};
    if (!headers) return out;
    const keys = Object.keys(headers);
    if (keys.length) {
      for (const key of keys) {
        const value = headers[key];
        out[key] = Array.isArray(value) ? value.slice() : value;
      }
      return out;
    }
    if ("function" == typeof headers.forEach) {
      headers.forEach((value, key) => {
        const next = Array.isArray(value) ? value.slice() : value;
        if (Object.prototype.hasOwnProperty.call(out, key)) {
          out[key] = Array.isArray(out[key]) ? out[key].concat(next) : [out[key], next];
        } else {
          out[key] = next;
        }
      });
    }
    return out;
  };

  // ctx 的 body 是只能读一次的流，先整体读出来交给兼容代码按字符串 / 字节处理。
  // 文本脚本按字符串给 body，protobuf / 二进制脚本给字节；放行时交回原始字节，
  // 避免非 UTF-8 响应被解码后再写回导致损坏。
  // 构建时按目标注入 ENV_BODY_BINARY / ENV_READ_REQ_BODY。
  const binaryBody = "undefined" != typeof ENV_BODY_BINARY && ENV_BODY_BINARY;
  const readReqInResp = "undefined" != typeof ENV_READ_REQ_BODY && ENV_READ_REQ_BODY;
  const readRawBody = async (message) => {
    if (!message || !message.body) return undefined;
    try {
      return new Uint8Array(await message.arrayBuffer());
    } catch (e) {
      return undefined;
    }
  };
  const decodeBody = (raw, asBinary) => {
    if (raw === undefined) return undefined;
    return asBinary ? raw : new TextDecoder("utf-8").decode(raw);
  };

  // 响应阶段默认不读请求体，仅需读取请求体的脚本通过 ENV_READ_REQ_BODY 开启。
  const requestRaw = !ctx.response || readReqInResp ? await readRawBody(ctx.request) : undefined;
  const responseRaw = await readRawBody(ctx.response);
  const requestBody = decodeBody(requestRaw, ctx.response ? false : binaryBody);
  const responseBody = decodeBody(responseRaw, binaryBody);

  const request = ctx.request
    ? { url: ctx.request.url, method: ctx.request.method, headers: plainHeaders(ctx.request.headers), body: requestBody }
    : undefined;
  const rawTrailers =
    ctx.response && (ctx.response.trailers !== undefined ? ctx.response.trailers : ctx.response.h2_trailers);
  const responseTrailers = rawTrailers !== undefined ? plainHeaders(rawTrailers) : undefined;
  const response = ctx.response
    ? Object.assign(
        {
          url: ctx.request && ctx.request.url,
          status: ctx.response.status,
          statusCode: ctx.response.status,
          headers: plainHeaders(ctx.response.headers),
          body: responseBody,
        },
        responseTrailers !== undefined ? { trailers: responseTrailers, h2_trailers: responseTrailers } : {},
      )
    : undefined;

  // $httpClient 的 callback 形式（error, response, data）。
  const httpOptions = (options) => ("string" == typeof options ? { url: options } : options || {});
  const httpCall = (method, options, callback) => {
    const opt = httpOptions(options);
    const isBinary = !!(opt["binary-mode"] || opt.binaryMode);
    Promise.resolve()
      .then(() =>
        ctx.http[method](opt.url, {
          headers: opt.headers,
          body: opt.body,
          timeout: opt.timeout,
        }),
      )
      .then(async (res) => {
        const headers = plainHeaders(res.headers);
        const body = isBinary ? new Uint8Array(await res.arrayBuffer()) : await res.text();
        callback(null, { status: res.status, statusCode: res.status, headers }, body);
      })
      .catch((error) => callback(error || new Error("request failed"), null, null));
  };

  // 数组是 Loon 旧版的位置参数，原样透传，脚本自己按位置还原。
  const $argument = Array.isArray(ctx.env) ? ctx.env : Object.assign({}, ctx.env || {});
  const $request = request;
  const $response = response;
  const $persistentStore = {
    read: (key) => (ctx.storage ? ctx.storage.get(key) : null),
    write: (value, key) => {
      if (ctx.storage) ctx.storage.set(key, value);
      return true;
    },
  };
  const $httpClient = {
    get: (options, callback) => httpCall("get", options, callback),
    post: (options, callback) => httpCall("post", options, callback),
  };

  return await new Promise((resolve) => {
    let settled = false;

    // 把 $done 的返回值翻译成 ctx 的返回值。
    const finish = (value) => {
      if (settled) return;
      settled = true;

      // 请求阶段直接返回本地响应。
      if (value && value.response) {
        resolve(ctx.respond ? ctx.respond(value.response) : value.response);
        return;
      }

      const rawBody = ctx.response ? responseRaw : requestRaw;
      const reqMethod = String((ctx.request && ctx.request.method) || "").toUpperCase();
      const passthroughBody =
        !ctx.response && rawBody && rawBody.length === 0 && (reqMethod === "GET" || reqMethod === "HEAD")
          ? undefined
          : rawBody;

      // 原样放行：body 已经被读走，必须显式还回去，否则请求 / 响应体会变成空。
      if (!value || !Object.keys(value).length) {
        resolve(passthroughBody === undefined ? undefined : { body: passthroughBody });
        return;
      }

      const next = Object.assign({}, value);
      if (next.body === undefined && passthroughBody !== undefined) next.body = passthroughBody;
      if (next.h2_trailers !== undefined && next.trailers === undefined) next.trailers = next.h2_trailers;
      resolve(next);
    };

    function $done(value) {
      finish(value);
    }

    try {
