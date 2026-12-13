const { Plugin, Modal, Notice, Setting, PluginSettingTab, normalizePath } = require("obsidian");

const DEFAULT_SETTINGS = {
  kkkFolder: "KKK",
  createBackupBeforeLinking: true,
  backupHistoryLimit: 1,
  backupHistory: {},
  lastBackup: null,
};

const RANGES_FILENAME = "KKK_zakresy.md";
const RANGES_LINK_NAME = "KKK_zakresy";
const SOURCE_NAME_RE = /^KKK\s+(\d+)(?:\s*[-–—]\s*(\d+))?$/iu;
const NUMBER_HEADING_RE = /^#{6}[ \t]+\*\*([^*\n]+?)\*\*[^\S\r\n]*$/u;
const RANGE_HEADING_RE = /^#{3}[ \t]+(\d+)(?:[ \t]*[-–—][ \t]*(\d+))?[^\S\r\n]*$/u;
const SPEC_RE = /^(\d+)(?:[ \t]*[-–—][ \t]*(\d+))?$/u;
const NUMBER_IN_ANCHOR_RE = /^(?:KKK[ \t]+)?(\d+)$/u;

// KKK 114 · KKK, 114 · KKK: 571-572 · por. KKK 114
// Obsługuje: KKK 114 · KKK, 114 · KKK 571-572 · KKK 114-115, 117 · KKK 362–365, 367, 370
const KKK_REF_RE = /(?<![\w\]])KKK(?:[^\S\r\n]+|[,:][^\S\r\n]*)(?<spec>\d+(?:[ \t]*[-–—][ \t]*\d+)?(?:[ \t]*[.,;][ \t]*\d+(?:[ \t]*[-–—][ \t]*\d+)?)*)(?![\w])/gu;

const PROTECTED_RES = [
  /\[\[[\s\S]*?\]\]/gu,
  /(?<!!)\[[^\]\n]*\]\([^\)\n]*\)/gu,
  /`{1,3}[\s\S]*?`{1,3}/gu,
  /\\\[[^\]]*\\\]/gu,
  /%{2}[\s\S]*?%{2}/gu,
  /^#{1,6}[ \t]+.*$/gmu,
];

function blank(text) {
  return text.replace(/[^\n]/gu, " ");
}

function rangeKey(start, end) {
  return `${start}-${end}`;
}

function formatNumbers(nums, limit = 24) {
  const shown = nums.slice(0, limit).join(", ");
  return nums.length > limit ? `${shown} … (+${nums.length - limit})` : shown;
}

function trimFolder(folder) {
  return normalizePath(String(folder || "KKK").trim() || "KKK");
}

function parseSpec(raw) {
  let text = String(raw || "").trim();
  text = text.replace(/^KKK/iu, "").replace(/^[,:][ \t]*/u, "").trim();
  const m = SPEC_RE.exec(text);
  if (!m) {
    throw new Error(
      `Niepoprawna referencja KKK: "${raw}". Oczekiwany format: 114 lub 571-572`
    );
  }
  const start = Number(m[1]);
  const end = m[2] ? Number(m[2]) : start;
  if (start < 1) throw new Error(`Numer KKK musi być dodatni: ${start}`);
  if (end < start) throw new Error(`Zakres malejący: ${start}-${end}`);
  return { start, end, isRange: end > start };
}

function createContext(app, settings) {
  return {
    app,
    vault: app.vault,
    settings,
    rangesFile: undefined,
    sourceFiles: null,
    numberIndex: null,
    textCache: new Map(),
    stats: {
      single: 0,
      ranges: 0,
      existing: 0,
      created: 0,
      skipped: 0,
      unresolved: 0,
      candidates: 0,
    },
    errors: [],
    // Ślad zmian w pliku zakresów — potrzebny do przywrócenia kopii.
    rangeChanges: { created: [], appended: [] },
  };
}

function isDirectChild(file, folder) {
  if (!file || file.extension !== "md") return false;
  const prefix = `${folder}/`;
  if (!file.path.startsWith(prefix)) return false;
  return !file.path.slice(prefix.length).includes("/");
}

