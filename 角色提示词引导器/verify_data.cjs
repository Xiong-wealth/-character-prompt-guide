'use strict';
/* 校验编译出的 app-data.js 数据契约与内容真实性。
   用法：node verify_data.cjs [app-data.js 绝对路径]
   只读，不联网，不修改任何文件。 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILE = process.argv[2] || path.join(__dirname, 'app-data.js');
const checks = [];
const add = (name, ok, detail) => checks.push({ name, pass: !!ok, detail });

if (!fs.existsSync(FILE)) {
  console.error('FAIL 数据文件不存在: ' + FILE);
  process.exit(1);
}
const src = fs.readFileSync(FILE, 'utf8');
const sandbox = { window: {} };
try {
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { timeout: 10000 });
} catch (e) {
  console.error('FAIL 数据文件无法执行: ' + (e && e.message));
  process.exit(1);
}
const D = sandbox.window.APP_DATA;

add('APP_DATA 存在', !!D && typeof D === 'object');
if (!D) { report(); process.exit(1); }

const skills = D.skills || [];
const dims = D.characterDims || [];
const terms = (D.faceTerms || {}).terms || [];
const cats = (D.faceTerms || {}).categories || [];
const wf = D.workflow || [];
const models = D.models || [];
const lib = D.libraryCatalog || [];

add('Skill 选型 >= 30 个', skills.length >= 30, '实际 ' + skills.length);
add('Skill 具有唯一 id', new Set(skills.map(s => s.id)).size === skills.length);
add('每个选型有名称/分组/摘要/文件清单', skills.every(s => s.id && s.name && s.group && s.summary && Array.isArray(s.files) && s.files.length));
const multiFile = skills.filter(s => s.files && s.files.length >= 2).length;
add('同一 Skill 多文件确实被聚合（>=10 个选型含多文件）', multiFile >= 10, '含多文件的选型 ' + multiFile);
const director = skills.find(s => s.id === 'casting-director');
add('导演选角聚合成一个选型且含多份文件', !!director && director.files.length >= 3,
  director ? 'files=' + director.files.length : '缺失');
add('导演选角含 references 文件', !!director && director.files.some(f => /reference|references/i.test(f)),
  director ? director.files.filter(f => /reference/i.test(f)).length + ' 份' : '-');
const fullCount = skills.filter(s => s.hasFullText === true).length;
const fullLens = skills.filter(s => s.hasFullText).map(s => (s.fullText || '').length);
const minFull = fullLens.length ? Math.min.apply(null, fullLens) : 0;
add('内嵌全文的选型 >= 12 个', fullCount >= 12, '实际 ' + fullCount);
add('全文型选型确实有正文（最短 > 500 字）', minFull > 500, '最短 ' + minFull + ' 字');
add('要点型选型不冒充全文', skills.filter(s => s.hasFullText === false).every(s => /要点引导/.test(s.summary || '')));
add('关键选型齐全（选角/建模脸/CINEDANCE/转场/预演/Seedance/MiniMax）',
  ['casting-director', 'top-model-face', 'cinedance', 'transition-director', 'action-previs', 'seedance-assistant', 'seedance-library', 'minimax-library'].every(id => skills.some(s => s.id === id)));

add('人物特征维度 >= 10', dims.length >= 10, '实际 ' + dims.length);
const dimLens = dims.map(d => (d.options || []).length);
const minDimOpts = dimLens.length ? Math.min.apply(null, dimLens) : 0;
add('每个维度有 4 个以上档位', minDimOpts >= 4, '最少档位 ' + minDimOpts);
const allValues = dims.flatMap(d => (d.options || []).map(o => (o.value || '') + ' ' + (o.label || '')));
add('特征档位不含主观审美词', !allValues.some(v => /高级脸|^帅$|^美$|气质好/.test(v)));
add('特征档位不写毫米/厘米绝对值', !allValues.some(v => /\d+(\.\d+)?\s*(mm|cm|毫米|厘米)/i.test(v)));
add('面部词 >= 200 条', terms.length >= 200, '实际 ' + terms.length);
add('面部词分 13 类', cats.length === 13, '实际 ' + cats.length);
add('面部词有定义与视觉短语', terms.every(t => t.zh && t.definition && Array.isArray(t.visual_phrases) && t.visual_phrases.length));

add('工作流恰好 11 步', wf.length === 11, '实际 ' + wf.length);
add('步骤 id 连续 w01..w11', wf.every((w, i) => w.id === 'w' + String(i + 1).padStart(2, '0')));
add('每步绑定已存在的 Skill id', wf.every(w => (w.skills || []).every(id => skills.some(s => s.id === id))));
add('每步有验收清单', wf.every(w => Array.isArray(w.checklist) && w.checklist.length >= 2));
add('第 10 步是目标模型与库参考', /模型/.test((wf[9] || {}).name || ''));
add('第 11 步是最终提示词交付', /交付|编译/.test((wf[10] || {}).name || ''));
add('第 3 步支持临时加入顶级建模脸', ((wf[2] || {}).optionalSkills || []).includes('top-model-face'));

add('目标模型 4 个', models.length === 4, '实际 ' + models.length);
add('Seedance/MiniMax 模型标注了对应库', models.some(m => m.library === 'seedance-2.5') && models.some(m => m.library === 'minimax-h3'));
add('模型说明未宣称已连接生成接口', models.every(m => /未连接|仅作为/.test(m.note || '')));

add('提示词库索引 >= 900 条', lib.length >= 900, '实际 ' + lib.length);
const byModel = {};
lib.forEach(x => byModel[x.model] = (byModel[x.model] || 0) + 1);
add('库含 MiniMax 550 与 Seedance 357', byModel['minimax-h3'] === 550 && byModel['seedance-2.5'] === 357, JSON.stringify(byModel));
add('库条目有标题/分类/来源', lib.every(x => x.id && x.title && x.category && x.source_url));
add('库索引不内联完整原词', lib.every(x => !('prompt' in x) || (x.prompt || '').length <= 200));
add('库索引标注离线预览性质', lib.every(x => typeof x.promptPreview === 'string'));

add('源码不含会截断 HTML 的 </script 字面量', !/<\/script/i.test(src));
/* 数据里若残留裸 "</" 序列，嵌进 <script> 后有解析风险；允许已转义的 "<\\/" 形式 */
const bareCloseSlash = (src.match(/<\/(?!script>)/gi) || []).length;
add('源码无未转义的裸 </ 序列（script 闭合标签除外）', bareCloseSlash === 0, '裸序列 ' + bareCloseSlash);
add('含转义标记 <\\/ 说明已做防护', /<\\\//.test(src) || bareCloseSlash === 0,
  /<\\\//.test(src) ? '已使用 <\\/ 转义' : '无危险序列，无需转义');

function report() {
  const passed = checks.filter(c => c.pass).length;
  console.log('数据文件: ' + FILE + ' (' + fs.statSync(FILE).size + ' bytes)');
  checks.forEach(c => console.log((c.pass ? 'PASS ' : 'FAIL ') + c.name + (c.detail ? '  [' + c.detail + ']' : '')));
  console.log('---- ' + passed + '/' + checks.length + ' 通过 ----');
  if (passed !== checks.length) process.exitCode = 1;
}
report();
