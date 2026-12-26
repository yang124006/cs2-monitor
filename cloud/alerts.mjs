// Alert evaluation & briefing engine (100% parity with monitor.ps1 + portfolio alerts)

function round(val, dec = 2) {
  const f = 10 ** dec;
  return Math.round(Number(val) * f) / f;
}

function parseCstDateTimeMs(str) {
  if (!str) return null;
  const m = String(str).trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  return Date.UTC(+y, +mo - 1, +d, +h - 8, +mi, +s);
}

function formatCstShortHour(utcMs) {
  const cst = new Date(utcMs + 8 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(cst.getUTCMonth() + 1)}/${pad(cst.getUTCDate())} ${pad(cst.getUTCHours())}:00`;
}

function parsePctStr(str) {
  if (str === null || str === undefined) return 0;
  const clean = String(str).replace(/[%\+\s,]/g, '');
  const n = parseFloat(clean);
  return Number.isFinite(n) ? n : 0;
}

export function analyzeHourlyAnomalies(klineData, rules = {}, prevCheckedAt = null) {
  const lookback = Number(rules.kline_1h_lookback_hours ?? 24);
  const zeroChgTh = Number(rules.zero_vol_change_pct ?? 3.0);
  const zeroSpkTh = Number(rules.zero_vol_spike_pct ?? 8.0);
  const microMax = Number(rules.micro_vol_max ?? 1);
  const microChgTh = Number(rules.micro_vol_change_pct ?? 8.0);

  if (!klineData || !Array.isArray(klineData.t) || klineData.t.length < 2) {
    return {
      ok: false,
      lookbackHours: lookback,
      totalCount: 0,
      newSincePrev: 0,
      zeroUpCount: 0,
      zeroDownCount: 0,
      zeroPinCount: 0,
      microCount: 0,
      maxAbsPct: 0,
      periodVol: 0,
      periodHours: 0,
      latestZeroVolDrop: false,
      events: [],
    };
  }

  const prevMs = parseCstDateTimeMs(prevCheckedAt);
  const n = klineData.t.length;
  const startIdx = Math.max(1, n - lookback);

  const events = [];
  let newSincePrev = 0;
  let zeroUpCount = 0;
  let zeroDownCount = 0;
  let zeroPinCount = 0;
  let microCount = 0;
  let maxAbsPct = 0;
  let periodVol = 0;
  let periodHours = 0;
  let latestZeroVolDrop = false;

  for (let i = startIdx; i < n; i++) {
    const prevC = Number(klineData.c?.[i - 1]) || 0;
    if (prevC <= 0) continue;

    const o = Number(klineData.o?.[i]) || 0;
    const h = Number(klineData.h?.[i]) || 0;
    const l = Number(klineData.l?.[i]) || 0;
    const c = Number(klineData.c?.[i]) || 0;
    const vol = Math.trunc(Number(klineData.with?.trade_volume?.[i]) || 0);
    const tsMs = Number(klineData.t[i]) || 0;

    if (prevMs === null || tsMs + 3600 * 1000 >= prevMs) {
      periodVol += vol;
      periodHours++;
    }

    const chgPct = round(((c - prevC) / prevC) * 100, 2);
    const ampPct = l > 0 ? round(((h - l) / l) * 100, 2) : 0;

    if (i === n - 1 && vol === 0 && chgPct <= -zeroChgTh) {
      latestZeroVolDrop = true;
    }

    let kind = null;
    if (vol === 0) {
      if (chgPct >= zeroChgTh) {
        kind = '无量空拉';
        zeroUpCount++;
      } else if (chgPct <= -zeroChgTh) {
        kind = '无量空砸';
        zeroDownCount++;
      } else if (ampPct >= zeroSpkTh) {
        kind = '无量插针';
        zeroPinCount++;
      }
    } else if (vol <= microMax && Math.abs(chgPct) >= microChgTh) {
      kind = chgPct > 0 ? '极小量暴拉' : '极小量暴砸';
      microCount++;
    }

    if (kind) {
      const isNew = prevMs === null || tsMs + 3600 * 1000 >= prevMs;
      if (isNew) newSincePrev++;
      if (Math.abs(chgPct) > maxAbsPct) maxAbsPct = Math.abs(chgPct);
      if (kind === '无量插针' && ampPct > maxAbsPct) maxAbsPct = ampPct;

      events.push({
        timeStr: formatCstShortHour(tsMs),
        kind,
        prevC,
        o,
        h,
        l,
        c,
        chgPct,
        ampPct,
        vol,
        isNew,
      });
    }
  }

  return {
    ok: true,
    lookbackHours: lookback,
    totalCount: events.length,
    newSincePrev,
    zeroUpCount,
    zeroDownCount,
    zeroPinCount,
    microCount,
    maxAbsPct,
    periodVol,
    periodHours,
    latestZeroVolDrop,
    events,
  };
}

export function evaluateAlerts(current, previous, itemConfig, hourly = null) {
  const rules = itemConfig?.rules || {};
  const alerts = [];
  let hasDanger = false;
  let hasBull = false;
  let hasWatch = false;

  const plats = current?.platforms || {};
  const yp = plats.youpin;
  const eco = plats.ecosteam;
  const buff = plats.buff;
  const c5 = plats.c5game;
  const csf = plats.csfloat;

  // 极值静默模式
  if (rules.extreme_only_mode) {
    const anchor =
      Number(rules.extreme_anchor_price) > 0
        ? Number(rules.extreme_anchor_price)
        : Number(itemConfig?.my_buy_order) || 0;
    const pctTh =
      Number(rules.extreme_change_pct) > 0 ? Number(rules.extreme_change_pct) : 50.0;
    const curPrice = yp && yp.sellPrice > 0 ? yp.sellPrice : Number(current.refPrice) || 0;
    const chgPct = anchor > 0 ? round(((curPrice - anchor) / anchor) * 100, 2) : 0;
    const chgSign = chgPct > 0 ? '+' : '';

    const todayPct = parsePctStr(current.todayRatioStr);
    const weekPct = parsePctStr(current.weekRatioStr);

    const upTarget = round(anchor * (1 + pctTh / 100), 2);
    const downTarget = round(anchor * (1 - pctTh / 100), 2);

    if (chgPct >= pctTh || todayPct >= pctTh || weekPct >= pctTh) {
      alerts.push(
        `[暴涨预警] 悠悠现价 ¥${curPrice} 较基准 ¥${anchor} 变动 ${chgSign}${chgPct}%（今日 ${current.todayRatioStr} / 7日 ${current.weekRatioStr}），已触发 +${pctTh}% 极值线！`
      );
      return {
        level: 'BULL',
        advice: `🟢 极端暴涨提醒：已暴涨达到 +${pctTh}%，快来看盘！`,
        alerts,
      };
    }
    if (chgPct <= -pctTh || todayPct <= -pctTh || weekPct <= -pctTh) {
      alerts.push(
        `[暴跌预警] 悠悠现价 ¥${curPrice} 较基准 ¥${anchor} 变动 ${chgSign}${chgPct}%（今日 ${current.todayRatioStr} / 7日 ${current.weekRatioStr}），已触发 -${pctTh}% 极值线！`
      );
      return {
        level: 'DANGER',
        advice: `🔴 极端暴跌提醒：已暴跌达到 -${pctTh}%，快来看盘！`,
        alerts,
      };
    }
    alerts.push(
      `[静默监控] 极值模式运行中（基准 ¥${anchor}，±${pctTh}% 触发：≤¥${downTarget} 或 ≥¥${upTarget}），当前 ¥${curPrice}（${chgSign}${chgPct}%）未触线。`
    );
    return {
      level: 'NORMAL',
      advice: `⚪ 静默监控中：未触发 ±${pctTh}% 极值异动，不弹窗打扰。`,
      alerts,
    };
  }

  const prevPlats = previous?.platforms || {};
  const prevEco = prevPlats.ecosteam || null;
  const prevC5 = prevPlats.c5game || null;

  const syncDropEach = Number(rules.sync_wall_drop_each ?? 40);
  const syncSurgeEach = Number(rules.sync_wall_surge_each ?? 40);
  const periodVol = hourly?.ok ? Number(hourly.periodVol) : Number(current.tradeCount24 || 0);

  let syncDropTriggered = false;
  let syncSurgeTriggered = false;

  // 0. C5 + ECO 同步异动
  if (prevEco && prevC5 && eco && c5) {
    const ecoDrop = Number(prevEco.sellCount) - eco.sellCount;
    const c5Drop = Number(prevC5.sellCount) - c5.sellCount;
    const ecoInc = eco.sellCount - Number(prevEco.sellCount);
    const c5Inc = c5.sellCount - Number(prevC5.sellCount);

    if (ecoDrop >= syncDropEach && c5Drop >= syncDropEach) {
      const estRealDrop = Math.max(ecoDrop, c5Drop);
      if (estRealDrop > periodVol * 1.5 + 10) {
        alerts.push(
          `[同步撤墙] ECO(-${ecoDrop})与C5(-${c5Drop})同步缩量，远超期间成交(${periodVol}件) -> 疑似主力一键撤双挂墙，警惕即将点火！`
        );
      } else {
        alerts.push(
          `[同步抽水] ECO(-${ecoDrop})与C5(-${c5Drop})同步大减，配合放量成交(${periodVol}件) -> 买盘吃货/撤墙共振！`
        );
      }
      hasBull = true;
      syncDropTriggered = true;
    } else if (ecoInc >= syncSurgeEach && c5Inc >= syncSurgeEach) {
      alerts.push(
        `[同步压墙] ECO(+${ecoInc})与C5(+${c5Inc})同步暴增 -> 疑似主力批量号一键双挂压盘/筹码回流！`
      );
      hasDanger = true;
      syncSurgeTriggered = true;
    }
  }

  // 1. 红灯
  if (eco && eco.sellPrice > 0 && eco.sellPrice <= Number(rules.eco_dump_price ?? 0)) {
    const isFakePin = yp && yp.sellPrice >= 26.0 && hourly?.ok && hourly.latestZeroVolDrop;
    if (isFakePin) {
      alerts.push(
        `[假插针] ECO底价突砸 ¥${eco.sellPrice} 但0成交且悠悠稳在 ¥${yp.sellPrice}，大概率脚本孤单压价`
      );
      hasWatch = true;
    } else {
      alerts.push(`[警报] ECO地板跌至 ¥${eco.sellPrice}，防线失守注意防砸盘`);
      hasDanger = true;
    }
  }
  if (
    !syncSurgeTriggered &&
    prevEco &&
    eco &&
    eco.sellCount - Number(prevEco.sellCount) >= Number(rules.eco_sell_surge_alert ?? 80)
  ) {
    const inc = eco.sellCount - Number(prevEco.sellCount);
    alerts.push(
      `[警报] ECO在售暴增 +${inc}件 (${prevEco.sellCount}->${eco.sellCount})，警惕批量号补货/假墙`
    );
    hasDanger = true;
  }
  if (
    !syncSurgeTriggered &&
    prevC5 &&
    c5 &&
    c5.sellCount - Number(prevC5.sellCount) >= Number(rules.c5_sell_surge_alert ?? 60)
  ) {
    const inc = c5.sellCount - Number(prevC5.sellCount);
    alerts.push(
      `[警报] C5在售回流 +${inc}件 (${prevC5.sellCount}->${c5.sellCount})，警惕撤掉的货重新压盘`
    );
    hasDanger = true;
  }
  if (previous && Number(previous.cnBuyCount) > 0) {
    const dropRatio = (Number(previous.cnBuyCount) - current.cnBuyCount) / Number(previous.cnBuyCount);
    if (dropRatio >= Number(rules.buy_count_drop_ratio ?? 0.35)) {
      const pct = round(dropRatio * 100, 1);
      alerts.push(
        `[警报] 国内总求购骤降 -${pct}% (${previous.cnBuyCount}->${current.cnBuyCount})，警惕托盘撤单`
      );
      hasDanger = true;
    }
  }

  // 2. 绿灯
  if (eco && rules.eco_breakout_price && eco.sellPrice >= Number(rules.eco_breakout_price)) {
    const wasBelow = !prevEco || Number(prevEco.sellPrice) < Number(rules.eco_breakout_price);
    if (wasBelow) {
      alerts.push(`[信号] ECO地板新突破站上 ¥${eco.sellPrice}（原¥27压盘货已抬升或撤单）`);
      hasBull = true;
    } else {
      alerts.push(`[状态] ECO地板维持在 ¥${eco.sellPrice} 上方，暂无新突破`);
    }
  }
  if (
    !syncDropTriggered &&
    prevEco &&
    eco &&
    Number(prevEco.sellCount) - eco.sellCount >= Number(rules.eco_sell_drop_alert ?? 60)
  ) {
    const dec = Number(prevEco.sellCount) - eco.sellCount;
    alerts.push(
      `[信号] ECO在售抽水 -${dec}件 (${prevEco.sellCount}->${eco.sellCount})，假墙/筹码撤离`
    );
    hasBull = true;
  }
  if (csf && rules.csfloat_catchup_price && csf.sellPrice >= Number(rules.csfloat_catchup_price)) {
    alerts.push(`[信号] 外网CSfloat跟涨至 ¥${csf.sellPrice}，搬砖套利压制解除`);
    hasBull = true;
  }
  if (
    rules.volume_surge_threshold &&
    current.tradeCount24 >= Number(rules.volume_surge_threshold)
  ) {
    alerts.push(`[信号] 24h成交放量至 ${current.tradeCount24} 件，真实接盘热度升温`);
    hasBull = true;
  }

  // 3. 黄灯
  if (
    yp &&
    yp.sellPrice > 0 &&
    rules.youpin_buy_zone_price &&
    yp.sellPrice <= Number(rules.youpin_buy_zone_price)
  ) {
    alerts.push(
      `[关注] 悠悠卖一跌至 ¥${yp.sellPrice}，贴近你的 ¥${itemConfig.my_buy_order} 求购线`
    );
    hasWatch = true;
  }
  let maxMainPrice = 0;
  for (const p of [yp, buff, c5, eco]) {
    if (p && p.sellPrice > maxMainPrice) maxMainPrice = p.sellPrice;
  }
  if (rules.wall_target_price && maxMainPrice >= Number(rules.wall_target_price)) {
    alerts.push(
      `[关注] 价格触及 ¥${maxMainPrice}，逼近 ECO ¥39.42/40.78 (169件) 大墙与周MA30`
    );
    hasWatch = true;
  }
  if (hourly?.ok && hourly.newSincePrev > 0 && hourly.events.length > 0) {
    const latestEv = hourly.events[hourly.events.length - 1];
    const sgn = latestEv.chgPct > 0 ? '+' : '';
    alerts.push(
      `[时K] 本次新增 ${hourly.newSincePrev} 处无量异动（最新 ${latestEv.timeStr} ${latestEv.kind} ${sgn}${latestEv.chgPct}% 量${latestEv.vol}）`
    );
    hasWatch = true;
  }

  let level = 'NORMAL';
  let advice = '⚪ 今天不用特意盯：盘口平稳，按原计划观望即可。';
  if (hasDanger && hasBull) {
    level = 'DANGER';
    advice = '🔴 今天建议短时间多注意：多空信号打架（有拉升也有回流），谨防洗盘或出货！';
  } else if (hasDanger) {
    level = 'DANGER';
    advice = '🔴 今天需要立刻多注意：出现回流/砸盘或撤单警报，注意评估是否撤求购！';
  } else if (hasBull) {
    level = 'BULL';
    advice = '🟢 今天建议短时间多注意：盘口出现积极拉升/抽水信号，留意是否放量起势！';
  } else if (hasWatch) {
    level = 'WATCH';
    advice = '🟡 今天稍微留意一下：触发关键价位或无量异动，不用慌但别盲追。';
  }

  if (alerts.length === 0) {
    alerts.push('[平稳] 未触发任何红/绿/黄核心异动，盘口正常震荡。');
  }

  return { level, advice, alerts };
}

function fmtDelta(cur, prev, prefix = '', suffix = '', dec = 0) {
  if (prev === null || prev === undefined) return '';
  const diff = round(Number(cur) - Number(prev), dec);
  if (diff === 0) return ' (持平)';
  const sign = diff > 0 ? '+' : '-';
  const abs = Math.abs(diff);
  const val = dec > 0 ? abs.toFixed(dec) : String(Math.trunc(abs));
  return ` (${sign}${prefix}${val}${suffix})`;
}

export function buildMonitorReport(cur, prev, evalRes, itemCfg, hourly = null) {
  const plats = cur?.platforms || {};
  const prevPlats = prev?.platforms || {};
  const yp = plats.youpin || { sellPrice: 0, sellCount: 0, buyPrice: 0, buyCount: 0 };
  const eco = plats.ecosteam || { sellPrice: 0, sellCount: 0 };
  const buff = plats.buff || { sellPrice: 0, sellCount: 0 };
  const c5 = plats.c5game || { sellPrice: 0, sellCount: 0 };
  const csf = plats.csfloat || { sellPrice: 0, sellCount: 0 };

  const pYp = prevPlats.youpin || null;
  const pEco = prevPlats.ecosteam || null;
  const pC5 = prevPlats.c5game || null;
  const pBuff = prevPlats.buff || null;

  const turnoverPct = cur.totalSellCount > 0
    ? round((cur.tradeCount24 / cur.totalSellCount) * 100, 1)
    : 0;
  const daysToClear = cur.tradeCount24 > 0
    ? round(cur.totalSellCount / cur.tradeCount24, 1)
    : 999.0;
  const periodVol = hourly?.ok ? Number(hourly.periodVol) : -1;

  let gapJudge = '首次采集基线，下次将自动比对在售与成交差额。';
  if (prev) {
    const sellDiff = cur.totalSellCount - Number(prev.totalSellCount || 0);
    const sellDiffStr = sellDiff > 0 ? `+${sellDiff}` : String(sellDiff);
    const volRef = periodVol >= 0
      ? periodVol
      : Math.max(0, cur.tradeCount24 - Number(prev.tradeCount24 || 0));
    const syncDropEach = Number(itemCfg?.rules?.sync_wall_drop_each ?? 40);
    const syncSurgeEach = Number(itemCfg?.rules?.sync_wall_surge_each ?? 40);
    const ecoDiff = pEco ? eco.sellCount - Number(pEco.sellCount) : 0;
    const c5Diff = pC5 ? c5.sellCount - Number(pC5.sellCount) : 0;

    if (
      pEco &&
      pC5 &&
      ecoDiff <= -syncDropEach &&
      c5Diff <= -syncDropEach &&
      Math.max(Math.abs(ecoDiff), Math.abs(c5Diff)) > volRef * 1.5 + 10
    ) {
      gapJudge = `C5(${c5Diff}件)与ECO(${ecoDiff}件)同步大撤单，远超期间成交(${volRef}件) → 主力双挂墙一键抽水！`;
    } else if (pEco && pC5 && ecoDiff >= syncSurgeEach && c5Diff >= syncSurgeEach) {
      gapJudge = `C5(+${c5Diff}件)与ECO(+${ecoDiff}件)同步暴增，远超期间成交(${volRef}件) → 主力双挂墙一键补货！`;
    } else if (sellDiff >= 40 && sellDiff > volRef * 2 + 15) {
      gapJudge = `在售暴增 (${sellDiffStr}件) 远超期间成交 (${volRef}件) → 明显是批量补货/挂假单！`;
    } else if (sellDiff <= -40 && Math.abs(sellDiff) > volRef * 2 + 15) {
      gapJudge = `在售骤降 (${sellDiffStr}件) 远超期间成交 (${volRef}件) → 明显是人为撤单/假墙抽水！`;
    } else if (sellDiff <= -15 && volRef >= 15) {
      gapJudge = `放量成交 (${volRef}件) 且在售同步减少 (${sellDiffStr}件) → 偏真实买盘吃货。`;
    } else if (sellDiff >= 20) {
      gapJudge = `在售小幅回流 (${sellDiffStr}件)，卖压略大于期间成交 (${volRef}件)。`;
    } else if (sellDiff <= -15) {
      gapJudge = `在售温和变薄 (${sellDiffStr}件)，筹码略有惜售。`;
    } else {
      gapJudge = `在售变化 (${sellDiffStr}件) 与期间成交 (${volRef}件) 基本匹配，盘口较稳。`;
    }
  }

  const lines = [];
  lines.push(`【今日结论】${evalRes.advice}`);
  const chkShort = String(cur.checkedAt || '').slice(5, 16);
  const prevShort = prev?.checkedAt ? String(prev.checkedAt).slice(5, 16) : '首次';
  lines.push(`（检测时间 ${chkShort} | 对比上次 ${prevShort}）`);
  lines.push('');

  lines.push('1. 涨跌了多少');
  lines.push(
    `   悠悠主价：¥${yp.sellPrice.toFixed(2)}${fmtDelta(yp.sellPrice, pYp?.sellPrice, '¥', '', 2)}  |  全网今日 ${cur.todayRatioStr} / 7日 ${cur.weekRatioStr}`
  );
  lines.push(
    `   其他平台：ECO ¥${eco.sellPrice.toFixed(2)} | BUFF ¥${buff.sellPrice.toFixed(2)} | C5 ¥${c5.sellPrice.toFixed(2)} | 外网 ¥${csf.sellPrice.toFixed(2)}`
  );
  lines.push(
    `   你的求购：悠悠买一 ¥${yp.buyPrice.toFixed(2)} (${yp.buyCount}个)  [你预设 ¥${Number(itemCfg?.my_buy_order || 0).toFixed(2)}]`
  );
  lines.push('');

  lines.push('2. 成交多少');
  const periodText = prev && periodVol >= 0 ? `  |  距上次期间成交 ${periodVol} 件` : '';
  lines.push(
    `   近24h成交：${cur.tradeCount24} 件${fmtDelta(cur.tradeCount24, prev?.tradeCount24, '', '件', 0)} (成交额 ¥${Math.round(cur.totalSumPrice24)})${periodText}`
  );
  lines.push('');

  lines.push('3. 成交 vs 在售差距');
  lines.push(
    `   全网总在售：${cur.totalSellCount} 件${fmtDelta(cur.totalSellCount, prev?.totalSellCount, '', '件', 0)}  (约等于 ${daysToClear} 天成交量 / 日换手 ${turnoverPct}%)`
  );
  lines.push(`   差距研判：${gapJudge}`);
  lines.push(
    `   各盘在售：ECO ${eco.sellCount}${fmtDelta(eco.sellCount, pEco?.sellCount)} | C5 ${c5.sellCount}${fmtDelta(c5.sellCount, pC5?.sellCount)} | 悠悠 ${yp.sellCount}${fmtDelta(yp.sellCount, pYp?.sellCount)} | BUFF ${buff.sellCount}${fmtDelta(buff.sellCount, pBuff?.sellCount)} | 国内求购 ${cur.cnBuyCount}${fmtDelta(cur.cnBuyCount, prev?.cnBuyCount)}`
  );
  lines.push('');

  lines.push('4. 异动要点');
  for (const a of evalRes.alerts) {
    lines.push(`   • ${a}`);
  }
  if (hourly?.ok && hourly.newSincePrev > 1) {
    const top2 = hourly.events.filter((e) => e.isNew).reverse().slice(0, 2);
    for (const ev of top2) {
      const sgn = ev.chgPct > 0 ? '+' : '';
      lines.push(
        `     └ ${ev.timeStr} ${ev.kind}：收 ¥${ev.c.toFixed(2)} (${sgn}${ev.chgPct}%) 振幅${ev.ampPct}% 量${ev.vol}`
      );
    }
  }

  return {
    gapJudge,
    turnoverPct,
    daysToClear,
    periodVol,
    reportText: lines.join('\n'),
  };
}

export function evaluatePortfolioAlerts(holdings = [], summary = {}) {
  const targetHits = [];
  const riskBadges = [];
  const cdUnlocks = [];
  const bigMovers = [];

  for (const h of holdings) {
    if (h.fetchOk && h.targetPrice > 0 && h.unitPrice >= h.targetPrice) {
      targetHits.push({
        id: h.id,
        name: h.name,
        unitPrice: h.unitPrice,
        targetPrice: h.targetPrice,
        netRoiPct: h.netRoiPct,
        message: `🎯 达标：${h.name} 现价 ¥${h.unitPrice.toFixed(2)} ≥ 预期 ¥${h.targetPrice.toFixed(2)}（净收益 ${h.netRoiPct >= 0 ? '+' : ''}${h.netRoiPct.toFixed(1)}%）`,
      });
    }

    if (h.fetchOk && (h.badge === 'UU放量砸盘' || h.badge === '做T内卷')) {
      riskBadges.push({
        id: h.id,
        name: h.name,
        badge: h.badge,
        youpinSharePct: h.youpinSharePct,
        sellChg14Pct: h.sellChg14Pct,
        message: `⚠️ 筹码警示：${h.name} 触发「${h.badge}」（UU占比 ${h.youpinSharePct.toFixed(1)}%，14d在售 ${h.sellChg14Pct >= 0 ? '+' : ''}${h.sellChg14Pct.toFixed(1)}%）`,
      });
    }

    if (h.buyDate && h.cdDaysLeft === 0) {
      cdUnlocks.push({
        id: h.id,
        name: h.name,
        buyDate: h.buyDate,
        qty: h.qty,
        message: `🔓 今日解CD：${h.name} ×${h.qty}（买入 ${h.buyDate}）已满7天可交易`,
      });
    }

    if (h.fetchOk && h.todayRatioStr) {
      const pct = parsePctStr(h.todayRatioStr);
      if (Math.abs(pct) >= 10.0) {
        bigMovers.push({
          id: h.id,
          name: h.name,
          todayPct: pct,
          todayRatioStr: h.todayRatioStr,
          unitPrice: h.unitPrice,
          message: `${pct > 0 ? '🚀' : '📉'} 异动波动：${h.name} 今日 ${h.todayRatioStr}（现价 ¥${h.unitPrice.toFixed(2)}）`,
        });
      }
    }
  }

  const allMessages = [
    ...targetHits.map((x) => x.message),
    ...riskBadges.map((x) => x.message),
    ...bigMovers.map((x) => x.message),
    ...cdUnlocks.map((x) => x.message),
  ];

  const hasUrgent = targetHits.length > 0 || riskBadges.length > 0 || bigMovers.length > 0;

  return {
    hasUrgent,
    targetHits,
    riskBadges,
    cdUnlocks,
    bigMovers,
    allMessages,
    summaryNote: summary?.totalPnl !== undefined
      ? `综合总盈亏 ${summary.totalPnl >= 0 ? '+' : '-'}¥${Math.abs(summary.totalPnl).toFixed(2)}`
      : '',
  };
}