function getSourceFiles(ctx) {
  if (ctx.sourceFiles) return ctx.sourceFiles;
  const folder = trimFolder(ctx.settings.kkkFolder);
  let files = [];
  if (typeof ctx.vault.getMarkdownFiles === "function") {
    files = ctx.vault.getMarkdownFiles().filter((file) => isDirectChild(file, folder));
  } else {
    const folderFile = ctx.vault.getAbstractFileByPath(folder);
    if (folderFile && folderFile.children) {
      files = folderFile.children.filter((file) => file.extension === "md");
    }
  }
  const parsed = [];
  for (const file of files) {
    const stem = file.name.replace(/\.md$/iu, "");
    const m = SOURCE_NAME_RE.exec(stem);
    if (!m) continue;
    const start = Number(m[1]);
    const end = m[2] ? Number(m[2]) : start;
    parsed.push({ file, start, end });
  }
  parsed.sort((a, b) => a.start - b.start || a.end - b.end);
  ctx.sourceFiles = parsed;
  return parsed;
}

async function readCached(ctx, file) {
  const key = `t:${file.path}`;
  if (ctx.textCache.has(key)) return ctx.textCache.get(key);
  const text = await ctx.vault.read(file);
  ctx.textCache.set(key, text);
  return text;
}

/**
 * Indeks numerów budowany z nagłówków plików źródłowych, nie tylko z nazw.
 * Dzięki temu działa też np. KKK 1877, który jest w pliku "KKK 1878-1948.md",
 * oraz pliki z nagłówkami "**2052**" zamiast "**KKK 2052**".
 */
async function getNumberIndex(ctx) {
  if (ctx.numberIndex) return ctx.numberIndex;
  const index = new Map();
  for (const source of getSourceFiles(ctx)) {
    const text = await readCached(ctx, source.file);
    const lines = text.split(/\r?\n/u);
    for (const line of lines) {
      const heading = NUMBER_HEADING_RE.exec(line);
      if (!heading) continue;
      const anchor = heading[1].trim();
      const num = NUMBER_IN_ANCHOR_RE.exec(anchor);
      if (!num) continue;
      const n = Number(num[1]);
      if (!index.has(n)) {
        index.set(n, { number: n, anchor, file: source.file });
      }
    }
  }
  ctx.numberIndex = index;
  return index;
}

async function resolveNumber(ctx, number) {
  const index = await getNumberIndex(ctx);
  return index.get(number) || null;
}

function makeNumberLink(info) {
  const file = info.file.name.replace(/\.md$/iu, "");
  return `[[${file}#**${info.anchor}**|${info.number}]]`;
}

function rangeLinkName(ctx, file) {
  if (file && file.name) return file.name.replace(/\.md$/iu, "");
  return RANGES_LINK_NAME;
}

function makeRangeLink(ctx, start, end) {
  const name = rangeLinkName(ctx, ctx.rangesFile);
  return `[[${name}#${rangeKey(start, end)}|${rangeKey(start, end)}]]`;
}

function escapePipes(link) {
  return link.replace(/\|/gu, "\\|");
}

async function findRangesFile(ctx) {
  if (ctx.rangesFile !== undefined) return ctx.rangesFile;
  const folder = trimFolder(ctx.settings.kkkFolder);
  let file = ctx.vault.getAbstractFileByPath(
    normalizePath(`${folder}/${RANGES_FILENAME}`)
  );
  if (!file || file.extension !== "md") {
    const candidates = [];
    if (typeof ctx.vault.getMarkdownFiles === "function") {
      for (const candidate of ctx.vault.getMarkdownFiles()) {
        if (isDirectChild(candidate, folder) && /zakres/i.test(candidate.name)) {
          candidates.push(candidate);
        }
      }
    } else {
      const folderFile = ctx.vault.getAbstractFileByPath(folder);
      if (folderFile && folderFile.children) {
        for (const candidate of folderFile.children) {
          if (
            candidate.extension === "md" &&
            /zakres/i.test(candidate.name)
          ) {
            candidates.push(candidate);
          }
        }
      }
    }
    candidates.sort((a, b) =>
      a.name.localeCompare(b.name, "pl", { sensitivity: "base" })
    );
    file = candidates[0] || null;
  }
  ctx.rangesFile = file;
  return file;
}

