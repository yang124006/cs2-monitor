// Zero-dependency FirePulse public data fetcher (Node.js 20+ ESM)
// 100% parity with monitor.ps1 & portfolio/update_portfolio.ps1

const DOMESTIC_KEYS = ['youpin', 'buff', 'c5game', 'ecosteam'];
const NUXT_WRAPPERS = new Set([
  'ShallowReactive',
  'Reactive',
  'Ref',
  'EmptyRef',
  'EmptyShallowRef',
]);

export function formatCstDateTime(date = new Date()) {
  const cst = new Date(date.getTime() + 8 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${cst.getUTCFullYear()}-${pad(cst.getUTCMonth() + 1)}-${pad(cst.getUTCDate())} ` +
    `${pad(cst.getUTCHours())}:${pad(cst.getUTCMinutes())}:${pad(cst.getUTCSeconds())}`
  );
}

export function formatCstDate(date = new Date()) {
  const cst = new Date(date.getTime() + 8 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${cst.getUTCFullYear()}-${pad(cst.getUTCMonth() + 1)}-${pad(cst.getUTCDate())}`;
}

export async function httpGetText(url, { timeoutMs = 20000, attempts = 2 } = {}) {
  let lastErr = null;
  for (let i = 1; i <= attempts; i++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(url, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: 'application/json,text/html,application/xhtml+xml,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9',
        },
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
      }
      return await resp.text();
    } catch (err) {
      lastErr = err;
      if (i < attempts) {
        await new Promise((r) => setTimeout(r, 2000));
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`HTTP请求失败 (${url}): ${lastErr?.message || lastErr}`);
}

export function resolveNuxtValue(value, pool, depth = 0) {
  if (value === null || value === undefined || depth > 12) return value;

  if (Array.isArray(value)) {
    if (
      value.length === 2 &&
      typeof value[0] === 'string' &&
      NUXT_WRAPPERS.has(value[0])
    ) {
      const idx = Number(value[1]);
      if (Number.isInteger(idx) && idx >= 0 && idx < pool.length) {
        return resolveNuxtValue(pool[idx], pool, depth + 1);
      }
      return null;
    }
    return value.map((elem) => {
      if (typeof elem === 'number' && Number.isInteger(elem)) {
        if (elem >= 0 && elem < pool.length) {
          return resolveNuxtValue(pool[elem], pool, depth + 1);
        }
      }
      return resolveNuxtValue(elem, pool, depth + 1);
    });
  }

  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < pool.length) {
        out[k] = resolveNuxtValue(pool[v], pool, depth + 1);
      } else {
        out[k] = resolveNuxtValue(v, pool, depth + 1);
      }
    }
    return out;
  }

  return value;
}

function round(val, dec = 2) {
  const f = 10 ** dec;
  return Math.round(Number(val) * f) / f;
}

