// Main cloud monitoring, portfolio valuation, site build & QQ alert runner (Node.js 20+ ESM)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formatCstDate,
  formatCstDateTime,
  fetchFirePulseItem,
  fetchFirePulse35dMetrics,
  fetchFirePulseHourlyKline,
} from './firepulse.mjs';
import {
  analyzeHourlyAnomalies,
  evaluateAlerts,
  buildMonitorReport,
  evaluatePortfolioAlerts,
} from './alerts.mjs';
import { dispatchNotifications } from './notify_qq.mjs';
import {
  parseCsv,
  loadScanRunsFromJs,
  buildScanSummary,
  buildSite,
} from './build_site.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const WEB_DIR = path.join(__dirname, 'web');
const STATE_DIR = path.join(__dirname, 'state');

function parseArgs(argv) {
  const opts = {
    offline: false,
    noNotify: false,
    testNotify: false,
    token: '',
    outDir: path.join(__dirname, 'dist'),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--offline') opts.offline = true;
    else if (a === '--no-notify') opts.noNotify = true;
    else if (a === '--test-notify') opts.testNotify = true;
    else if (a === '--token' && i + 1 < argv.length) opts.token = argv[++i];
    else if (a === '--out' && i + 1 < argv.length) opts.outDir = path.resolve(argv[++i]);
  }
  return opts;
}

function round(val, dec = 2) {
  const f = 10 ** dec;
  return Math.round(Number(val) * f) / f;
}

function readHoldingsCsv() {
  if (process.env.HOLDINGS_CSV && process.env.HOLDINGS_CSV.trim()) {
    return process.env.HOLDINGS_CSV;
  }
  if (process.env.HOLDINGS_CSV_B64 && process.env.HOLDINGS_CSV_B64.trim()) {
    return Buffer.from(process.env.HOLDINGS_CSV_B64.trim(), 'base64').toString('utf8');
  }
  const localPath = path.join(ROOT_DIR, 'portfolio', 'holdings.csv');
  if (fs.existsSync(localPath)) {
    return fs.readFileSync(localPath, 'utf8');
  }
  throw new Error('未找到 holdings.csv（请配置 HOLDINGS_CSV Secret 或在本地保留 portfolio/holdings.csv）');
}

function readConfigJson() {
  if (process.env.MONITOR_CONFIG_JSON && process.env.MONITOR_CONFIG_JSON.trim()) {
    return JSON.parse(process.env.MONITOR_CONFIG_JSON);
  }
  const localPath = path.join(ROOT_DIR, 'config.json');
  if (fs.existsSync(localPath)) {
    return JSON.parse(fs.readFileSync(localPath, 'utf8').replace(/^\uFEFF/, ''));
  }
  return { items: [] };
}

