// Zero-dependency multi-channel notifier: WeChat PushPlus + Qmsg酱 + QQ邮箱 SMTP SSL (smtp.qq.com:465) + optional Webhook

import tls from 'node:tls';

function fmtSignedYuan(val) {
  const n = Number(val) || 0;
  const abs = Math.abs(n).toFixed(2);
  if (n > 0.001) return `+¥${abs}`;
  if (n < -0.001) return `-¥${abs}`;
  return '¥0.00';
}

function fmtSignedPct(val) {
  const n = Number(val) || 0;
  if (n > 0.001) return `+${n.toFixed(2)}%`;
  if (n < -0.001) return `${n.toFixed(2)}%`;
  return '0.00%';
}

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildBaseUrl(siteBaseUrl, accessToken) {
  const base = String(siteBaseUrl || '').trim().replace(/\/+$/, '');
  if (!base) return { appUrl: '', briefUrl: '' };
  const tok = encodeURIComponent(accessToken || '');
  return {
    appUrl: tok ? `${base}/#token=${tok}` : `${base}/`,
    briefUrl: tok ? `${base}/a/${tok}/agent_brief.md` : '',
  };
}

export async function sendPushPlus(token, { title, content, template = 'html' }) {
  const cleanToken = String(token || '').trim();
  if (!cleanToken) throw new Error('PUSHPLUS_TOKEN 为空');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const resp = await fetch('https://www.pushplus.plus/send', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: cleanToken,
        title: String(title || 'CS2 行情简报'),
        content: String(content || ''),
        template,
      }),
    });
    const text = await resp.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // non-json response
    }
    if (!resp.ok || !json || Number(json.code) !== 200) {
      throw new Error(
        `PushPlus 推送失败 (HTTP ${resp.status}, code=${json?.code ?? '?'}): ${json?.msg || text.slice(0, 140)}`
      );
    }
    return { ok: true, channel: 'pushplus', info: json.msg || 'sent' };
  } finally {
    clearTimeout(timer);
  }
}

export async function sendQmsg(key, msg, qq = '') {
  const cleanKey = String(key || '').trim();
  if (!cleanKey) throw new Error('QMSG_KEY 为空');
  const url = `https://qmsg.zendee.cn/send/${encodeURIComponent(cleanKey)}`;
  const body = new URLSearchParams();
  body.set('msg', msg);
  if (qq && String(qq).trim()) {
    body.set('qq', String(qq).trim());
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const resp = await fetch(url, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: body.toString(),
    });
    const text = await resp.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // non-json response
    }
    if (!resp.ok || (json && json.success === false)) {
      throw new Error(`Qmsg 推送失败 (HTTP ${resp.status}): ${json?.reason || text.slice(0, 120)}`);
    }
    return { ok: true, channel: 'qmsg', info: json?.reason || 'sent' };
  } finally {
    clearTimeout(timer);
  }
}

function wrapBase64(str) {
  const b64 = Buffer.from(str, 'utf8').toString('base64');
  return b64.match(/.{1,76}/g)?.join('\r\n') || '';
}

function encodeMimeHeader(text) {
  return `=?UTF-8?B?${Buffer.from(String(text), 'utf8').toString('base64')}?=`;
}

