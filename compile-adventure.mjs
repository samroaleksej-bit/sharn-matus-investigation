import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir, access } from "node:fs/promises";

// Reuse the first release's content assembly offline. V14 reads the resulting
// Adventure directly from LevelDB, without running the first release's script.
const local = path => new URL(path, import.meta.url);
const data = JSON.parse(await readFile(local("./content.json"), "utf8"));
const stableId = key => createHash("sha256").update(key).digest("hex").slice(0, 16);
const moduleId = "sharn-matus-investigation";
// V14 runs migrateLevels for unknown core versions, replacing existing levels.
const stats = { coreVersion: "14.369", systemId: "dnd5e", systemVersion: null };
const mod = {};
const fields = { actors: "Actor", scenes: "Scene", journal: "JournalEntry", folders: "Folder" };
const world = Object.fromEntries(Object.keys(fields).map(key => [key, []]));

function records(collection) {
  return {
    create(source) {
      const key = source.flags[moduleId].key;
      const id = stableId(key);
      const document = {
        ...source,
        _id: id,
        id,
        uuid: `${fields[collection]}.${id}`,
        getFlag: (scope, name) => source.flags?.[scope]?.[name],
      };
      if (source.pages) {
        document.pages = source.pages.map((page, index) => {
          const pageId = stableId(`${key}/page/${index}`);
          return { ...page, _id: pageId, id: pageId };
        });
      }
      world[collection].push(document);
      return document;
    }
  };
}

Object.assign(globalThis, {
  game: {
    ...world, user: { isGM: true }, system: { id: "dnd5e" },
    modules: { get: () => mod }, settings: { registerMenu() {} }
  },
  Hooks: { once: (_event, callback) => callback() },
  foundry: {
    utils: { getRoute: path => path },
    appv1: { api: { FormApplication: class {} } }
  },
  ui: { notifications: { info() {} } },
  fetch: async () => ({ ok: true, json: async () => data }),
  ...Object.fromEntries(Object.entries(fields).map(([key, type]) => [type, records(key)]))
});

await import("./main.mjs");
await mod.api.importContent();

function toPackRecord(document) {
  const { id, uuid, getFlag, ...source } = document;
  source._stats = { ...stats };
  if (source.pages) source.pages = source.pages.map(({ id: _idAlias, ...page }) => page);
  if (source.notes) source.notes = source.notes.map((note, index) => ({
    ...note, _id: stableId(`${id}/note/${index}`), levels: [source.initialLevel]
  }));
  if (source.items) source.items = source.items.map((item, index) => ({
    ...item, _id: stableId(`${id}/item/${index}`)
  }));
  return source;
}

const adventure = {
  _key: `!adventures!${stableId("adventure")}`,
  _id: stableId("adventure"),
  name: "Шарн · Матус и след Последней войны",
  _stats: { ...stats },
  img: `modules/${moduleId}/maps/roof.webp`,
  description: "<p>Приключение для D&D 5e с семью сценами и расследованием дела 17-Б. Импортируйте все категории, чтобы сохранить связи между сценами, актёрами и журналами.</p>",
  ...Object.fromEntries(Object.entries(world).map(([key, value]) => [key, value.map(toPackRecord)]))
};

async function checkAsset(path) {
  const prefix = `modules/${moduleId}/`;
  if (!path.startsWith(prefix)) throw new Error(`Неверный путь: ${path}`);
  await access(local(path.slice(prefix.length)));
}

for (const scene of adventure.scenes) {
  const level = scene.levels.find(level => level._id === scene.initialLevel);
  await checkAsset(level.background.src);
  await checkAsset(scene.thumb);
  const linkedJournal = adventure.journal.find(entry => entry._id === scene.journal);
  if (!linkedJournal?.pages.some(page => page._id === scene.journalEntryPage)) throw new Error(scene.name);
  for (const note of scene.notes) {
    const entry = adventure.journal.find(entry => entry._id === note.entryId);
    const page = entry?.pages.find(page => page._id === note.pageId);
    if (page?.type !== "image") throw new Error(scene.name);
    await checkAsset(page.src);
  }
}
for (const entry of adventure.journal) {
  if (entry.ownership.default !== 0) throw new Error(entry.name);
}

const [, , target, sceneTarget] = process.argv;
if (!target || !sceneTarget) throw new Error("Specify both compendium JSON target directories.");
await mkdir(target, { recursive: true });
await writeFile(`${target}/sharn.json`, JSON.stringify(adventure, null, 2), "utf8");
await mkdir(sceneTarget, { recursive: true });
for (const scene of adventure.scenes) {
  const record = {
    ...scene, _key: `!scenes!${scene._id}`,
    folder: null, journal: null, journalEntryPage: null, notes: []
  };
  for (const level of record.levels) level._key = `!scenes.levels!${scene._id}.${level._id}`;
  await writeFile(`${sceneTarget}/${scene._id}.json`, JSON.stringify(record, null, 2), "utf8");
}
