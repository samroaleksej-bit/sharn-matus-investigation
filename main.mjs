const MODULE = "sharn-matus-investigation";
const ROOT = `modules/${MODULE}`;
const TITLE = "Шарн · Матус и след Последней войны";
let activeImport;

function marker(key) {
  return { [MODULE]: { key } };
}

async function getOrCreate(collection, documentClass, key, source) {
  const existing = collection.find(document => document.getFlag(MODULE, "key") === key);
  return existing ?? documentClass.create({ ...source, flags: marker(key) });
}

function rollMarkup(text) {
  const attack = text.replace(/\+(\d+)(?=,)/g, "[[/r 1d20+$1]]");
  return attack.replace(/\b\d+d\d+(?:\+\d+)?\b/g, (formula, offset) =>
    attack.slice(0, offset).endsWith("[[/r ") ? formula : `[[/r ${formula}]]`
  );
}

function makeActor(key, data, folder) {
  const [name, armor, hp, speed, cr, scores, traits, actions] = data;
  const abilities = Object.fromEntries(["str", "dex", "con", "int", "wis", "cha"]
    .map((ability, index) => [ability, { value: scores[index] }]));
  const size = key === "sprite" ? "tiny" : ["garra", "worg"].includes(key) ? "lg"
    : ["kobold", "acolyte", "goblin"].includes(key) ? "sm" : "med";
  const img = "icons/svg/mystery-man.svg";
  return {
    name, img, type: "npc", folder,
    ownership: { default: 0 },
    prototypeToken: {
      actorLink: false,
      width: size === "lg" ? 2 : 1,
      height: size === "lg" ? 2 : 1,
      disposition: key === "warforged" ? 1 : -1,
      texture: { src: img },
      bar1: { attribute: "attributes.hp" }
    },
    system: {
      abilities,
      attributes: {
        ac: { calc: "flat", flat: armor },
        hp: { value: hp, max: hp },
        movement: { walk: parseInt(speed), fly: Number(speed.match(/полёт (\d+)/)?.[1] ?? 0), units: "ft" },
        senses: { darkvision: Number(traits.match(/Тёмное зрение (\d+)/)?.[1] ?? 0), units: "ft" }
      },
      details: { cr, biography: { value: `<p>${traits}</p><ul>${actions.map(a => `<li>${rollMarkup(a)}</li>`).join("")}</ul>` } },
      traits: { size }
    },
    items: actions.map(action => ({
      name: action.split(/ [+-]\d|:/)[0].replace(/\.$/, ""),
      type: "feat", img: "icons/svg/sword.svg",
      system: { description: { value: `<p>${rollMarkup(action)}</p>` } }
    }))
  };
}

function page(name, content, sort) {
  return { name, type: "text", sort, text: { content, format: 1 }, ownership: { default: -1 } };
}

function imagePage(name, path) {
  return { name, type: "image", src: `${ROOT}/${path}`, sort: 1000, ownership: { default: -1 } };
}