export async function sendQqMail({ user, authCode, to, subject, text, html }) {
  const fromAddr = String(user || '').trim();
  const pass = String(authCode || '').replace(/\s+/g, '');
  const toAddr = String(to || fromAddr).trim();
  if (!fromAddr || !pass) throw new Error('QQ_MAIL_USER 或 QQ_MAIL_AUTH_CODE 为空');

  const boundary = `----xingmi_${Date.now().toString(16)}`;
  const mime = [
    `From: ${encodeMimeHeader('小星咪 CS2 监控')} <${fromAddr}>`,
    `To: <${toAddr}>`,
    `Subject: ${encodeMimeHeader(subject)}`,
    'MIME-Version: 1.0',
    `Date: ${new Date().toUTCString()}`,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(text || ''),
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(html || `<pre>${escHtml(text || '')}</pre>`),
    '',
    `--${boundary}--`,
    '',
  ].join('\r\n');

  // Dot-stuffing per RFC 5321
  const safeBody = mime.replace(/\r\n\./g, '\r\n..');

  await new Promise((resolve, reject) => {
    const socket = tls.connect({
      host: 'smtp.qq.com',
      port: 465,
      servername: 'smtp.qq.com',
    });

    socket.setTimeout(20000);
    let buffer = '';
    let settled = false;
    let resolver = null;

    const finish = (err) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch {}
      if (err) reject(err);
      else resolve();
    };

    socket.on('error', finish);
    socket.on('timeout', () => finish(new Error('QQ邮箱 SMTP 连接超时')));

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\r\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line) continue;
        // Multi-line SMTP reply ends when char 4 is space (e.g., "250 OK")
        if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) {
          const code = Number(line.slice(0, 3));
          const cb = resolver;
          resolver = null;
          if (cb) cb({ code, line });
        }
      }
    });

    const waitReply = () =>
      new Promise((res, rej) => {
        if (settled) return rej(new Error('SMTP 连接已关闭'));
        resolver = res;
      });

    const sendCmd = async (cmd, expectedCodes) => {
      const p = waitReply();
      socket.write(`${cmd}\r\n`);
      const reply = await p;
      if (!expectedCodes.includes(reply.code)) {
        throw new Error(`SMTP 异常 [${reply.code}]: ${reply.line}`);
      }
      return reply;
    };

    (async () => {
      const greet = await waitReply();
      if (greet.code !== 220) throw new Error(`SMTP 欢迎异常: ${greet.line}`);
      await sendCmd('EHLO xingmi-cs2.local', [250]);
      await sendCmd('AUTH LOGIN', [334]);
      await sendCmd(Buffer.from(fromAddr, 'utf8').toString('base64'), [334]);
      await sendCmd(Buffer.from(pass, 'utf8').toString('base64'), [235]);
      await sendCmd(`MAIL FROM:<${fromAddr}>`, [250]);
      await sendCmd(`RCPT TO:<${toAddr}>`, [250, 251]);
      await sendCmd('DATA', [354]);
      const endP = waitReply();
      socket.write(`${safeBody}\r\n.\r\n`);
      const endReply = await endP;
      if (endReply.code !== 250) {
        throw new Error(`SMTP 发送正文失败 [${endReply.code}]: ${endReply.line}`);
      }
      try { await sendCmd('QUIT', [221]); } catch {}
      finish(null);
    })().catch(finish);
  });

  return { ok: true, channel: 'qq_mail', info: `sent to ${toAddr}` };
}

export async function sendWebhook(webhookUrl, payload) {
  const url = String(webhookUrl || '').trim();
  if (!url) throw new Error('WEBHOOK_URL 为空');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const resp = await fetch(url, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) throw new Error(`Webhook HTTP ${resp.status}`);
    return { ok: true, channel: 'webhook', info: `HTTP ${resp.status}` };
  } finally {
    clearTimeout(timer);
  }
}