export async function fetchFirePulseItem(itemId, customUrl = '') {
  const id = String(itemId).trim();
  const url = customUrl && customUrl.trim()
    ? customUrl.trim()
    : `https://www.firepulse.com.cn/cs2/${id}`;

  const html = await httpGetText(url);
  if (!html || !html.trim()) {
    throw new Error(`拉取 FirePulse 失败 (${url}): 返回内容为空`);
  }

  const m = html.match(/<script[^>]*id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) {
    throw new Error(`未在 FirePulse 页面中找到 __NUXT_DATA__ 数据块 (${id})`);
  }

  const pool = JSON.parse(m[1]);
  const root = resolveNuxtValue(pool[0], pool, 0);
  const dataMap = root?.data;
  if (!dataMap || typeof dataMap !== 'object') {
    throw new Error(`FirePulse NUXT 数据缺少 data 节点 (${id})`);
  }

  const skinKey = Object.keys(dataMap).find((k) => k.startsWith(`skin-detail:${id}`));
  if (!skinKey) {
    throw new Error(`未找到饰品详情键值 (skin-detail:${id})`);
  }

  const skin = dataMap[skinKey] || {};
  const base = skin.base || {};
  const cmp = skin.compare || {};

  const platforms = {};
  const rawPlatforms = Array.isArray(cmp.platforms) ? cmp.platforms : [];
  for (const p of rawPlatforms) {
    if (!p || !p.platformKey) continue;
    const key = String(p.platformKey);
    platforms[key] = {
      name: String(p.name ?? key),
      sellPrice: Number(p.sellPrice) || 0,
      sellCount: Math.trunc(Number(p.sellCount) || 0),
      buyPrice: Number(p.buyPrice) || 0,
      buyCount: Math.trunc(Number(p.buyCount) || 0),
      timestamp: String(p.timestamp ?? ''),
    };
  }

  let cnBuyCount = 0;
  let minCnAsk = 0;
  let maxCnBid = 0;
  let domSell = 0;
  for (const dk of DOMESTIC_KEYS) {
    const dp = platforms[dk];
    if (!dp) continue;
    cnBuyCount += dp.buyCount;
    if (dp.sellPrice > 0 && (minCnAsk === 0 || dp.sellPrice < minCnAsk)) {
      minCnAsk = dp.sellPrice;
    }
    if (dp.buyPrice > maxCnBid) {
      maxCnBid = dp.buyPrice;
    }
    if (dp.sellCount > 0) {
      domSell += dp.sellCount;
    }
  }

  let nearBuy5 = 0;
  let nearBuy10 = 0;
  if (maxCnBid > 0) {
    for (const dk of DOMESTIC_KEYS) {
      const dp = platforms[dk];
      if (!dp || dp.buyCount <= 0) continue;
      if (dp.buyPrice >= maxCnBid * 0.95) nearBuy5 += dp.buyCount;
      if (dp.buyPrice >= maxCnBid * 0.90) nearBuy10 += dp.buyCount;
    }
  }

  const bidAskRatio = minCnAsk > 0 && maxCnBid > 0 ? round(maxCnBid / minCnAsk, 3) : 0;
  const demandTightness = maxCnBid > 0 ? round(nearBuy10 / (domSell + 1), 3) : 0;

  let refPrice = 0;
  if (Array.isArray(base.exteriorArr)) {
    const hit = base.exteriorArr.find((ext) => String(ext?.id) === id);
    if (hit) refPrice = Number(hit.price) || 0;
  }

  const yp = platforms.youpin || { sellPrice: 0, buyPrice: 0, sellCount: 0, buyCount: 0 };
  const bf = platforms.buff || { sellPrice: 0, buyPrice: 0, sellCount: 0, buyCount: 0 };

  return {
    id,
    name: String(base.name ?? id),
    url,
    checkedAt: formatCstDateTime(),
    updateTime: String(base.updateTime ?? ''),
    refPrice,
    totalSupply: Math.trunc(Number(base.itemTotalSupply) || 0),
    totalSellCount: Math.trunc(Number(base.sellCount) || 0),
    cnBuyCount,
    tradeCount24: Math.trunc(Number(cmp.tradeCount24) || 0),
    totalSumPrice24: Number(cmp.totalSumPrice24) || 0,
    todayRatioStr: String(cmp.todayRatioStr ?? ''),
    weekRatioStr: String(cmp.weekRatioStr ?? ''),
    monthRatioStr: String(cmp.monthRatioStr ?? ''),
    platforms,
    // Domestic convenience & anti-fake-demand fields
    ypSell: yp.sellPrice,
    ypBuy: yp.buyPrice,
    ypCount: yp.sellCount,
    buffSell: bf.sellPrice,
    minCnAsk,
    maxCnBid,
    nearBuy5,
    nearBuy10,
    domSell,
    bidAskRatio,
    demandTightness,
  };
}

