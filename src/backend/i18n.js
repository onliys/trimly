'use strict';
// 다국어: 내장 번역(locales/*.json) + 사용자 번역(userData/locales/*.json)
//  - 사용자 폴더에 xx.json을 넣으면 언어 목록에 나타남 (같은 이름이면 내장 번역 위에 덮어씀)
//  - 빠진 항목은 영어 → 키 순으로 대체
// 파일은 init/setLang 때 한 번 읽어 두고, t()는 동기로 동작
(() => {
  const { path, fs } = TB.host;
  const BASE = 'en';

  let builtinDir = null;
  let userDir = null;
  let sysLocale = 'en';
  let lang = 'ko';
  let dict = null;
  let files = { builtin: new Map(), user: new Map() }; // code → JSON

  async function readJson(file) {
    try {
      const j = JSON.parse(await fs.readText(file));
      return j && typeof j === 'object' && !Array.isArray(j) ? j : null;
    } catch { return null; }
  }

  const codeOf = (f) => path.basename(f, '.json');
  const isLocaleFile = (f) => f.endsWith('.json') && !f.startsWith('_');

  async function scan(dir) {
    const out = new Map();
    if (!dir) return out;
    let names = [];
    try { names = (await fs.readdir(dir)).filter(isLocaleFile); } catch { /* ignore */ }
    for (const f of names) {
      const j = await readJson(path.join(dir, f));
      if (j) out.set(codeOf(f), j);
    }
    return out;
  }

  async function refresh() {
    files = { builtin: await scan(builtinDir), user: await scan(userDir) };
  }

  /** 사용 가능한 언어 목록 [{ code, name, user }] */
  function list() {
    const out = new Map();
    for (const [code, j] of files.builtin) out.set(code, { code, name: j._name || code, user: false });
    for (const [code, j] of files.user) {
      const prev = out.get(code);
      out.set(code, { code, name: j._name || (prev && prev.name) || code, user: !prev });
    }
    return [...out.values()];
  }

  /** 'auto' → 시스템 언어에 맞는 코드 */
  function resolve(pref) {
    const codes = list().map((l) => l.code);
    if (pref && pref !== 'auto' && codes.includes(pref)) return pref;
    const sys = String(sysLocale || '').toLowerCase();
    const exact = codes.find((c) => c.toLowerCase() === sys);
    if (exact) return exact;
    const short = codes.find((c) => c.toLowerCase() === sys.split(/[-_]/)[0]);
    return short || BASE;
  }

  function build(code) {
    const d = {};
    const add = (j) => { if (j) for (const [k, v] of Object.entries(j)) if (typeof v === 'string') d[k] = v; };
    add(files.builtin.get(BASE));
    if (code !== BASE) add(files.builtin.get(code));
    add(files.user.get(code));
    return d;
  }

  /** 시작할 때 한 번 호출: 사용자 번역 폴더와 시스템 언어 지정 */
  async function init({ userData, resourceDir, locale, pref }) {
    builtinDir = path.join(resourceDir, 'locales');
    userDir = path.join(userData, 'locales');
    sysLocale = locale || 'en';
    await setLang(pref);
  }

  async function setLang(pref) {
    await refresh();
    lang = resolve(pref);
    dict = build(lang);
    return lang;
  }

  function current() { return lang; }
  function getDict() { if (!dict) dict = build(lang); return dict; }

  function t(key, vars) {
    const s = getDict()[key];
    const str = s == null ? key : s;
    if (!vars) return str;
    return str.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  }

  /** 사용자 번역 폴더를 만들고 안내 파일/템플릿을 넣어 둠 */
  async function prepareUserDir() {
    await fs.mkdir(userDir);
    const tpl = (await readJson(path.join(builtinDir, `${BASE}.json`))) || {};
    const template = { ...tpl, _name: 'My language' };
    await fs.writeText(path.join(userDir, '_template.json'), JSON.stringify(template, null, 2));
    const ko = await readJson(path.join(builtinDir, 'ko.json'));
    if (ko) await fs.writeText(path.join(userDir, '_template.ko.json'), JSON.stringify(ko, null, 2));
    await fs.writeText(path.join(userDir, 'README.txt'), [
      'Trimly translations',
      '===================',
      '1. Copy _template.json and rename it to a language code, e.g. ja.json, de.json, zh-CN.json',
      '2. Change "_name" to the language name as it should appear in the list (e.g. "日本語").',
      '3. Translate the values (right side). Keep the keys (left side) and {placeholders} as they are.',
      '4. In Trimly: Settings → Language → Reload, then pick your language.',
      'Missing entries fall back to English. A file named en.json or ko.json overrides the built-in text.',
      '',
      'Trimly 번역',
      '===========',
      '1. _template.json(영어) 또는 _template.ko.json(한국어)을 복사해 언어 코드로 이름을 바꿉니다. 예: ja.json',
      '2. "_name"을 목록에 보일 언어 이름으로 바꿉니다. 예: "日本語"',
      '3. 오른쪽 값만 번역합니다. 왼쪽 키와 {중괄호} 안의 이름은 그대로 두세요.',
      '4. Trimly 설정 → 언어 → 다시 불러오기를 누르고 언어를 고릅니다.',
      '빠진 항목은 영어로 표시됩니다. en.json, ko.json으로 저장하면 내장 번역을 덮어씁니다.',
      '',
    ].join('\r\n'));
    return userDir;
  }

  TB.i18n = { init, setLang, current, getDict, list, t, prepareUserDir, userDir: () => userDir };
})();
