// Static site + AI Agent API builder (zero dependencies, Node.js 20+ ESM)

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

export function parseCsv(text) {
  if (!text) return [];
  let s = String(text);
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  const rows = [];
  let row = [];
  let field = '';
  let inQ = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQ = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQ = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      // skip
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.trim());
  const out = [];
  for (let r = 1; r < rows.length; r++) {
    const cols = rows[r];
    if (cols.length === 1 && cols[0].trim() === '') continue;
    const obj = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = cols[c] !== undefined ? cols[c] : '';
    }
    out.push(obj);
  }
  return out;
}

function toNum(v, fallback = null) {
  if (v === undefined || v === null || v === '') return fallback;
  const n = parseFloat(String(v).replace(/,/g, '').replace(/%/g, ''));
  return Number.isFinite(n) ? n : fallback;
}

function round(val, dec = 2) {
  const f = 10 ** dec;
  return Math.round(Number(val) * f) / f;
}

function fmtSignedYuan(val) {
  const n = Number(val) || 0;
  const abs = Math.abs(n).toFixed(2);
  if (n > 0.001) return `+¥${abs}`;
  if (n < -0.001) return `-¥${abs}`;
  return '¥0.00';
}

function fmtSignedPct(val, dec = 2) {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return '-';
  const n = Number(val);
  if (n > 0.001) return `+${n.toFixed(dec)}%`;
  if (n < -0.001) return `${n.toFixed(dec)}%`;
  return '0.00%';
}

function mdCell(s) {
  return String(s ?? '').replace(/\|/g, '/').replace(/\r?\n/g, ' ').trim();
}

export function loadScanRunsFromJs(runsDataPath) {
  if (!fs.existsSync(runsDataPath)) {
    return { indexTime: '', holdingIds: [], runs: [] };
  }
  const code = fs.readFileSync(runsDataPath, 'utf8');
  const sandbox = { window: {} };
  vm.runInNewContext(code, sandbox, { timeout: 5000, filename: 'runs_data.js' });
  const w = sandbox.window || {};
  return {
    indexTime: String(w.SCAN_INDEX_TIME || ''),
    holdingIds: Array.isArray(w.MY_HOLDING_IDS) ? w.MY_HOLDING_IDS.map(String) : [],
    runs: Array.isArray(w.PRELOADED_SCAN_RUNS) ? w.PRELOADED_SCAN_RUNS : [],
  };
}