function loadStateJson() {
  const cloudPath = path.join(STATE_DIR, 'state.json');
  const seedPath = path.join(ROOT_DIR, 'data', 'state.json');
  const src = fs.existsSync(cloudPath) ? cloudPath : fs.existsSync(seedPath) ? seedPath : null;
  if (!src) return {};
  try {
    return JSON.parse(fs.readFileSync(src, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return {};
  }
}

function loadCalendarRows() {
  const cloudPath = path.join(STATE_DIR, 'pnl_calendar.csv');
  const seedPath = path.join(ROOT_DIR, 'portfolio', 'pnl_calendar.csv');
  const src = fs.existsSync(cloudPath) ? cloudPath : fs.existsSync(seedPath) ? seedPath : null;
  if (!src) return [];
  try {
    return parseCsv(fs.readFileSync(src, 'utf8'))
      .filter((r) => r.date && String(r.date).trim())
      .map((r) => ({
        date: String(r.date).trim(),
        updated_at: String(r.updated_at || '').trim(),
        holding_cost: Number(r.holding_cost) || 0,
        holding_market_value: Number(r.holding_market_value) || 0,
        unrealized_pnl: Number(r.unrealized_pnl) || 0,
        unrealized_pct: Number(r.unrealized_pct) || 0,
        realized_pnl: Number(r.realized_pnl) || 0,
        total_pnl: Number(r.total_pnl) || 0,
        daily_delta_pnl: Number(r.daily_delta_pnl) || 0,
        holding_count: Math.trunc(Number(r.holding_count) || 0),
      }));
  } catch {
    return [];
  }
}

function saveCalendarCsv(rows) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const header =
    'date,updated_at,holding_cost,holding_market_value,unrealized_pnl,unrealized_pct,realized_pnl,total_pnl,daily_delta_pnl,holding_count';
  const lines = [header];
  for (const c of rows) {
    lines.push(
      `${c.date},${c.updated_at},${c.holding_cost.toFixed(2)},${c.holding_market_value.toFixed(2)},${c.unrealized_pnl.toFixed(2)},${c.unrealized_pct.toFixed(2)},${c.realized_pnl.toFixed(2)},${c.total_pnl.toFixed(2)},${c.daily_delta_pnl.toFixed(2)},${c.holding_count}`
    );
  }
  fs.writeFileSync(path.join(STATE_DIR, 'pnl_calendar.csv'), '\uFEFF' + lines.join('\r\n') + '\r\n', 'utf8');
}

function parseDateUtcDays(dateStr) {
  const m = String(dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000);
}

function formatMonthDay(dayIndex) {
  const dt = new Date(dayIndex * 86400000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(dt.getUTCMonth() + 1)}/${pad(dt.getUTCDate())}`;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const accessToken = opts.token || process.env.ACCESS_TOKEN || 'local';
  const nowStr = formatCstDateTime();
  const todayStr = formatCstDate();
  const todayDay = parseDateUtcDays(todayStr);

  const config = readConfigJson();
  const holdingsRaw = parseCsv(readHoldingsCsv());
  const prevState = loadStateJson();
  const nextState = { ...prevState };

  const holdingRows = holdingsRaw.filter(
    (r) => String(r.status || '').trim().toLowerCase() === 'holding' && String(r.firepulse_id || '').trim()
  );
  const soldRows = holdingsRaw.filter((r) => String(r.status || '').trim().toLowerCase() === 'sold');

  const uniqueIds = Array.from(new Set(holdingRows.map((r) => String(r.firepulse_id).trim()))).sort();
  const marketCache = {};

  console.log(
    `[cloud] 模式: ${opts.offline ? 'OFFLINE (离线校验)' : 'LIVE (实时抓取)'} | 在持ID: ${uniqueIds.length} | 监控规则: ${(config.items || []).filter((i) => i.enabled).length}`
  );

  // 1. Fetch holdings market data
  for (let i = 0; i < uniqueIds.length; i++) {
    const fid = uniqueIds[i];
    if (opts.offline) {
      marketCache[fid] = { ok: false, id: fid, error: 'offline-mode' };
      continue;
    }
    try {
      const item = await fetchFirePulseItem(fid);
      const m35 = await fetchFirePulse35dMetrics(
        fid,
        item.totalSellCount,
        item.ypCount,
        item.domSell
      );
      marketCache[fid] = {
        ok: true,
        ...item,
        ...m35,
        error: '',
      };
      nextState[fid] = item;
      console.log(
        `  [OK] ${item.name} | UU ¥${item.ypSell.toFixed(2)} / B ¥${item.buffSell.toFixed(2)} | ${m35.badge}`
      );
    } catch (err) {
      marketCache[fid] = { ok: false, id: fid, error: err.message };
      console.log(`  [FAIL] ${fid} -> ${err.message}`);
    }
    if (i < uniqueIds.length - 1) await sleep(350);
  }

  // 2. Build enriched holdings & sectors
  let totalCost = 0;
  let totalMktVal = 0;
  let totalNetVal = 0;
  let totalQty = 0;
  const sectorMap = {};
  const enrichedHold = [];

  for (const row of holdingRows) {
    const fid = String(row.firepulse_id).trim();
    const buyPrice = Number(row.buy_price) || 0;
    const qty = Math.trunc(Number(row.qty) || 0);
    const sector = String(row.sector || '').trim() || '未分类';
    const cost = buyPrice * qty;

    const mk = marketCache[fid] || { ok: false };
    const unitPrice = mk.ok && mk.ypSell > 0
      ? mk.ypSell
      : mk.ok && mk.refPrice > 0
      ? mk.refPrice
      : buyPrice;
    const mktVal = unitPrice * qty;
    const netVal = mktVal * 0.99;
    const grossPnl = mktVal - cost;
    const netPnl = netVal - cost;
    const netRoiPct = cost > 0 ? (netPnl / cost) * 100 : 0;

    let cdText = '未填日期';
    let cdClass = 'cd-done';
    let cdDaysLeft = null;
    const buyDate = String(row.buy_date || '').trim();
    const bDay = parseDateUtcDays(buyDate);
    if (bDay !== null && todayDay !== null) {
      const unlockDay = bDay + 7;
      if (todayDay < unlockDay) {
        cdDaysLeft = unlockDay - todayDay;
        cdText = `剩${cdDaysLeft}天 (${formatMonthDay(unlockDay)}解)`;
        cdClass = 'cd-locked';
      } else {
        cdDaysLeft = Math.max(0, todayDay - unlockDay) === 0 ? 0 : -1;
        cdText = '已解CD';
        cdClass = 'cd-done';
      }
    }

    totalCost += cost;
    totalMktVal += mktVal;
    totalNetVal += netVal;
    totalQty += qty;

    if (!sectorMap[sector]) {
      sectorMap[sector] = { sector, cost: 0, mktVal: 0, netVal: 0, qty: 0, count: 0 };
    }
    sectorMap[sector].cost += cost;
    sectorMap[sector].mktVal += mktVal;
    sectorMap[sector].netVal += netVal;
    sectorMap[sector].qty += qty;
    sectorMap[sector].count += 1;

    let demandState = mk.ok ? '中性盘口' : '离线';
    let demandBadgeClass = 'badge-neutral';
    const bidAskRatio = mk.ok ? mk.bidAskRatio : 0;
    const demandTightness = mk.ok ? mk.demandTightness : 0;
    const nearBuy5 = mk.ok ? mk.nearBuy5 : 0;
    const nearBuy10 = mk.ok ? mk.nearBuy10 : 0;
    const domSell = mk.ok ? mk.domSell : 0;
    if (mk.ok) {
      const realVolOk = mk.tradeCount24 * unitPrice >= 1500 || mk.tradeCount24 >= 5;
      if (bidAskRatio >= 0.9 && demandTightness >= 0.3 && realVolOk) {
        demandState = '极紧扫货';
        demandBadgeClass = 'badge-lock';
      } else if (bidAskRatio >= 0.9 && demandTightness >= 0.15 && realVolOk) {
        demandState = '近端托底';
        demandBadgeClass = 'badge-lift';
      } else if (bidAskRatio > 0 && bidAskRatio < 0.9) {
        demandState = '价差偏大';
        demandBadgeClass = 'badge-warn';
      } else if (bidAskRatio >= 0.9 && !realVolOk) {
        demandState = '低量防假';
        demandBadgeClass = 'badge-warn';
      }
    }

    const targetPrice = parseFloat(String(row.target_price || '').trim()) || 0;
    const targetDate = String(row.target_date || '').trim();
    const targetNote = String(row.target_note || '').trim();
    const expNetRoiPct = targetPrice > 0 && buyPrice > 0 ? round(((targetPrice * 0.99 - buyPrice) / buyPrice) * 100, 2) : null;
    const toTargetPct = targetPrice > 0 && unitPrice > 0 ? round(((targetPrice - unitPrice) / unitPrice) * 100, 2) : null;

    enrichedHold.push({
      id: String(row.id || ''),
      name: mk.ok && mk.name ? mk.name : String(row.name || ''),
      firepulseId: fid,
      url: mk.ok ? mk.url : `https://www.firepulse.com.cn/cs2/${fid}`,
      sector,
      buyPrice: round(buyPrice, 2),
      qty,
      buyDate,
      cost: round(cost, 2),
      unitPrice: round(unitPrice, 2),
      ypSell: mk.ok ? round(mk.ypSell, 2) : 0,
      ypBuy: mk.ok ? round(mk.ypBuy, 2) : 0,
      buffSell: mk.ok ? round(mk.buffSell, 2) : 0,
      tradeCount24: mk.ok ? mk.tradeCount24 : 0,
      totalSellCount: mk.ok ? mk.totalSellCount : 0,
      bidAskRatio,
      nearBuy5,
      nearBuy10,
      domSell,
      demandTightness,
      demandState,
      demandBadgeCls: demandBadgeClass,
      mktVal: round(mktVal, 2),
      netVal: round(netVal, 2),
      grossPnl: round(grossPnl, 2),
      netPnl: round(netPnl, 2),
      netRoiPct: round(netRoiPct, 2),
      todayRatioStr: mk.ok ? mk.todayRatioStr : '-',
      weekRatioStr: mk.ok ? mk.weekRatioStr : '-',
      vol30d: mk.ok ? mk.vol30d : 0,
      turn30Pct: mk.ok ? mk.turn30Pct : 0,
      sellChg7Pct: mk.ok ? mk.sellChg7Pct : 0,
      sellChg14Pct: mk.ok ? mk.sellChg14Pct : 0,
      sellChg30Pct: mk.ok ? mk.sellChg30Pct : 0,
      uuChg14Pct: mk.ok ? mk.uuChg14Pct : null,
      uuChg30Pct: mk.ok ? mk.uuChg30Pct : null,
      youpinSharePct: mk.ok ? mk.youpinSharePct : 0,
      badge: mk.ok ? mk.badge : opts.offline ? '离线快照' : '拉取失败',
      badgeClass: mk.ok ? mk.badgeClass : 'badge-neutral',
      cdText,
      cdClass,
      cdDaysLeft,
      notes: String(row.notes || ''),
      targetPrice,
      targetDate,
      targetNote,
      expNetRoiPct,
      toTargetPct,
      fetchOk: Boolean(mk.ok),
    });
  }

  const unrealizedPnl = totalNetVal - totalCost;
  const unrealizedPct = totalCost > 0 ? (unrealizedPnl / totalCost) * 100 : 0;

  // 3. Realized trades
  let realizedPnl = 0;
  let winCount = 0;
  const enrichedSold = soldRows.map((row) => {
    const buyPrice = Number(row.buy_price) || 0;
    const sellPrice = Number(row.sell_price) || 0;
    const qty = Math.trunc(Number(row.qty) || 0);
    const cost = buyPrice * qty;
    const netSale = sellPrice * 0.99 * qty;
    const pnl = netSale - cost;
    const roiPct = cost > 0 ? (pnl / cost) * 100 : 0;
    if (pnl > 0.001) winCount++;
    realizedPnl += pnl;

    const bDay = parseDateUtcDays(row.buy_date);
    const sDay = parseDateUtcDays(row.sell_date);
    const holdDays = bDay !== null && sDay !== null ? `${sDay - bDay}天` : '-';

    const sTargetPrice = parseFloat(String(row.target_price || '').trim()) || 0;
    const predDiffPct = sTargetPrice > 0 && sellPrice > 0
      ? round(((sellPrice - sTargetPrice) / sTargetPrice) * 100, 2)
      : null;

    return {
      id: String(row.id || ''),
      name: String(row.name || ''),
      sector: String(row.sector || ''),
      buyPrice: round(buyPrice, 2),
      sellPrice: round(sellPrice, 2),
      qty,
      buyDate: String(row.buy_date || ''),
      sellDate: String(row.sell_date || ''),
      holdDays,
      netPnl: round(pnl, 2),
      roiPct: round(roiPct, 2),
      notes: String(row.notes || ''),
      reviewNote: String(row.review_note || ''),
      targetPrice: sTargetPrice,
      targetDate: String(row.target_date || ''),
      targetNote: String(row.target_note || ''),
      predDiffPct,
    };
  });

  const soldSubText = enrichedSold.length > 0
    ? `${enrichedSold.length} 笔已售 · 胜率 ${Math.round((winCount / enrichedSold.length) * 100)}%`
    : '暂无已售记录';
  const totalPnl = unrealizedPnl + realizedPnl;

  // 4. Sectors
  const sectors = Object.values(sectorMap)
    .sort((a, b) => b.mktVal - a.mktVal)
    .map((s) => {
      const sNetPnl = s.netVal - s.cost;
      const roiPct = s.cost > 0 ? (sNetPnl / s.cost) * 100 : 0;
      const weightPct = totalMktVal > 0 ? (s.mktVal / totalMktVal) * 100 : 0;
      return {
        sector: s.sector,
        qty: s.qty,
        count: s.count,
        cost: round(s.cost, 2),
        mktVal: round(s.mktVal, 2),
        weightPct: round(weightPct, 1),
        netPnl: round(sNetPnl, 2),
        roiPct: round(roiPct, 2),
      };
    });

  // 5. PnL calendar (stored in cloud/state/pnl_calendar.csv, never touches local portfolio/)
  const prevCal = loadCalendarRows().filter((r) => r.date !== todayStr);
  prevCal.sort((a, b) => a.date.localeCompare(b.date));
  const prevTotal = prevCal.length > 0 ? prevCal[prevCal.length - 1].total_pnl : null;
  const dailyDelta = prevTotal !== null ? round(totalPnl - prevTotal, 2) : 0;

  const calendarRows = [
    ...prevCal,
    {
      date: todayStr,
      updated_at: nowStr,
      holding_cost: round(totalCost, 2),
      holding_market_value: round(totalMktVal, 2),
      unrealized_pnl: round(unrealizedPnl, 2),
      unrealized_pct: round(unrealizedPct, 2),
      realized_pnl: round(realizedPnl, 2),
      total_pnl: round(totalPnl, 2),
      daily_delta_pnl: dailyDelta,
      holding_count: totalQty,
    },
  ].sort((a, b) => a.date.localeCompare(b.date));

  // Only persist live runs (or if offline and cloud state doesn't exist yet, skip polluting calendar with buy_price)
  if (!opts.offline) {
    saveCalendarCsv(calendarRows);
  }

  // 6. Monitor items from config.json
  const monitorList = [];
  for (const itemCfg of config.items || []) {
    if (!itemCfg?.enabled) continue;
    const prev = prevState[itemCfg.id] || null;
    let cur = null;
    let hourly = null;

    if (opts.offline) {
      cur = prev;
    } else if (marketCache[itemCfg.id]?.ok) {
      cur = marketCache[itemCfg.id];
    } else {
      try {
        cur = await fetchFirePulseItem(itemCfg.id, itemCfg.firepulse_url);
        nextState[itemCfg.id] = cur;
      } catch (err) {
        console.log(`  [WARN] 盯盘抓取失败 (${itemCfg.id}): ${err.message}`);
        cur = prev;
      }
    }

    if (!cur) continue;

    if (!opts.offline) {
      try {
        const lb = Number(itemCfg.rules?.kline_1h_lookback_hours ?? 24);
        const klineRaw = await fetchFirePulseHourlyKline(itemCfg.id, lb);
        hourly = analyzeHourlyAnomalies(klineRaw, itemCfg.rules, prev?.checkedAt || null);
      } catch (err) {
        console.log(`  [WARN] 拉取时K失败 (${itemCfg.id}): ${err.message}`);
      }
    }

    const evalRes = evaluateAlerts(cur, prev, itemCfg, hourly);
    const report = buildMonitorReport(cur, prev, evalRes, itemCfg, hourly);
    monitorList.push({
      id: itemCfg.id,
      alias: itemCfg.alias || cur.name,
      name: cur.name,
      firepulseUrl: itemCfg.firepulse_url || `https://www.firepulse.com.cn/cs2/${itemCfg.id}`,
      ecoUrl: itemCfg.eco_url || '',
      myBuyOrder: Number(itemCfg.my_buy_order || 0),
      current: cur,
      hourly,
      eval: evalRes,
      report,
    });
  }

  if (!opts.offline) {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(path.join(STATE_DIR, 'state.json'), JSON.stringify(nextState, null, 2), 'utf8');
  }

  // 7. Portfolio smart alerts + scan workbench summary
  const summary = {
    totalCost: round(totalCost, 2),
    totalMktVal: round(totalMktVal, 2),
    totalNetVal: round(totalNetVal, 2),
    totalQty,
    holdingCount: enrichedHold.length,
    unrealizedPnl: round(unrealizedPnl, 2),
    unrealizedPct: round(unrealizedPct, 2),
    realizedPnl: round(realizedPnl, 2),
    soldSubText,
    totalPnl: round(totalPnl, 2),
    dailyDelta,
  };

  const portfolioAlerts = evaluatePortfolioAlerts(enrichedHold, summary);
  const scanRunsData = loadScanRunsFromJs(path.join(ROOT_DIR, 'scan_viewer', 'runs_data.js'));
  const scanSummary = buildScanSummary(scanRunsData);

  const snapshot = {
    meta: {
      updatedAt: nowStr,
      todayDate: todayStr,
      mode: opts.offline ? 'offline' : 'live',
      version: '1.0.0',
    },
    summary,
    sectors,
    holdings: enrichedHold,
    sold: enrichedSold,
    pnlCalendar: calendarRows,
    monitor: monitorList,
    portfolioAlerts,
    scanSummary,
  };

  // 8. Build static site + AI endpoints
  const buildInfo = buildSite({
    rootDir: ROOT_DIR,
    webDir: WEB_DIR,
    distDir: opts.outDir,
    accessToken,
    snapshot,
    scanRunsData,
  });

  // 9. Notifications
  let notifyInfo = { skipped: true, reason: '--no-notify', results: [] };
  if (!opts.noNotify) {
    notifyInfo = await dispatchNotifications({
      snapshot,
      config,
      env: { ...process.env, ACCESS_TOKEN: buildInfo.accessToken },
      forceTest: opts.testNotify,
    });
  }

  console.log('');
  console.log(`=== 云端监控与手机看板构建完成 (${nowStr}) ===`);
  console.log(
    `在持 ${totalQty} 件 | 市值 ¥${summary.totalMktVal.toFixed(2)} | 净浮盈 ${summary.unrealizedPnl >= 0 ? '+' : '-'}¥${Math.abs(summary.unrealizedPnl).toFixed(2)} (${summary.unrealizedPct.toFixed(2)}%)`
  );
  console.log(
    `预警: 持仓${portfolioAlerts.allMessages.length}条 | 盯盘${monitorList.length}款 | 选品跑批${scanSummary.length}份`
  );
  console.log(
    `输出: ${buildInfo.apiDir} (snapshot=${buildInfo.snapshotBytes}B, brief=${buildInfo.briefBytes}B, scanRuns=${buildInfo.scanRunsBytes}B)`
  );
  console.log(`推送: ${JSON.stringify(notifyInfo)}`);
}

main().catch((err) => {
  console.error(`[ERROR] ${err?.stack || err}`);
  process.exit(1);
});