function sanitizeQmsgText(str) {
  return String(str ?? '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\S*\.github\.io\S*/gi, '')
    .replace(/砸盘/g, '下探')
    .replace(/骗炮/g, '虚晃')
    .replace(/暴涨/g, '大涨')
    .replace(/暴跌/g, '大跌')
    .replace(/提现/g, '结算')
    .replace(/求购/g, '买单')
    .replace(/做T/g, '高频换手')
    .replace(/庄盘/g, '关注盘')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function formatQqMessage(snapshot, siteBaseUrl = '', accessToken = '') {
  const s = snapshot?.summary || {};
  const mList = snapshot?.monitor || [];
  const pa = snapshot?.portfolioAlerts || {};
  const { appUrl, briefUrl } = buildBaseUrl(siteBaseUrl, accessToken);

  const monitorUrgent = mList.filter((m) => m.eval?.level && m.eval.level !== 'NORMAL');
  const hasUrgent = monitorUrgent.length > 0 || Boolean(pa.hasUrgent);
  const statusTag = hasUrgent ? '🚨异动预警' : '📊例行简报';
  const shortTime = String(snapshot?.meta?.updatedAt || '').slice(5, 16);

  const subject = `[CS2${statusTag}] 净浮盈 ${fmtSignedYuan(s.unrealizedPnl)} (${fmtSignedPct(s.unrealizedPct)}) · ${shortTime}`;

  const lines = [
    `【小星咪 CS2 ${statusTag}】${shortTime}`,
    `总市值：¥${Number(s.totalMktVal || 0).toFixed(2)}（净变现 ¥${Number(s.totalNetVal || 0).toFixed(2)}）`,
    `净浮盈：${fmtSignedYuan(s.unrealizedPnl)}（${fmtSignedPct(s.unrealizedPct)}）`,
    `已落袋：${fmtSignedYuan(s.realizedPnl)} ｜ 综合：${fmtSignedYuan(s.totalPnl)}（日 ${fmtSignedYuan(s.dailyDelta)}）`,
  ];

  if (mList.length > 0) {
    lines.push('');
    lines.push('【盯盘监控】');
    for (const m of mList) {
      const yp = m.current?.platforms?.youpin?.sellPrice ?? 0;
      const lvl = m.eval?.level || 'NORMAL';
      const icon = lvl === 'DANGER' ? '🔴' : lvl === 'BULL' ? '🟢' : lvl === 'WATCH' ? '🟡' : '⚪';
      lines.push(`${icon} ${m.alias || m.name}：¥${Number(yp).toFixed(2)}（今日 ${m.current?.todayRatioStr || '-'}）`);
      if (m.eval?.alerts?.[0]) {
        lines.push(`   ${m.eval.alerts[0]}`);
      }
    }
  }

  if (pa.allMessages && pa.allMessages.length > 0) {
    lines.push('');
    lines.push('【持仓提醒】');
    for (const msg of pa.allMessages.slice(0, 6)) {
      lines.push(`• ${msg}`);
    }
  } else {
    lines.push('');
    lines.push('• 持仓暂无达标/砸盘/大波动触发');
  }

  if (appUrl || briefUrl) {
    lines.push('');
    if (appUrl) lines.push(`📱 手机看板：${appUrl}`);
    if (briefUrl) lines.push(`🤖 AI简报源：${briefUrl}`);
  }

  const text = lines.join('\n');

  const alertHtml = (pa.allMessages || []).length
    ? pa.allMessages.slice(0, 8).map((x) => `<li style="margin:4px 0;">${escHtml(x)}</li>`).join('')
    : '<li style="color:#6b7280;">持仓暂无达标/砸盘/大波动触发</li>';

  const monitorHtml = mList
    .map((m) => {
      const yp = Number(m.current?.platforms?.youpin?.sellPrice ?? 0).toFixed(2);
      const lvl = m.eval?.level || 'NORMAL';
      const badgeColor =
        lvl === 'DANGER' ? '#ef4444' : lvl === 'BULL' ? '#22c55e' : lvl === 'WATCH' ? '#eab308' : '#64748b';
      return `<div style="padding:10px 12px;margin:8px 0;background:#171c26;border-left:4px solid ${badgeColor};border-radius:6px;">
        <div style="font-weight:700;color:#e6ebf5;">${escHtml(m.alias || m.name)} · ¥${yp}（今日 ${escHtml(m.current?.todayRatioStr || '-')}）</div>
        <div style="font-size:13px;color:#cbd5e1;margin-top:4px;">${escHtml(m.eval?.advice || '')}</div>
        <div style="font-size:12px;color:#94a3b8;margin-top:3px;">${escHtml((m.eval?.alerts || []).join('；'))}</div>
      </div>`;
    })
    .join('');

  const linksHtml = appUrl || briefUrl
    ? `<div style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3344;">
        ${appUrl ? `<a href="${escHtml(appUrl)}" style="display:inline-block;padding:8px 14px;background:#3b82f6;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;margin-right:8px;">📱 打开手机看板</a>` : ''}
        ${briefUrl ? `<a href="${escHtml(briefUrl)}" style="display:inline-block;padding:8px 14px;background:#1f2937;color:#93c5fd;text-decoration:none;border:1px solid #3b82f6;border-radius:6px;">🤖 复制 AI 简报</a>` : ''}
      </div>`
    : '';

  const wechatHtml = `<div style="max-width:600px;margin:0 auto;background:#141a24;border:1px solid #2a3344;border-radius:12px;padding:18px;color:#e6ebf5;font-family:'Microsoft YaHei',system-ui,sans-serif;">
      <h2 style="margin:0 0 6px;font-size:18px;color:#e6ebf5;">小星咪 CS2 ${escHtml(statusTag)}</h2>
      <div style="font-size:12px;color:#8b98ae;margin-bottom:14px;">更新时间：${escHtml(snapshot?.meta?.updatedAt || '')}</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:14px;">
        <div style="background:#171c26;padding:10px;border-radius:8px;border:1px solid #2a3344;">
          <div style="font-size:12px;color:#8b98ae;">总市值 / 净变现</div>
          <div style="font-size:16px;font-weight:700;color:#e6ebf5;">¥${Number(s.totalMktVal || 0).toFixed(2)}</div>
          <div style="font-size:11px;color:#94a3b8;">扣1%净 ¥${Number(s.totalNetVal || 0).toFixed(2)}</div>
        </div>
        <div style="background:#171c26;padding:10px;border-radius:8px;border:1px solid #2a3344;">
          <div style="font-size:12px;color:#8b98ae;">实时净浮盈</div>
          <div style="font-size:16px;font-weight:700;color:${Number(s.unrealizedPnl || 0) >= 0 ? '#f85149' : '#3fb950'};">${escHtml(fmtSignedYuan(s.unrealizedPnl))}</div>
          <div style="font-size:11px;color:#94a3b8;">${escHtml(fmtSignedPct(s.unrealizedPct))} · 日 ${escHtml(fmtSignedYuan(s.dailyDelta))}</div>
        </div>
      </div>
      ${monitorHtml}
      <div style="margin-top:12px;">
        <div style="font-size:13px;font-weight:700;margin-bottom:6px;color:#e6ebf5;">持仓智能提醒</div>
        <ul style="margin:0;padding-left:18px;font-size:13px;line-height:1.6;color:#cbd5e1;">${alertHtml}</ul>
      </div>
      ${linksHtml}
    </div>`;

  const html = `<!DOCTYPE html><html><body style="margin:0;padding:16px;background:#0f131a;color:#e6ebf5;font-family:'Microsoft YaHei',system-ui,sans-serif;">${wechatHtml}</body></html>`;

  const qmsgTag = hasUrgent ? '异动提醒' : '例行简报';
  const qmsgLines = [
    `CS2${qmsgTag} ${shortTime}`,
    `总市值: ${Number(s.totalMktVal || 0).toFixed(2)}元 (净 ${Number(s.totalNetVal || 0).toFixed(2)}元)`,
    `净浮盈: ${fmtSignedYuan(s.unrealizedPnl).replace(/¥/g, '')}元 (${fmtSignedPct(s.unrealizedPct)})`,
    `已落袋: ${fmtSignedYuan(s.realizedPnl).replace(/¥/g, '')}元 | 综合: ${fmtSignedYuan(s.totalPnl).replace(/¥/g, '')}元 (日 ${fmtSignedYuan(s.dailyDelta).replace(/¥/g, '')}元)`,
  ];

  if (mList.length > 0) {
    qmsgLines.push('盯盘动态:');
    for (const m of mList) {
      const yp = m.current?.platforms?.youpin?.sellPrice ?? 0;
      const lvl = m.eval?.level || 'NORMAL';
      const label = lvl === 'DANGER' ? '风险' : lvl === 'BULL' ? '积极' : lvl === 'WATCH' ? '关注' : '平稳';
      qmsgLines.push(`- [${label}] ${sanitizeQmsgText(m.alias || m.name)} ${Number(yp).toFixed(2)}元 (今日 ${sanitizeQmsgText(m.current?.todayRatioStr || '-')})`);
      if (m.eval?.alerts?.[0]) {
        qmsgLines.push(`  ${sanitizeQmsgText(m.eval.alerts[0])}`);
      }
    }
  }

  if (pa.allMessages && pa.allMessages.length > 0) {
    qmsgLines.push('持仓提醒:');
    for (const msg of pa.allMessages.slice(0, 5)) {
      qmsgLines.push(`- ${sanitizeQmsgText(msg)}`);
    }
  } else {
    qmsgLines.push('持仓状态: 暂无达标或异动触发');
  }
  qmsgLines.push('请打开手机桌面 CS2看板 查看完整详情');

  const qmsgText = qmsgLines.join('\n');
  const qmsgFallbackText = [
    `CS2${qmsgTag} ${shortTime}`,
    `总市值: ${Number(s.totalMktVal || 0).toFixed(2)}元`,
    `净浮盈: ${fmtSignedYuan(s.unrealizedPnl).replace(/¥/g, '')}元 (${fmtSignedPct(s.unrealizedPct)})`,
    `综合: ${fmtSignedYuan(s.totalPnl).replace(/¥/g, '')}元 (日 ${fmtSignedYuan(s.dailyDelta).replace(/¥/g, '')}元)`,
    '请打开桌面CS2看板查看详情',
  ].join('\n');

  return { subject, text, html, wechatHtml, qmsgText, qmsgFallbackText, hasUrgent };
}

export async function dispatchNotifications({ snapshot, config = {}, env = process.env, forceTest = false }) {
  const mode = String(env.NOTIFY_MODE || config.notify_mode || 'daily_plus_alert').trim().toLowerCase();
  const siteBaseUrl = String(env.SITE_BASE_URL || config.site_base_url || '').trim();
  const accessToken = String(env.ACCESS_TOKEN || '').trim();

  const payload = formatQqMessage(snapshot, siteBaseUrl, accessToken);
  const shouldSend = forceTest || mode === 'always' || mode === 'daily_plus_alert' || (mode === 'alert_only' && payload.hasUrgent);

  if (!shouldSend) {
    return { skipped: true, reason: `NOTIFY_MODE=${mode} 且无紧急异动`, results: [] };
  }

  const results = [];
  const pushplusToken = String(env.PUSHPLUS_TOKEN || '').trim();
  const qmsgKey = String(env.QMSG_KEY || '').trim();
  const qmsgQq = String(env.QMSG_QQ || '').trim();
  const qqMailUser = String(env.QQ_MAIL_USER || '').trim();
  const qqMailAuth = String(env.QQ_MAIL_AUTH_CODE || '').trim();
  const qqMailTo = String(env.QQ_MAIL_TO || '').trim();
  const webhookUrl = String(env.WEBHOOK_URL || '').trim();

  if (pushplusToken) {
    try {
      results.push(
        await sendPushPlus(pushplusToken, {
          title: payload.subject,
          content: payload.wechatHtml,
          template: 'html',
        })
      );
    } catch (err) {
      results.push({ ok: false, channel: 'pushplus', error: err.message });
    }
  }

  if (qmsgKey) {
    try {
      results.push(await sendQmsg(qmsgKey, payload.qmsgText, qmsgQq));
    } catch (err) {
      const msg = String(err?.message || err);
      if (/违规|拦截|敏感|违禁/.test(msg)) {
        try {
          await sendQmsg(qmsgKey, payload.qmsgFallbackText, qmsgQq);
          results.push({ ok: true, channel: 'qmsg', info: 'sent (fallback)' });
        } catch (fallbackErr) {
          results.push({ ok: false, channel: 'qmsg', error: `${msg} | fallback: ${fallbackErr.message}` });
        }
      } else {
        results.push({ ok: false, channel: 'qmsg', error: msg });
      }
    }
  }

  if (qqMailUser && qqMailAuth) {
    try {
      results.push(
        await sendQqMail({
          user: qqMailUser,
          authCode: qqMailAuth,
          to: qqMailTo || qqMailUser,
          subject: payload.subject,
          text: payload.text,
          html: payload.html,
        })
      );
    } catch (err) {
      results.push({ ok: false, channel: 'qq_mail', error: err.message });
    }
  }

  if (webhookUrl) {
    try {
      results.push(
        await sendWebhook(webhookUrl, {
          title: payload.subject,
          content: payload.text,
          hasUrgent: payload.hasUrgent,
          updatedAt: snapshot?.meta?.updatedAt || '',
        })
      );
    } catch (err) {
      results.push({ ok: false, channel: 'webhook', error: err.message });
    }
  }

  if (results.length === 0) {
    return {
      skipped: true,
      reason: '未配置任何推送通道（PUSHPLUS_TOKEN / QMSG_KEY / QQ_MAIL_USER）',
      results: [],
    };
  }

  return { skipped: false, reason: 'dispatched', results };
}