async function createMaterial() {
  if (!game.user.isGM) throw new Error("Импорт доступен ведущему.");
  const response = await fetch(foundry.utils.getRoute(`${ROOT}/content.json`));
  if (!response.ok) throw new Error(`content.json: HTTP ${response.status}`);
  const data = await response.json();
  const folders = {};
  for (const type of ["Actor", "Scene", "JournalEntry"]) {
    folders[type] = await getOrCreate(game.folders, Folder, `folder-${type}`, { name: TITLE, type });
  }
  const handoutFolder = await getOrCreate(game.folders, Folder, "folder-handouts", {
    name: "Раздатки", type: "JournalEntry", folder: folders.JournalEntry.id
  });
  const handouts = new Map();
  for (const [index, { key, name, html, image }] of data.handouts.entries()) {
    const document = await getOrCreate(game.journal, JournalEntry, `handout-${key ?? index}`, {
      name, folder: handoutFolder.id, ownership: { default: 0 },
      pages: image ? [imagePage(name, image), page("Текст раздатки", html, 2000)] : [page(name, html, 1000)]
    });
    if (key) handouts.set(key, document);
  }
  await getOrCreate(game.journal, JournalEntry, "player-casebook", {
    name: "Дело 17-Б · журнал игроков", folder: folders.JournalEntry.id, ownership: { default: 0 },
    pages: [
      page("Улики", "<h2>Что мы узнали</h2><p>Запишите, где нашли улику, кто её передал и как проверить её происхождение.</p>", 1000),
      page("Хронология", "<h2>В каком порядке это случилось</h2><p>Укажите дату или относительное время и откуда оно известно.</p>", 2000),
      page("Люди и версии", "<h2>Кого и о чём спросить</h2><p>Запишите, чьё имя всплыло, какой вопрос ещё открыт и где искать подтверждение.</p>", 3000)
    ]
  });

  const actors = new Map();
  if (game.system.id === "dnd5e") {
    for (const [key, source] of Object.entries(data.monsters)) {
      const actor = await getOrCreate(game.actors, Actor, `actor-${key}`, makeActor(key, source, folders.Actor.id));
      actors.set(key, actor);
    }
  }

  const guide = await getOrCreate(game.journal, JournalEntry, "gm-guide", {
    name: `${TITLE} · ведущему`, folder: folders.JournalEntry.id, ownership: { default: 0 },
    pages: [
      page("Как вести расследование", data.overview, 0),
      ...data.pages.map(({ name, html }, index) => {
        const scene = data.scenes[index];
        const roster = scene.enemies.map(({ key, count, note }) => {
          const actor = actors.get(key);
          return actor ? `<li>${count} × @UUID[${actor.uuid}]{${actor.name}}${note ? ` · ${note}` : ""}</li>` : "";
        }).join("");
        const clues = scene.evidence.map(({ key }) => {
          const handout = handouts.get(key);
          return `<li>@UUID[${handout.uuid}]{${handout.name}}</li>`;
        }).join("");
        return page(name, (clues ? `<h2>Раздатки сцены</h2><ul>${clues}</ul>` : "")
          + (roster ? `<h2>Актёры для сцены</h2><ul>${roster}</ul>` : "") + rollMarkup(html), (index + 1) * 1000);
      }),
      page("Источники и лицензия", `<p>${data.credit}</p>`, 9000)
    ]
  });

  for (const [index, source] of data.scenes.entries()) {
    const journalPage = guide.pages.find(entry => entry.name === source.name);
    const notes = source.evidence.map(({ key, x, y }) => {
      const handout = handouts.get(key);
      return {
        entryId: handout.id, pageId: handout.pages.find(page => page.type === "image")?.id,
        x: Math.round(x * source.width), y: Math.round(y * source.height),
        texture: { src: "icons/svg/book.svg" }, iconSize: 48, global: false
      };
    });
    await getOrCreate(game.scenes, Scene, `scene-${source.key}`, {
      name: source.name, folder: folders.Scene.id, navigation: true,
      navOrder: (index + 1) * 1000, sort: (index + 1) * 1000,
      width: source.width, height: source.height, padding: 0,
      thumb: `${ROOT}/maps/thumbs/${source.key}.webp`,
      initialLevel: "defaultLevel0000",
      levels: [{
        _id: "defaultLevel0000", name: "Основной уровень",
        elevation: { bottom: 0, top: 20 },
        background: { src: `${ROOT}/maps/${source.key}.webp`, color: "#1f252a", tint: "#ffffff", alphaThreshold: 0.75 },
        textures: { anchorX: 0.5, anchorY: 0.5, offsetX: 0, offsetY: 0, fit: "fill", scaleX: 1, scaleY: 1, rotation: 0 },
        visibility: { levels: ["defaultLevel0000"] }
      }],
      grid: { type: 1, size: 80, distance: 5, units: "ft", alpha: 0.2 },
      tokenVision: false, fog: { mode: 0 },
      journal: guide.id, journalEntryPage: journalPage?.id, notes
    });
  }
  ui.notifications.info(`Импорт завершён. Сцены: ${data.scenes.length}. Актёры: ${actors.size}. Раздатки: ${data.handouts.length}.`);
  return { guide, actors: actors.size, scenes: data.scenes.length, handouts: data.handouts.length };
}

function importContent() {
  activeImport ??= createMaterial().finally(() => { activeImport = undefined; });
  return activeImport;
}

Hooks.once("init", () => {
  game.modules.get(MODULE).api = { importContent };
  class ImportMenu extends foundry.appv1.api.FormApplication {
    render() {
      void importContent().catch(error => {
        console.error(MODULE, error);
        ui.notifications.error(`Импорт «${TITLE}»: ${error.message}`);
      });
      return this;
    }
  }
  game.settings.registerMenu(MODULE, "import", {
    name: "Материалы приключения", label: "Импортировать в мир",
    hint: "Создаёт папки со сценами, актёрами и журналами. Повторный запуск пропускает уже созданные записи.",
    icon: "fas fa-file-import", type: ImportMenu, restricted: true
  });
});