function rangeSections(text) {
  const sections = new Map();
  for (const line of text.split(/\r?\n/u)) {
    const m = RANGE_HEADING_RE.exec(line);
    if (!m) continue;
    const start = Number(m[1]);
    const end = m[2] ? Number(m[2]) : start;
    sections.set(rangeKey(start, end), { start, end });
  }
  return sections;
}

async function ensureRange(ctx, start, end) {
  if (start >= end) throw new Error(`Zakres wymaga dwóch różnych numerów: ${start}`);
  const key = rangeKey(start, end);
  const file = await findRangesFile(ctx);
  let before = "";
  if (file) {
    before = await readCached(ctx, file);
    if (rangeSections(before).has(key)) {
      return { status: "exists", path: file.path, start, end };
    }
  }

  const index = await getNumberIndex(ctx);
  const links = [];
  const missing = [];
  for (let n = start; n <= end; n += 1) {
    const info = index.get(n);
    if (!info) missing.push(n);
    else links.push(makeNumberLink(info));
  }
  if (missing.length) {
    throw new Error(`Brak nagłówków KKK dla numerów: ${formatNumbers(missing)}`);
  }

  const block = `### ${key}\n\n${links.join("\n")}`;
  if (file) {
    const base = before.replace(/\s*$/u, "");
    const after = (base ? `${base}\n\n` : "") + `${block}\n`;
    await ctx.vault.modify(file, after);
    ctx.textCache.set(`t:${file.path}`, after);
    ctx.rangeChanges.appended.push({ path: file.path, before, after });
    return { status: "created", path: file.path, start, end };
  }

  const folder = trimFolder(ctx.settings.kkkFolder);
  if (!ctx.vault.getAbstractFileByPath(folder)) {
    await ctx.vault.createFolder(folder);
  }
  const path = normalizePath(`${folder}/${RANGES_FILENAME}`);
  const text = `${block}\n`;
  const created = await ctx.vault.create(path, text);
  ctx.rangesFile = created;
  ctx.textCache.set(`t:${path}`, text);
  ctx.rangeChanges.created.push({ path, text });
  return { status: "created", path, start, end };
}

async function ensureKkk(app, settings, raw) {
  const ctx = createContext(app, settings);
  const specs = parseSpecList(raw);
  const links = [];
  let status = null;
  let lastPath = null;
  for (const spec of specs) {
    if (!spec.isRange) {
      const info = await resolveNumber(ctx, spec.start);
      if (!info) throw new Error(`Brak numeru KKK ${spec.start} w plikach źródłowych`);
      links.push(makeNumberLink(info));
      status = status && status !== "number" ? "mixed" : "number";
      lastPath = info.file.path;
    } else {
      const result = await ensureRange(ctx, spec.start, spec.end);
      links.push(makeRangeLink(ctx, result.start, result.end));
      const partStatus = result.status; // exists | created
      status = status && status !== partStatus ? "mixed" : partStatus;
      lastPath = result.path;
    }
  }
  return {
    status: status || "number",
    path: lastPath,
    link: `KKK ${links.join(", ")}`,
    count: specs.length,
  };
}

// ---------------------------------------------------------------------------
// Masowe linkowanie odniesień w aktywnej nocie
// ---------------------------------------------------------------------------

function maskProtected(text) {
  let masked = text;
  for (const pattern of PROTECTED_RES) {
    pattern.lastIndex = 0;
    masked = masked.replace(pattern, (found) => blank(found));
  }
  const frontmatter = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u.exec(text);
  if (frontmatter) {
    masked = blank(frontmatter[0]) + masked.slice(frontmatter[0].length);
  }
  return masked;
}

