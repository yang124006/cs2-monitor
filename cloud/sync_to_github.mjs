// Zero-Git GitHub REST API uploader (Node.js 20+ ESM)
// Uploads the cloud engine, workflow, config.json, and privacy-scrubbed scan_viewer/runs_data.js
// NEVER uploads portfolio/holdings.csv to git (keeps holdings private in GitHub Secrets).

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const LOCAL_CFG_PATH = path.join(__dirname, '.github_sync.local.json');

const FILES_TO_SYNC = [
  '.gitignore',
  'config.json',
  '.github/workflows/cs2_cloud_monitor.yml',
  'cloud/firepulse.mjs',
  'cloud/alerts.mjs',
  'cloud/notify_qq.mjs',
  'cloud/build_site.mjs',
  'cloud/run_cloud.mjs',
  'cloud/serve_local.mjs',
  'cloud/sync_to_github.mjs',
  'cloud/GitHub零基础部署指南.md',
  'cloud/web/index.html',
  'cloud/web/manifest.json',
  'cloud/web/sw.js',
  'cloud/web/icon.svg',
  'scan_viewer/index.html',
  'scan_viewer/runs_data.js',
];

function scrubRunsData(content) {
  // Privacy guard: strip personal holding IDs before uploading runs_data.js
  return content.replace(
    /window\.MY_HOLDING_IDS\s*=\s*\[[\s\S]*?\];/,
    'window.MY_HOLDING_IDS = [];'
  );
}

async function ghFetch(url, token, options = {}) {
  const resp = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'xingmi-cs2-sync',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(options.headers || {}),
    },
  });
  const text = await resp.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  return { ok: resp.ok, status: resp.status, json, text };
}

async function uploadFile({ owner, repo, branch, token, repoPath, contentBuf }) {
  const encodedPath = repoPath.split('/').map(encodeURIComponent).join('/');
  const apiUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${encodedPath}`;

  let sha = undefined;
  const check = await ghFetch(`${apiUrl}?ref=${encodeURIComponent(branch)}`, token);
  if (check.ok && check.json?.sha) {
    sha = check.json.sha;
  }

  const body = {
    message: `sync: update ${repoPath}`,
    content: contentBuf.toString('base64'),
    branch,
  };
  if (sha) body.sha = sha;

  const put = await ghFetch(apiUrl, token, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!put.ok) {
    throw new Error(`上传 ${repoPath} 失败 (HTTP ${put.status}): ${put.json?.message || put.text.slice(0, 160)}`);
  }
}

async function loadOrPromptConfig() {
  if (fs.existsSync(LOCAL_CFG_PATH)) {
    const saved = JSON.parse(fs.readFileSync(LOCAL_CFG_PATH, 'utf8'));
    if (saved.owner && saved.repo && saved.token) {
      return saved;
    }
  }
  const rl = readline.createInterface({ input, output });
  try {
    console.log('');
    console.log('=== 首次绑定 GitHub 仓库（无需安装 Git） ===');
    console.log('配置将仅保存在本地 cloud/.github_sync.local.json（已加入 .gitignore，不会上传）。');
    console.log('');
    const owner = (await rl.question('1. GitHub 用户名 (owner): ')).trim();
    const repo = (await rl.question('2. 仓库名 (repo，如 cs2-monitor): ')).trim();
    const branch = ((await rl.question('3. 分支名 (回车默认 main): ')).trim()) || 'main';
    const token = (await rl.question('4. GitHub Token (PAT，需 repo + workflow 权限): ')).trim();
    if (!owner || !repo || !token) {
      throw new Error('owner / repo / token 不能为空');
    }
    const cfg = { owner, repo, branch, token };
    fs.writeFileSync(LOCAL_CFG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
    return cfg;
  } finally {
    rl.close();
  }
}

async function main() {
  const cfg = await loadOrPromptConfig();
  const { owner, repo, branch, token } = cfg;

  console.log(`\n正在验证仓库 ${owner}/${repo} (分支 ${branch})...`);
  const repoInfo = await ghFetch(`https://api.github.com/repos/${owner}/${repo}`, token);
  if (!repoInfo.ok) {
    throw new Error(`无法访问仓库 ${owner}/${repo} (HTTP ${repoInfo.status}): ${repoInfo.json?.message || '请检查仓库名和 Token 权限'}`);
  }
  console.log(`仓库已确认：${repoInfo.json.full_name} (${repoInfo.json.private ? 'Private 私有' : 'Public 公开'})`);

  console.log('\n开始同步代码文件（已自动跳过 holdings.csv，并清空 runs_data.js 中的持仓 ID）...');
  let count = 0;
  for (const rel of FILES_TO_SYNC) {
    const abs = path.join(ROOT_DIR, rel);
    if (!fs.existsSync(abs)) {
      console.log(`  [SKIP] 本地不存在: ${rel}`);
      continue;
    }
    let buf = fs.readFileSync(abs);
    if (rel === 'scan_viewer/runs_data.js') {
      buf = Buffer.from(scrubRunsData(buf.toString('utf8')), 'utf8');
    }
    await uploadFile({ owner, repo, branch, token, repoPath: rel, contentBuf: buf });
    console.log(`  [OK] ${rel}`);
    count++;
  }

  console.log(`\n✅ 共同步 ${count} 个文件到 https://github.com/${owner}/${repo}`);
  console.log('');
  console.log('【隐私安全提醒】');
  console.log('• portfolio/holdings.csv 不会上传到 Git 仓库！');
  console.log('• 每次买卖修改持仓后，请到 GitHub 仓库 → Settings → Secrets and variables → Actions');
  console.log('  更新名为 HOLDINGS_CSV 的 Secret（直接整份复制粘贴 portfolio/holdings.csv 的内容）。');
  console.log('');

  const rl = readline.createInterface({ input, output });
  try {
    const ans = (await rl.question('是否现在立即触发一次云端运行（抓最新行情 + 发测试通知 + 发布网页）？(y/N): ')).trim().toLowerCase();
    if (ans === 'y' || ans === 'yes') {
      const disp = await ghFetch(
        `https://api.github.com/repos/${owner}/${repo}/actions/workflows/cs2_cloud_monitor.yml/dispatches`,
        token,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ref: branch }),
        }
      );
      if (disp.ok || disp.status === 204) {
        console.log(`🚀 已触发云端工作流！查看进度：https://github.com/${owner}/${repo}/actions`);
      } else {
        console.log(`⚠️ 触发失败 (HTTP ${disp.status}): ${disp.json?.message || disp.text}`);
        console.log(`你可以手动打开 https://github.com/${owner}/${repo}/actions 点 Run workflow。`);
      }
    }
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error(`\n[ERROR] ${err.message || err}`);
  process.exit(1);
});