export async function fetchFirePulse35dMetrics(
  itemId,
  totalSellCount,
  youpinSellCount,
  domSellCount = 0
) {
  const id = String(itemId).trim();
  const url = `https://www.firepulse.com.cn/v1/md/series?series=i:${id}@all&metric=ask&interval=1d&shape=ohlc&count=35&with=trade_volume,listing_count`;
  const raw = await httpGetText(url);
  const kd = JSON.parse(raw);

  let vol30d = 0;
  let sellChg7Pct = 0;
  let sellChg14Pct = 0;
  let sellChg30Pct = 0;
  let turn30Pct = 0;

  const uuDenom = domSellCount > 0 ? domSellCount : totalSellCount;
  const youpinSharePct = uuDenom > 0 ? round((youpinSellCount / uuDenom) * 100, 1) : 0;

  if (kd && Array.isArray(kd.t) && kd.t.length >= 2) {
    const n = kd.t.length;
    const volStart = Math.max(0, n - 30);
    const vols = kd.with?.trade_volume;
    if (Array.isArray(vols)) {
      for (let i = volStart; i < n; i++) {
        if (i < vols.length && vols[i] !== null && vols[i] !== undefined) {
          vol30d += Math.trunc(Number(vols[i]) || 0);
        }
      }
    }

    const listings = kd.with?.listing_count;
    if (Array.isArray(listings) && listings.length >= n) {
      const lEnd = Number(listings[n - 1]) || 0;
      const l7 = Number(listings[Math.max(0, n - 8)]) || 0;
      const l14 = Number(listings[Math.max(0, n - 15)]) || 0;
      const l30 = Number(listings[Math.max(0, n - 31)]) || 0;
      if (l7 > 0) sellChg7Pct = round(((lEnd - l7) / l7) * 100, 1);
      if (l14 > 0) sellChg14Pct = round(((lEnd - l14) / l14) * 100, 1);
      if (l30 > 0) sellChg30Pct = round(((lEnd - l30) / l30) * 100, 1);
    }

    let denom = totalSellCount > 0 ? totalSellCount : 0;
    if (denom <= 0 && Array.isArray(listings) && listings.length >= n) {
      denom = Number(listings[n - 1]) || 0;
    }
    if (denom > 0) {
      turn30Pct = round((vol30d / denom) * 100, 1);
    }
  }

  // Note: @youpin ONLY supports listing_count (do NOT pass trade_volume -> HTTP 400)
  let uuChg14Pct = null;
  let uuChg30Pct = null;
  try {
    const uuUrl = `https://www.firepulse.com.cn/v1/md/series?series=i:${id}@youpin&metric=listing_count&interval=1d&shape=line&count=35`;
    const uuRaw = await httpGetText(uuUrl);
    const uuKd = JSON.parse(uuRaw);
    if (uuKd && Array.isArray(uuKd.v) && uuKd.v.length >= 2) {
      const un = uuKd.v.length;
      const uEndRaw = uuKd.v[un - 1];
      if (uEndRaw !== null && uEndRaw !== undefined) {
        const uEnd = Number(uEndRaw);
        const u14Raw = uuKd.v[Math.max(0, un - 15)];
        const u30Raw = uuKd.v[Math.max(0, un - 31)];
        if (u14Raw !== null && u14Raw !== undefined && Number(u14Raw) > 0) {
          uuChg14Pct = round(((uEnd - Number(u14Raw)) / Number(u14Raw)) * 100, 1);
        }
        if (u30Raw !== null && u30Raw !== undefined && Number(u30Raw) > 0) {
          uuChg30Pct = round(((uEnd - Number(u30Raw)) / Number(u30Raw)) * 100, 1);
        }
      }
    }
  } catch {
    // Non-fatal: @youpin series may occasionally be unavailable
  }

  let badge = '中性观察';
  let badgeClass = 'badge-neutral';
  const realShrinkShield =
    sellChg30Pct <= -15.0 && uuChg14Pct !== null && uuChg14Pct <= -10.0;

  if (
    youpinSharePct >= 55.0 &&
    (sellChg14Pct >= 5.0 || (uuChg14Pct !== null && uuChg14Pct >= 10.0))
  ) {
    badge = 'UU放量砸盘';
    badgeClass = 'badge-dump';
  } else if (
    !realShrinkShield &&
    ((turn30Pct >= 350.0 &&
      youpinSharePct >= 55.0 &&
      sellChg14Pct > -5.0 &&
      sellChg30Pct > -10.0) ||
      (youpinSharePct >= 62.0 && sellChg30Pct > -5.0 && turn30Pct >= 220.0))
  ) {
    badge = '做T内卷';
    badgeClass = 'badge-ttrade';
  } else if (
    turn30Pct < 300.0 &&
    sellChg30Pct <= -10.0 &&
    sellChg14Pct <= 0.0 &&
    youpinSharePct < 58.0
  ) {
    badge = '真锁仓';
    badgeClass = 'badge-lock';
  } else if (sellChg14Pct >= 5.0 || (uuChg14Pct !== null && uuChg14Pct >= 8.0)) {
    badge = '筹码回流';
    badgeClass = 'badge-warn';
  } else if (
    sellChg30Pct <= -15.0 &&
    uuChg14Pct !== null &&
    uuChg14Pct <= -8.0
  ) {
    badge = turn30Pct >= 250.0 ? '活跃去库' : '缩量抬升';
    badgeClass = 'badge-lift';
  } else if (
    youpinSharePct >= 50.0 &&
    sellChg14Pct < 0.0 &&
    (uuChg14Pct === null || uuChg14Pct < 0.0)
  ) {
    badge = '缩量抬升';
    badgeClass = 'badge-lift';
  }

  return {
    vol30d,
    turn30Pct,
    sellChg7Pct,
    sellChg14Pct,
    sellChg30Pct,
    uuChg14Pct,
    uuChg30Pct,
    youpinSharePct,
    badge,
    badgeClass,
  };
}

export async function fetchFirePulseHourlyKline(itemId, lookbackHours = 24) {
  const id = String(itemId).trim();
  const count = Math.max(Math.trunc(Number(lookbackHours) || 24) + 2, 12);
  const url = `https://www.firepulse.com.cn/v1/md/series?series=i:${id}@all&metric=ask&interval=1h&shape=ohlc&count=${count}&with=trade_volume,trade_amount,trade_count`;
  const raw = await httpGetText(url);
  return JSON.parse(raw);
}
