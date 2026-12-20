//=======================================================================================
// pluto — pluto_adfree.js
// 自动生成，请勿直接编辑。源文件在 src/，构建：node scripts/build.js
//=======================================================================================


const ENV_BODY_BINARY = false;

const ENV_READ_REQ_BODY = false;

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

// Pluto TV Clean — boot 请求参数。
//
// Pluto 的广告是服务端拼接（SSAI），不是客户端单独请求广告素材：
// 直播和点播都走自家 stitcher（cfd-v4-service-channel-stitcher-*.prd.pluto.tv），
// 广告片被直接缝进 HLS，用 EXT-X-DISCONTINUITY / EXT-X-CUE-OUT 和 ID3 标出。
// 所以去拦广告素材域名是没用的，拦了只会让正片跟着断。
//
// 但 stitcher 的会话 JWT 里有一个 serverSideAds 标志，它来自 boot 接口的查询参数：
//
//   GET https://boot.pluto.tv/v4/start?...&serverSideAds=true
//   → 返回的 JWT payload: {"serverSideAds": true, ...}
//
// 网页端传的是 false（网页自己用 IMA 做客户端广告），App 传 true 走服务端拼接。
// 把 App 的这个参数改成 false，stitcher 返回的就是纯内容清单，没有广告段。
//
// 所以这里只改 boot 请求，不碰视频流、不碰 stitcher。

(() => {
  "use strict";

  const req = (typeof $request !== "undefined" && $request) || {};
  const url = req.url || "";

  // Loon 传位置数组，Egern 传 JSON 字符串，两种都兼容。
  let opt = {};
  try {
    const raw = typeof $argument !== "undefined" ? $argument : undefined;
    if (Array.isArray(raw)) opt = {block_ads: raw[0], web: raw[1]};
    else if (typeof raw === "string") opt = JSON.parse(raw || "{}") || {};
    else if (raw && "object" == typeof raw) opt = raw;
  } catch (e) {
    opt = {};
  }
  const flag = (v, d) =>
    v === undefined || v === null ? d : !(v === false || v === "false" || v === 0 || v === "0");


  if (!flag(opt.block_ads, true)) {
    $done({});
    return;
  }
  // 网页版（appName=web / deviceType=web）单独开关；App 的 appName=android / ios 不受影响。
  if (!flag(opt.web, true) && /[?&](?:appName|deviceType)=web(?:[&#]|$)/i.test(url)) {
    $done({});
    return;
  }
  if (url.indexOf("boot.pluto.tv") < 0) {
    $done({});
    return;
  }

  let out = url.replace(/([?&])serverSideAds=[^&]*/i, "$1serverSideAds=false");
  if (!/[?&]serverSideAds=/i.test(out)) {
    out += (out.indexOf("?") < 0 ? "?" : "&") + "serverSideAds=false";
  }

  const body = req.body;
  if (typeof body === "string" && /"serverSideAds"\s*:\s*true/i.test(body)) {
    $done({
      url: out,
      body: body.replace(/("serverSideAds"\s*:\s*)true/i, "$1false"),
    });
    return;
  }

  if (out === url) {
    $done({});
    return;
  }

  $done({ url: out });
})();

    } catch (e) {
      // 脚本抛错时按原样放行，和兼容模式下不调用 $done 的表现一致，但不拖到超时。
      finish(undefined);
    }
  });
}