export function buildScanSummary(runsData) {
  const runs = runsData?.runs || [];
  return runs.map((run) => {
    const rawRows = parseCsv(run.csvText || '');
    const demandMap = run.demandMap && typeof run.demandMap === 'object' ? run.demandMap : {};
    const counts = { A: 0, B: 0, C: 0, X: 0 };
    const normalized = [];

    for (let i = 0; i < rawRows.length; i++) {
      const r = rawRows[i];
      const id = String(r.item_id || `row_${i}`).trim();
      const bucketRaw = String(r.bucket || '').trim();
      const bucket = bucketRaw.startsWith('A')
        ? 'A'
        : bucketRaw.startsWith('B')
        ? 'B'
        : bucketRaw.startsWith('C')
        ? 'C'
        : 'X';
      counts[bucket] = (counts[bucket] || 0) + 1;

      const totalSell = toNum(r.total_sell_now, 0) || 0;
      const vol30 = toNum(r.vol_sum_30d, 0) || 0;
      const realTurn30 = totalSell > 0 ? round((vol30 / totalSell) * 100, 1) : 0;

      const dExt = demandMap[id] || {};
      const ypAsk = toNum(r.youpin_ask, null);
      const ypBid = toNum(r.youpin_bid, null);
      const maxCnBid = toNum(r.max_cn_bid, toNum(dExt.max_cn_bid, ypBid));
      const minCnAsk = toNum(r.min_cn_ask, toNum(dExt.min_cn_ask, ypAsk));
      const nearBuy10 = toNum(r.near_buy_10_count, toNum(dExt.near_buy_10_count, null));
      const domSell = toNum(r.dom_sell_count, toNum(dExt.dom_sell_count, null));
      const bidAskRatio = toNum(
        r.bid_ask_ratio,
        toNum(
          dExt.bid_ask_ratio,
          maxCnBid && minCnAsk && minCnAsk > 0 ? round(maxCnBid / minCnAsk, 3) : null
        )
      );
      const demandTightness = toNum(
        r.demand_tightness,
        toNum(
          dExt.demand_tightness,
          nearBuy10 !== null && domSell !== null ? round(nearBuy10 / (domSell + 1), 3) : null
        )
      );
      const amt24 = toNum(r.amount_24h, 0) || 0;
      const realVolOk = amt24 >= 1500 || vol30 >= 30;
      let demandState = String(r.demand_state || '').trim();
      if (!demandState) {
        if (bidAskRatio !== null && bidAskRatio >= 0.9 && demandTightness !== null && demandTightness >= 0.3 && realVolOk) {
          demandState = '极紧扫货';
        } else if (bidAskRatio !== null && bidAskRatio >= 0.9 && demandTightness !== null && demandTightness >= 0.15 && realVolOk) {
          demandState = '近端托底';
        } else if (bidAskRatio !== null && bidAskRatio > 0 && bidAskRatio < 0.9) {
          demandState = '价差偏大';
        } else if (bidAskRatio !== null && bidAskRatio >= 0.9 && !realVolOk) {
          demandState = '低量防假';
        } else {
          demandState = '中性盘口';
        }
      }

      const uuShare = toNum(
        r.youpin_share_pct ?? r.uu_share_pct ?? r.youpin_cn_share_pct ?? r.uu_cn_share_pct,
        null
      );

      normalized.push({
        id,
        name: String(r.name || r.market_hash_name || id).trim(),
        bucket,
        bucketRaw,
        refPrice: toNum(r.ref_price ?? r.price ?? r.youpin_ask, 0) || 0,
        amount24h: amt24,
        realTurn30,
        uuShare,
        sell30: toNum(r.sell_chg_30d_pct, null),
        chg7: toNum(r.price_chg_7d_pct ?? r.chg_7d_pct, null),
        chg30: toNum(r.price_chg_30d_pct ?? r.chg_30d_pct, null),
        chipState: String(r.chip_state || r.chip_label || '').trim(),
        demandTightness,
        bidAskRatio,
        demandState,
        tradeupRole: String(r.tradeup_role || '').trim(),
        sourceName: String(r.source_name || r.origin || r.sector_group || '').trim(),
      });
    }

    const bucketRank = { A: 0, B: 1, C: 2, X: 3 };
    const topCandidates = normalized
      .filter((it) => it.bucket !== 'X' || it.demandState === '极紧扫货')
      .sort((a, b) => {
        const dtA = a.demandState === '极紧扫货' ? 0 : a.demandState === '近端托底' ? 1 : 2;
        const dtB = b.demandState === '极紧扫货' ? 0 : b.demandState === '近端托底' ? 1 : 2;
        if (dtA !== dtB) return dtA - dtB;
        const br = (bucketRank[a.bucket] ?? 9) - (bucketRank[b.bucket] ?? 9);
        if (br !== 0) return br;
        return (b.amount24h || 0) - (a.amount24h || 0);
      })
      .slice(0, 18);

    return {
      id: run.id,
      label: run.label,
      version: run.version,
      updatedAt: run.updatedAt,
      totalCount: rawRows.length,
      counts,
      topCandidates,
    };
  });
}