function buildLineMeta(text) {
  const lines = text.split("\n");
  const starts = [];
  const table = [];
  let pos = 0;
  for (const line of lines) {
    starts.push(pos);
    pos += line.length + 1;
    table.push(line.trimStart().startsWith("|"));
  }
  return { starts, table };
}

function lineIndex(pos, starts) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi + 1) / 2);
    if (starts[mid] <= pos) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function parseSpecList(raw) {
  let text = String(raw || "").trim();
  text = text.replace(/^KKK/iu, "").replace(/^[,:][ \t]*/u, "").trim();
  if (!text) throw new Error(`Niepoprawna referencja KKK: "${raw}"`);
  const parts = text.split(/[ \t]*[.,;][ \t]*/u).filter(Boolean);
  const specs = parts.map((p) => parseSpec(p));
  if (!specs.length) throw new Error(`Niepoprawna referencja KKK: "${raw}"`);
  return specs;
}

function collectCandidates(ctx, masked) {
  const candidates = [];
  KKK_REF_RE.lastIndex = 0;
  for (const m of masked.matchAll(KKK_REF_RE)) {
    const specs = parseSpecList(m.groups.spec);
    candidates.push({
      start: m.index,
      end: m.index + m[0].length,
      specs,
    });
  }
  return candidates;
}

async function linkAllReferences(app, settings, text) {
  const ctx = createContext(app, settings);
  const masked = maskProtected(text);
  const meta = buildLineMeta(text);
  const candidates = collectCandidates(ctx, masked);
  ctx.stats.candidates = candidates.length;
  const replacements = [];

  for (const cand of candidates) {
    const raw = text.slice(cand.start, cand.end);
    let inTable = false;
    if (candidates.length && meta.starts.length) {
      inTable = Boolean(meta.table[lineIndex(cand.start, meta.starts)]);
    }
    try {
      const links = [];
      for (const spec of cand.specs) {
        if (!spec.isRange) {
          const info = await resolveNumber(ctx, spec.start);
          if (!info) {
            throw new Error(`brak numeru KKK ${spec.start} w źródłach`);
          }
          links.push(makeNumberLink(info));
          ctx.stats.single += 1;
        } else {
          const range = await ensureRange(ctx, spec.start, spec.end);
          links.push(makeRangeLink(ctx, range.start, range.end));
          ctx.stats.ranges += 1;
          if (range.status === "created") ctx.stats.created += 1;
          else ctx.stats.existing += 1;
        }
      }
      let link = `KKK ${links.join(", ")}`;
      if (inTable) link = escapePipes(link);
      replacements.push({ start: cand.start, end: cand.end, link });
    } catch (err) {
      ctx.stats.skipped += 1;
      ctx.stats.unresolved += /brak numeru KKK/i.test(err.message || "") ? 1 : 0;
      ctx.errors.push(`${raw}: ${err.message || err}`);
    }
  }

  let updated = text;
  for (const r of replacements.reverse()) {
    updated = updated.slice(0, r.start) + r.link + updated.slice(r.end);
  }
  return {
    text: updated,
    stats: ctx.stats,
    errors: ctx.errors,
    rangeChanges: ctx.rangeChanges,
  };
}

// ---------------------------------------------------------------------------
// Kopie zapasowe aktywnej notatki i cache zmian w pliku zakresów
// ---------------------------------------------------------------------------

function backupPathFor(notePath, index = 1) {
  const slot = Number(index) > 1 ? `.${Number(index)}` : "";
  return normalizePath(`${notePath}.bak${slot}`);
}

function clampBackupLimit(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 1;
  return Math.min(10, Math.max(1, Math.trunc(n)));
}