function buildMobileWorkbenchHtml(rawIndexHtml) {
  const mobileCss = `
<style id="xingmi-mobile-patch">
  @media (max-width: 768px) {
    html, body { font-size: 12.5px; }
    .app { padding: 10px 10px 36px; }
    .topbar { gap: 8px; margin-bottom: 10px; padding-bottom: 10px; }
    .brand h1 { font-size: 16px; }
    .controls-right { width: 100%; }
    #runSelect { width: 100%; }
    .presets { flex-wrap: nowrap; overflow-x: auto; -webkit-overflow-scrolling: touch; padding-bottom: 4px; }
    .preset-btn { flex-shrink: 0; white-space: nowrap; }
    .filter-card { padding: 10px; }
    .filter-row { gap: 6px; }
    .search-box { width: 100%; }
    .num-input { width: 66px; }
    .kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; }
    .kpi { padding: 8px 10px; }
    .kpi .kv { font-size: 15px; }
    .tabs { width: 100%; overflow-x: auto; }
    .tab-btn { padding: 6px 10px; font-size: 12px; white-space: nowrap; flex-shrink: 0; }
    .table-wrap { -webkit-overflow-scrolling: touch; max-height: 62vh; }
    .canvas-box { height: 340px; }
    .report-body { padding: 12px 14px; }
    .drawer { width: 100vw; max-width: 100vw; }
    .drawer-head { flex-wrap: wrap; padding: 12px; }
    .drawer-content { padding: 12px 12px 32px; }
  }
</style>
`;
  let html = String(rawIndexHtml);
  if (!html.includes('name="robots"')) {
    html = html.replace(
      '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
      '<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">\n<meta name="robots" content="noindex, nofollow">'
    );
  }
  if (html.includes('</head>')) {
    html = html.replace('</head>', `${mobileCss}</head>`);
  } else {
    html = mobileCss + html;
  }
  return html;
}