async function writeBackup(app, notePath, originalText, opts = {}) {
  const limit = clampBackupLimit(opts.limit);
  const previous = Array.isArray(opts.history) ? opts.history : [];
  const retained = previous.slice(0, limit - 1);

  for (let i = Math.min(limit, previous.length + 1); i >= 2; i -= 1) {
    const sourcePath = backupPathFor(notePath, i - 1);
    const targetPath = backupPathFor(notePath, i);
    const source = app.vault.getAbstractFileByPath(sourcePath);
    if (!source) continue;
    const text = await app.vault.read(source);
    const target = app.vault.getAbstractFileByPath(targetPath);
    if (target) await app.vault.modify(target, text);
    else await app.vault.create(targetPath, text);
  }
  for (let i = limit + 1; i <= 10; i += 1) {
    const stale = app.vault.getAbstractFileByPath(backupPathFor(notePath, i));
    if (stale && typeof app.vault.remove === "function") {
      await app.vault.remove(stale);
    }
  }

  const path = backupPathFor(notePath);
  const existing = app.vault.getAbstractFileByPath(path);
  if (existing) await app.vault.modify(existing, originalText);
  else await app.vault.create(path, originalText);

  const record = {
    notePath,
    backupPath: path,
    createdAt: new Date().toISOString(),
    cache: {
      created: (opts.cache && opts.cache.created) || [],
      appended: (opts.cache && opts.cache.appended) || [],
    },
  };
  return {
    record,
    history: [
      record,
      ...retained.map((old, idx) => ({
        ...old,
        backupPath: backupPathFor(notePath, idx + 2),
      })),
    ],
  };
}

/** Usuwa tylko sekcje zakresów dopisane przez daną zamianę. */
async function undoRangeChanges(app, cache, skipped) {
  const appended = (cache && cache.appended) || [];
  for (const item of appended.slice().reverse()) {
    const file = app.vault.getAbstractFileByPath(normalizePath(item.path));
    if (!file) continue;
    const current = await app.vault.read(file);
    if (typeof item.after === "string" && current !== item.after) {
      skipped.push(item.path);
      continue;
    }
    await app.vault.modify(file, item.before);
  }

  const created = (cache && cache.created) || [];
  for (const item of created.slice().reverse()) {
    const file = app.vault.getAbstractFileByPath(normalizePath(item.path));
    if (!file) continue;
    const current = await app.vault.read(file);
    if (typeof item.text === "string" && current !== item.text) {
      skipped.push(item.path);
      continue;
    }
    if (typeof app.vault.remove === "function") await app.vault.remove(file);
  }
}

async function restoreBackup(app, info) {
  if (!info || !info.notePath || !info.backupPath) {
    throw new Error("Brak zapisanej kopii zapasowej.");
  }
  const backupFile = app.vault.getAbstractFileByPath(normalizePath(info.backupPath));
  if (!backupFile) {
    throw new Error(`Nie znaleziono kopii: ${info.backupPath}`);
  }
  const target = app.vault.getAbstractFileByPath(normalizePath(info.notePath));
  if (!target) {
    throw new Error(`Nie znaleziono notatki: ${info.notePath}`);
  }
  const text = await app.vault.read(backupFile);
  const skipped = [];
  await undoRangeChanges(app, info.cache, skipped);
  await app.vault.modify(target, text);
  return { text, skipped };
}

// ---------------------------------------------------------------------------
// Interfejs Obsidiana
// ---------------------------------------------------------------------------

class RestoreBackupModal extends Modal {
  constructor(app, info, onConfirm) {
    super(app);
    this.info = info;
    this.onConfirm = onConfirm;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: "Przywrócić poprzednią wersję notatki?" });
    contentEl.createEl("p", {
      text: `Notatka: ${this.info.notePath}`,
      cls: "kkk-linker-hint",
    });
    contentEl.createEl("p", {
      text: `Kopia z: ${this.info.createdAt || "nieznana data"}`,
      cls: "kkk-linker-hint",
    });
    const cache = this.info.cache || {};
    const created = (cache.created || []).length;
    const appended = (cache.appended || []).length;
    if (created || appended) {
      contentEl.createEl("p", {
        text:
          `Usunięcie nowych plików zakresów: ${created}, ` +
          `cofnięcie dopisanych sekcji: ${appended}. ` +
          "Istniejące wcześniej zakresy zostaną nienaruszone.",
        cls: "kkk-linker-hint",
      });
    }
    new Setting(contentEl).addButton((btn) => {
      btn
        .setButtonText("Przywróć")
        .setCta()
        .onClick(async () => {
          try {
            const result = await restoreBackup(this.app, this.info);
            this.close();
            this.onConfirm(result);
          } catch (err) {
            new Notice(String(err.message || err));
          }
        });
    });
    new Setting(contentEl).addButton((btn) => {
      btn.setButtonText("Anuluj").onClick(() => this.close());
    });
  }

  onClose() {
    this.contentEl.empty();
  }
}