export function buildAgentBriefMarkdown(snapshot) {
  const m = snapshot.meta || {};
  const s = snapshot.summary || {};
  const lines = [];

  lines.push('# CS2 持仓与选品监控简报（AI Agent 专用版）');
  lines.push('');
  lines.push(`- 更新时间（CST）：\`${m.updatedAt || ''}\``);
  lines.push(`- 数据模式：\`${m.mode || 'live'}\`（数据源：FirePulse 免登录公开接口，悠悠卖一估值）`);
  lines.push(`- 完整无损数据端点：同目录 \`./snapshot.json\`（持仓+预警+日历）与 \`./scan_runs.json\`（全量 79 列选品跑批）`);
  lines.push('');

  lines.push('## 核心指标口径速查（给 AI 的定义说明）');
  lines.push('- **扣1%净浮盈**：`(悠悠卖一 × 数量 × 0.99) - 买入总成本`（按卖出费 1% 计；提现另扣 1%）。');
  lines.push('- **UU占比 / 防做T体检**：悠悠有品在售 ÷ 国内四平台在售。`UU放量砸盘` / `做T内卷` 为筹码偏弱警示；`真锁仓` / `活跃去库` / `缩量抬升` 为偏强结构（含牛市真去库豁免）。');
  lines.push('- **防假求购紧度 (5%~10%)**：国内四平台买一价下 10% 内有效求购量 ÷ (国内四平台在售+1)；配合 `买/卖 ≥ 0.90` 与真实成交量判定 `极紧扫货` / `近端托底` / `低量防假`。');
  lines.push('- **真30d换手率**：`30日成交量 ÷ 当前全网在售 × 100%`（偏低代表锁仓，极高且不缩量警惕做T）。');
  lines.push('- **预期价 (targetPrice)**：仅用于记录与校准历史预测准度，**不作为机械止盈线**。');
  lines.push('');

  lines.push('## 一、账户总览 KPI');
  lines.push('| 指标 | 数值 | 说明 |');
  lines.push('| :--- | ---: | :--- |');
  lines.push(`| 持仓总市值 (毛) | ¥${Number(s.totalMktVal || 0).toFixed(2)} | 在持 ${s.totalQty || 0} 件 / ${s.holdingCount || 0} 条记录 |`);
  lines.push(`| 扣1%净变现估值 | ¥${Number(s.totalNetVal || 0).toFixed(2)} | 提现另扣 1% |`);
  lines.push(`| 持仓总成本 | ¥${Number(s.totalCost || 0).toFixed(2)} | - |`);
  lines.push(`| 实时净浮盈 | ${fmtSignedYuan(s.unrealizedPnl)} | 收益率 ${fmtSignedPct(s.unrealizedPct)} |`);
  lines.push(`| 已落袋净利 | ${fmtSignedYuan(s.realizedPnl)} | ${s.soldSubText || ''} |`);
  lines.push(`| 综合总盈亏 | ${fmtSignedYuan(s.totalPnl)} | 较上一记录日 ${fmtSignedYuan(s.dailyDelta)} |`);
  lines.push('');

  lines.push('## 二、板块仓位分布');
  lines.push('| 板块 | 件数 | 成本 | 市值 | 权重 | 扣费浮盈 | 收益率 |');
  lines.push('| :--- | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const sec of snapshot.sectors || []) {
    const warn = sec.weightPct > 45 ? ' ⚠️仓位过重' : '';
    lines.push(
      `| ${mdCell(sec.sector)}${warn} | ${sec.qty} | ¥${sec.cost.toFixed(2)} | ¥${sec.mktVal.toFixed(2)} | ${sec.weightPct.toFixed(1)}% | ${fmtSignedYuan(sec.netPnl)} | ${fmtSignedPct(sec.roiPct)} |`
    );
  }
  lines.push('');

  lines.push('## 三、持仓明细全量表');
  lines.push('| ID | 饰品 | 板块 | 量 | 均价 | 现价(UU/B) | 净浮盈 | 收益率 | 今日/7日 | CD | 体检(UU/14d/30d/换手) | 求购(紧度/买÷卖) | 预期(距现价/备注) |');
  lines.push('| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | :--- | :--- | :--- | :--- | :--- |');
  for (const h of snapshot.holdings || []) {
    const pxStr = h.fetchOk ? `¥${h.ypSell.toFixed(2)}/B¥${h.buffSell.toFixed(2)}` : `¥${h.unitPrice.toFixed(2)}(离线)`;
    const chipStr = h.fetchOk
      ? `${h.badge} UU${h.youpinSharePct.toFixed(1)}% 14d${fmtSignedPct(h.sellChg14Pct, 1)} 30d${fmtSignedPct(h.sellChg30Pct, 1)} 换${h.turn30Pct.toFixed(1)}%`
      : h.badge;
    const demStr = h.fetchOk
      ? `${h.demandState} ${h.demandTightness.toFixed(2)} / ${Math.round(h.bidAskRatio * 100)}%`
      : '-';
    const tpStr = h.targetPrice > 0
      ? `¥${h.targetPrice.toFixed(0)} (${h.toTargetPct !== null ? fmtSignedPct(h.toTargetPct, 1) : '-'}) ${mdCell(h.targetNote)}`
      : '-';
    lines.push(
      `| ${h.id} | ${mdCell(h.name)} | ${mdCell(h.sector)} | ${h.qty} | ¥${h.buyPrice.toFixed(2)} | ${pxStr} | ${fmtSignedYuan(h.netPnl)} | ${fmtSignedPct(h.netRoiPct)} | ${h.todayRatioStr}/${h.weekRatioStr} | ${h.cdText} | ${chipStr} | ${demStr} | ${tpStr} |`
    );
  }
  lines.push('');

  lines.push('## 四、预警与盯盘监控');
  const pa = snapshot.portfolioAlerts || {};
  lines.push(`### 4.1 持仓智能预警（紧急=${pa.hasUrgent ? '是' : '否'}）`);
  if ((pa.allMessages || []).length === 0) {
    lines.push('- 当前持仓暂无达标、砸盘/做T、今日解CD或±10%异动触发。');
  } else {
    for (const msg of pa.allMessages) lines.push(`- ${msg}`);
  }
  lines.push('');

  lines.push('### 4.2 重点盯盘监控（config.json）');
  for (const mon of snapshot.monitor || []) {
    lines.push(`- **${mon.alias || mon.name}** · 状态 \`${mon.eval?.level || 'NORMAL'}\` · ${mon.eval?.advice || ''}`);
    for (const a of mon.eval?.alerts || []) lines.push(`  - ${a}`);
    if (mon.report?.gapJudge) lines.push(`  - 差距研判：${mon.report.gapJudge}`);
  }
  lines.push('');

  lines.push('## 五、已落袋交易复盘');
  if ((snapshot.sold || []).length === 0) {
    lines.push('- 暂无已售记录');
  } else {
    lines.push('| ID | 饰品 | 量 | 买价 | 卖价 | 日期 | 净利 | 收益率 | 复盘备注 |');
    lines.push('| :--- | :--- | ---: | ---: | ---: | :--- | ---: | ---: | :--- |');
    for (const sd of snapshot.sold || []) {
      lines.push(
        `| ${sd.id} | ${mdCell(sd.name)} | ${sd.qty} | ¥${sd.buyPrice.toFixed(2)} | ¥${sd.sellPrice.toFixed(2)} | ${sd.buyDate || '-'}→${sd.sellDate || '-'} | ${fmtSignedYuan(sd.netPnl)} | ${fmtSignedPct(sd.roiPct)} | ${mdCell(sd.reviewNote || sd.notes || '-')} |`
      );
    }
  }
  lines.push('');

  lines.push('## 六、选品工作台跑批精华');
  for (const run of snapshot.scanSummary || []) {
    lines.push(`### ${run.label}（共 ${run.totalCount} 款 · A:${run.counts.A} / B:${run.counts.B} / C:${run.counts.C} / X:${run.counts.X}）`);
    if (run.topCandidates.length > 0) {
      lines.push('| 归类 | 饰品 | 现价 | 24h额 | 真换手 | UU占比 | 30d在售 | 7d/30d涨跌 | 筹码状态 | 求购紧度 | 炼金角色 |');
      lines.push('| :--- | :--- | ---: | ---: | ---: | ---: | ---: | :--- | :--- | :--- | :--- |');
      for (const it of run.topCandidates.slice(0, 12)) {
        lines.push(
          `| ${it.bucket} | ${mdCell(it.name)} | ¥${it.refPrice.toFixed(1)} | ¥${Math.round(it.amount24h)} | ${it.realTurn30.toFixed(1)}% | ${it.uuShare !== null ? it.uuShare.toFixed(1) + '%' : '-'} | ${fmtSignedPct(it.sell30, 1)} | ${fmtSignedPct(it.chg7, 1)}/${fmtSignedPct(it.chg30, 1)} | ${mdCell(it.chipState || '-')} | ${it.demandState}${it.demandTightness !== null ? '(' + it.demandTightness.toFixed(2) + ')' : ''} | ${mdCell(it.tradeupRole || '-')} |`
        );
      }
    }
    lines.push('');
  }

  lines.push('---');
  lines.push('提示：如需查看全部 79 列候选标的和各平台明细，请继续读取同目录下的 `./scan_runs.json` 与 `./snapshot.json`。');
  return lines.join('\n') + '\n';
}