class KkkModal extends Modal {
  constructor(app, plugin, onSubmit) {
    super(app);
    this.plugin = plugin;
    this.onSubmit = onSubmit;
    this.userInput = "";
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: "Link do KKK" });
    contentEl.createEl("p", {
      text: "Np. 114 · 571-572 · KKK 114-115, 117 · KKK, 362–365, 367",
      cls: "kkk-linker-hint",
    });

    new Setting(contentEl)
      .setName("Numer lub zakres")
      .addText((text) => {
        text.setPlaceholder("571-572");
        text.onChange((value) => {
          this.userInput = value;
        });
        text.inputEl.focus();
      });

    new Setting(contentEl).addButton((btn) => {
      btn
        .setButtonText("Wstaw link")
        .setCta()
        .onClick(() => this.handleInput());
    });

    contentEl.onkeydown = (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        this.handleInput();
      }
    };
  }

  async handleInput() {
    const value = (this.userInput || "").trim();
    if (!value) {
      new Notice("Podaj numer lub zakres KKK");
      return;
    }
    try {
      const result = await ensureKkk(this.app, this.plugin.settings, value);
      this.close();
      this.onSubmit(result);
    } catch (err) {
      new Notice(String(err.message || err));
    }
  }

  onClose() {
    this.contentEl.empty();
  }
}

class KkkLinkerSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "KKK Linker" });

    new Setting(containerEl)
      .setName("Folder KKK")
      .setDesc(
        "Jedyny katalog źródeł: pliki 'KKK 1-25.md', 'KKK 26.md' itd. " +
          "Plik zakresów domyślnie to KKK_zakresy.md w tym folderze."
      )
      .addText((text) =>
        text
          .setValue(this.plugin.settings.kkkFolder || "KKK")
          .onChange(async (value) => {
            this.plugin.settings.kkkFolder = trimFolder(value);
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Kopia zapasowa przed zamianą")
      .setDesc(
        "Zapisuje poprzednią treść notatki jako <nazwa>.md.bak przed każdą masową zamianą."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.createBackupBeforeLinking !== false)
          .onChange(async (value) => {
            this.plugin.settings.createBackupBeforeLinking = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Liczba kopii zapasowych na notatkę")
      .setDesc("1–10. Domyślnie 1: jedna kopia i jeden cache na notatkę.")
      .addSlider((slider) =>
        slider
          .setLimits(1, 10, 1)
          .setValue(clampBackupLimit(this.plugin.settings.backupHistoryLimit))
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.backupHistoryLimit = clampBackupLimit(value);
            await this.plugin.saveSettings();
          })
      );
  }
}

module.exports = class KkkLinkerPlugin extends Plugin {
  async onload() {
    await this.loadSettings();

    this.addCommand({
      id: "insert-kkk-link",
      name: "Insert KKK link",
      editorCallback: (editor) => {
        new KkkModal(this.app, this, (result) => {
          editor.replaceSelection(result.link);
          const msgs = {
            number: "Wstawiono link do numeru KKK",
            exists: "Zakres już istnieje — wstawiono link",
            created: "Utworzono zakres — wstawiono link",
          };
          new Notice(msgs[result.status] || "Wstawiono link");
        }).open();
      },
    });

    this.addCommand({
      id: "ensure-kkk-range",
      name: "Ensure KKK range (no insert)",
      callback: () => {
        new KkkModal(this.app, this, (result) => {
          const msgs = {
            number: `Link do numeru KKK: ${result.link}`,
            exists: `Zakres już istnieje: ${result.path}`,
            created: `Utworzono zakres: ${result.path}`,
          };
          new Notice(msgs[result.status] || result.path);
        }).open();
      },
    });

    this.addCommand({
      id: "link-all-kkk-references",
      name: "Link all KKK references in active note",
      editorCallback: async (editor) => {
        try {
          const file = this.app.workspace.getActiveFile();
          if (!file || file.extension !== "md") {
            new Notice("Otwórz notatkę Markdown, aby zamienić odniesienia.");
            return;
          }
          const original = editor.getValue();
          const result = await linkAllReferences(this.app, this.settings, original);
          const { stats } = result;
          const changed = result.text !== original;
          if (changed && this.settings.createBackupBeforeLinking !== false) {
            try {
              const history = (this.settings.backupHistory || {})[file.path] || [];
              const saved = await writeBackup(this.app, file.path, original, {
                limit: this.settings.backupHistoryLimit,
                history,
                cache: result.rangeChanges,
              });
              this.settings.backupHistory = Object.assign(
                {},
                this.settings.backupHistory,
                { [file.path]: saved.history }
              );
              this.settings.lastBackup = saved.record;
              await this.saveSettings();
            } catch (err) {
              new Notice(
                `Nie udało się utworzyć kopii zapasowej: ${err.message || err}. ` +
                  "Zmiany nie zostały zapisane."
              );
              return;
            }
          }
          if (changed) editor.setValue(result.text);
          const summary = [
            `pojedyncze: ${stats.single}`,
            `zakresy: ${stats.ranges}`,
            `nowe: ${stats.created}`,
            `istniejące: ${stats.existing}`,
            `pominięte: ${stats.skipped}`,
            `kandydaci: ${stats.candidates}`,
            `nierozpoznane: ${stats.unresolved}`,
          ].join(" · ");
          new Notice(
            changed
              ? `Zamieniono odniesienia KKK (${summary}).`
              : `Nie znaleziono odniesień KKK do zamiany (${summary}).`
          );
          if (result.errors.length) {
            console.warn("KKK Linker:", result.errors);
            new Notice(
              `Pominięto ${result.errors.length} odniesień (szczegóły w konsoli).`
            );
          }
        } catch (err) {
          console.error("KKK Linker:", err);
          new Notice(`Błąd linkowania: ${err.message || err}`);
        }
      },
    });

    this.addCommand({
      id: "restore-last-backup",
      name: "Restore note from last backup",
      callback: () => {
        const active = this.app.workspace.getActiveFile();
        const history =
          (active && (this.settings.backupHistory || {})[active.path]) || [];
        const info = history[0] || this.settings.lastBackup;
        if (!info || !info.backupPath) {
          new Notice("Nie ma jeszcze kopii zapasowej utworzonej przez tę wtyczkę.");
          return;
        }
        if (!active || active.path !== info.notePath) {
          new Notice(
            `Ostatnia kopia dotyczy notatki ${info.notePath}. Otwórz ją, aby ją przywrócić.`
          );
          return;
        }
        new RestoreBackupModal(this.app, info, (result) => {
          const skipped = result && result.skipped ? result.skipped.length : 0;
          new Notice(
            `Przywrócono notatkę z kopii: ${info.backupPath}` +
              (skipped ? `. Pominięto ${skipped} zmienionych zakresów.` : "")
          );
        }).open();
      },
    });

    this.addSettingTab(new KkkLinkerSettingTab(this.app, this));
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }
};

// Hooki używane przez testy jednostkowe poza Obsidianem.
module.exports.__test = {
  linkAllReferences,
  ensureKkk,
  parseSpec,
  parseSpecList,
  createContext,
  getNumberIndex,
  resolveNumber,
  findRangesFile,
  ensureRange,
  rangeSections,
  makeNumberLink,
  makeRangeLink,
  maskProtected,
  collectCandidates,
  writeBackup,
  restoreBackup,
  backupPathFor,
  undoRangeChanges,
  clampBackupLimit,
};