export function buildLlmsTxt(snapshot) {
  const m = snapshot.meta || {};
  return [
    '# 小星咪 CS2 持仓与选品监控数据接口 (llms.txt)',
    '',
    `> 更新时间（CST）：${m.updatedAt || ''}`,
    '> 隐私静态只读接口。提供完整 CS2 饰品持仓估值、防做T体检、防假求购紧度、重点盯盘预警、盈亏日历与多跑批选品工作台数据。',
    '',
    '## 可用端点（相对当前目录）',
    '- [agent_brief.md](./agent_brief.md): 精简 Markdown 分析简报（推荐 AI Agent 优先读取，含全部口径定义、持仓表、预警与 Top 选品）',
    '- [snapshot.json](./snapshot.json): 完整无损持仓快照 JSON（meta, summary, sectors, holdings, sold, pnlCalendar, monitor, portfolioAlerts, scanSummary）',
    '- [scan_runs.json](./scan_runs.json): 完整无损选品工作台跑批 JSON（含全部 CSV 原文、Markdown 研报与求购盘口映射）',
    '- [workbench.html](./workbench.html): 移动端适配版交互选品分析工作台',
    '',
    '## 推荐分析维度',
    '1. 持仓健康体检：评估各板块集中度（>45%过重）、UU占比过高/放量回流标的、以及低量防假风险。',
    '2. 节奏与CD规划：结合 7 天交易 CD 状态与距预期价空间，给出分批止盈/观望/补仓建议（注意净收益按扣 1% 卖出费算，提现另扣 1%）。',
    '3. 换仓与选品对比：交叉对比 `portfolio` 弱势标的与 `scanSummary` / `scan_runs.json` 中的 A/B 类真锁仓、极紧扫货候选。',
    '',
  ].join('\n');
}

export function buildSite({
  rootDir,
  webDir,
  distDir,
  accessToken,
  snapshot,
  scanRunsData,
}) {
  const token = String(accessToken || 'local').trim();
  const safeToken = token.replace(/[^A-Za-z0-9_-]/g, '');
  if (!safeToken) throw new Error('ACCESS_TOKEN 非法，仅允许字母/数字/-/_');

  // Clean and recreate dist
  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(distDir, { recursive: true });

  // Copy static PWA shell
  for (const name of ['index.html', 'manifest.json', 'sw.js', 'icon.svg']) {
    const src = path.join(webDir, name);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(distDir, name));
    }
  }

  fs.writeFileSync(path.join(distDir, 'robots.txt'), 'User-agent: *\nDisallow: /\n', 'utf8');
  fs.writeFileSync(path.join(distDir, '.nojekyll'), '', 'utf8');

  // Tokenized private data directory
  const outDir = path.join(distDir, 'a', safeToken);
  fs.mkdirSync(outDir, { recursive: true });

  // Holding IDs for workbench badge highlighting
  const holdingIds = Array.from(
    new Set((snapshot.holdings || []).map((h) => String(h.firepulseId || '').trim()).filter(Boolean))
  );
  const runsPayload = {
    indexTime: scanRunsData?.indexTime || snapshot?.meta?.updatedAt || '',
    holdingIds,
    runs: scanRunsData?.runs || [],
  };

  // Write JSON endpoints
  fs.writeFileSync(path.join(outDir, 'snapshot.json'), JSON.stringify(snapshot, null, 2), 'utf8');
  fs.writeFileSync(path.join(outDir, 'scan_runs.json'), JSON.stringify(runsPayload), 'utf8');

  // Write runs_data.js for workbench.html
  const runsJs = [
    `// Generated by cloud/build_site.mjs at ${snapshot?.meta?.updatedAt || ''}`,
    `window.SCAN_INDEX_TIME = ${JSON.stringify(runsPayload.indexTime)};`,
    `window.MY_HOLDING_IDS = ${JSON.stringify(holdingIds)};`,
    `window.PRELOADED_SCAN_RUNS = ${JSON.stringify(runsPayload.runs).replace(/<\/script>/gi, '<\\/script>')};`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(outDir, 'runs_data.js'), runsJs, 'utf8');

  // Build mobile-enhanced workbench.html
  const srcWorkbench = path.join(rootDir, 'scan_viewer', 'index.html');
  if (fs.existsSync(srcWorkbench)) {
    const rawWb = fs.readFileSync(srcWorkbench, 'utf8');
    fs.writeFileSync(path.join(outDir, 'workbench.html'), buildMobileWorkbenchHtml(rawWb), 'utf8');
  }

  // Write AI Agent endpoints
  const briefMd = buildAgentBriefMarkdown(snapshot);
  const llmsTxt = buildLlmsTxt(snapshot);
  fs.writeFileSync(path.join(outDir, 'agent_brief.md'), briefMd, 'utf8');
  fs.writeFileSync(path.join(outDir, 'llms.txt'), llmsTxt, 'utf8');

  return {
    distDir,
    apiDir: outDir,
    accessToken: safeToken,
    briefBytes: Buffer.byteLength(briefMd, 'utf8'),
    snapshotBytes: fs.statSync(path.join(outDir, 'snapshot.json')).size,
    scanRunsBytes: fs.statSync(path.join(outDir, 'scan_runs.json')).size,
  };
}
