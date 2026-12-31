// 만든 모드 스크립트를 실제 게임 모듈·자원 데이터와 모의 엔진으로 돌려 본다. 사용법: node tools/test.mjs [시드 수]
// 모의: 지도(무작위 지형 조합), 구역, canHaveResource(바이옴·강 등 주요 규칙). 게임 엔진 자체의 동작은 검증하지 못한다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const modules = path.join(process.env.CIV7_GAME_ROOT ?? "C:/Program Files (x86)/Steam/steamapps/common/Sid Meier's Civilization VII", 'Base/modules');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-test-'));
for (const dir of ['maps', 'scripts']) fs.cpSync(path.join(modules, 'base-standard', dir), path.join(work, 'mod', dir), { recursive: true });
// 발견물 생성은 검증 대상이 아니라서 비워 둔다
fs.writeFileSync(path.join(work, 'mod/maps/discovery-generator.js'), 'export function generateDiscoveries() {}\n');
fs.writeFileSync(path.join(work, 'package.json'), '{"type":"module"}');
fs.cpSync(path.join(work, 'mod'), path.join(work, 'vanilla'), { recursive: true });
fs.copyFileSync(path.join(root, 'mod/scripts/age-transition-post-load.js'), path.join(work, 'mod/scripts/age-transition-post-load.js'));

const bool = (v) => v === true || v === 'true' || v === '1';
const hash = (s) => [...s].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 7);
const tableCache = {};
function loadTables(age) {
  return structuredClone(tableCache[age] ??= readTables(age));
}
function readTables(age) {
  const tables = {};
  const files = [['base-standard', 'terrain.xml'], ['base-standard', 'maps.xml'], ['base-standard', 'resources.xml'], ['base-standard', 'resources-v2.xml'], [age, 'resources.xml'], [age, 'resources-v2.xml']];
  for (const [module, file] of files) {
    const xml = fs.readFileSync(path.join(modules, module, 'data', file), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    let table = null, update = null;
    for (const [, close, tag, attributes, self] of xml.matchAll(/<(\/?)([A-Za-z_]+)([^>]*?)(\/?)>/g)) {
      const row = Object.fromEntries([...attributes.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
      if (tag === 'Database') continue;
      if (['Row', 'Replace', 'InsertOrIgnore'].includes(tag)) { if (!close) (tables[table] ??= []).push(row); }
      else if (tag === 'Update') { if (close) for (const r of tables[table] ?? []) if (Object.entries(update.Where).every(([k, v]) => r[k] === v)) Object.assign(r, update.Set); update = {}; }
      else if (tag === 'Where' || tag === 'Set') { if (!close) update[tag] = row; }
      else if (!close && !self) table = tag;
    }
  }
  return tables;
}

let state;
let client = ''; // PC마다 다른 값(언어·시계)을 흉내 낸다
let operations = []; // 게임 상태를 바꾸거나 동기화 난수를 쓴 호출 순서
class Table extends Array {
  static get [Symbol.species]() { return Array; }
  lookup(k) { return typeof k === 'number' && k >= 0 && k < this.length ? this[k] : this.find((r) => r.$hash === k || r.$type === k) ?? null; }
}
function gameInfo(tables) {
  const info = {};
  const make = (name, typeKey) => {
    const t = new Table();
    (tables[name] ?? []).forEach((r) => t.push({ ...r, $index: t.length, $type: r[typeKey], $hash: hash(r[typeKey] ?? '') }));
    return (info[name] = t);
  };
  make('Terrains', 'TerrainType'); make('Biomes', 'BiomeType'); make('Features', 'FeatureType'); make('MapIslandBehavior', 'MapType');
  for (const r of make('Resources', 'ResourceType')) {
    for (const k of ['AdjacentToLand', 'RequiresRiver', 'NoRiver', 'LandmassUnique', 'Staple', 'UnlocksCiv']) r[k] = bool(r[k]);
    r.Tradeable = r.Tradeable === undefined || bool(r.Tradeable);
    r.Weight = Number(r.Weight ?? 1); r.MinimumPerLandmass = Number(r.MinimumPerLandmass ?? 1);
  }
  for (const r of make('Resource_ValidBiomes', 'x')) r.Weight = r.Weight === undefined ? 1 : Number(r.Weight);
  make('Resource_ValidAges', 'x');
  info.Ages = new Table(); info.Ages.push({ AgeType: state.age, $index: 0, $hash: hash(state.age) });
  return new Proxy(info, { get: (o, k) => (o[k] ??= new Table()) });
}
const rng = () => { state.random = (Math.imul(state.random, 1103515245) + 12345) >>> 0; return state.random >>> 16; };
const at = (x, y) => state.plots[y * state.width + x];
const enumProxy = (values = {}) => new Proxy(values, { get: (o, k) => o[k] ?? hash(String(k)) });
const handlers = { mod: {}, vanilla: {} };
let loading;
Object.assign(globalThis, {
  engine: { on: (name, f) => (handlers[loading][name] = f), call() {} },
  Configuration: { getGameValue: () => 'X', getMapValue: () => 'LOC_MAP_CONTINENTS_NAME', getGame: () => ({}), getMap: () => ({}) },
  Database: { makeHash: hash }, Locale: { compose: (s) => client + s }, Game: { get age() { return hash(state.age); } },
  Players: { getWasEverAliveIds: () => [], getAliveIds: () => [], getAlive: () => [] },
  ResourceTypes: { NO_RESOURCE: -1 }, FeatureTypes: { NO_FEATURE: -1 },
  DistrictTypes: { RURAL: 'RURAL', WILDERNESS: 'WILDERNESS', URBAN: 'URBAN' },
  LandmassRegion: { LANDMASS_REGION_NONE: 0, LANDMASS_REGION_DEFAULT: 0, LANDMASS_REGION_ANY: 255 },
  PlotTags: enumProxy(), DirectionTypes: enumProxy({ NUM_DIRECTION_TYPES: 6 }),
  TerrainBuilder: { storeWaterData() {}, getRandomNumber: (n, label) => { operations.push(`random ${n} ${label}`); return rng() % Math.max(1, n); } },
  MapCities: { getDistrict: (x, y) => (at(x, y).district ? { x, y } : null), getCity: (x, y) => (at(x, y).owned ? { x, y } : null) },
  Districts: { get: ({ x, y }) => ({ typeHash: at(x, y).district }) },
  Cities: { get: () => ({ location: { x: -1, y: -1 }, Districts: { removeDistrict: ({ x, y }) => (operations.push(`remove ${x} ${y}`), at(x, y).district = null) }, Growth: { claimPlot: ({ x, y }) => { operations.push(`claim ${x} ${y}`); at(x, y).district = 'RURAL'; at(x, y).improvedFor = at(x, y).resource; } } }) },
  GameplayMap: {
    getGridWidth: () => state.width, getGridHeight: () => state.height,
    getTerrainType: (x, y) => at(x, y).terrain, getBiomeType: (x, y) => at(x, y).biome, getFeatureType: (x, y) => at(x, y).feature,
    getResourceType: (x, y) => at(x, y).resource, getLandmassRegionId: (x, y) => at(x, y).region,
    hasPlotTag: () => false, isWater: () => false, isAdjacentToLand: (x, y) => at(x, y).adjacentToLand,
    getIndexFromXY: (x, y) => y * state.width + x,
  },
  ResourceBuilder: {
    getResourceCounts: () => GameInfo.Resources.map((r) => state.plots.filter((p) => p.resource === r.$index).length),
    isResourceValidForAge: (h, age) => GameInfo.Resource_ValidAges.some((a) => hash(a.ResourceType) === h && hash(a.AgeType) === age),
    isResourceRequiredForAge: () => false,
    getGeneratedMapResources: () => state.generated,
    setResourceType: (x, y, r) => { operations.push(`resource ${x} ${y} ${r}`); at(x, y).resource = r; },
    canHaveResource: (x, y, r) => canHave(at(x, y), GameInfo.Resources[r]),
  },
});
function canHave(p, def) {
  if (def.RequiresRiver && !p.river || def.NoRiver && p.river || def.AdjacentToLand && !p.adjacentToLand) return false;
  return GameInfo.Resource_ValidBiomes.some((v) => v.ResourceType === def.ResourceType && GameInfo.Terrains[p.terrain].TerrainType === v.TerrainType
    && GameInfo.Biomes[p.biome].BiomeType === v.BiomeType && (p.feature < 0 ? undefined : GameInfo.Features[p.feature].FeatureType) === (v.FeatureType || undefined));
}
const validIn = (age) => GameInfo.Resources.filter((r) => r.Tradeable && ResourceBuilder.isResourceValidForAge(r.$hash, hash(age)));
function newMap(seed, from, to) {
  state = { age: to, random: seed * 7919 + 1, width: 84, height: 54, plots: [] };
  globalThis.GameInfo = gameInfo(loadTables(to.toLowerCase().replace('_', '-')));
  const old = validIn(from).filter((r) => !validIn(to).includes(r) || rng() % 3 > 0), oldSet = new Set(old);
  state.generated = validIn(to).filter((r) => !oldSet.has(r)).map((r) => r.$hash);
  const rows = GameInfo.Resource_ValidBiomes;
  for (let i = 0; i < state.width * state.height; i++) {
    const v = rows[rng() % rows.length];
    const p = {
      terrain: GameInfo.Terrains.lookup(v.TerrainType).$index, biome: GameInfo.Biomes.lookup(v.BiomeType).$index,
      feature: v.FeatureType ? GameInfo.Features.lookup(v.FeatureType).$index : -1, resource: -1, region: 1 + (i % state.width >= 42 ? 1 : 0),
      river: rng() % 4 === 0, adjacentToLand: rng() % 5 > 0, owned: rng() % 3 === 0, district: null,
    };
    if (rng() % 8 === 0) { const fit = old.filter((r) => canHave(p, r)); if (fit.length) p.resource = fit[rng() % fit.length].$index; }
    if (p.owned && p.resource >= 0) p.district = 'RURAL';
    state.plots.push(p);
  }
}
// PC마다 다른 값을 게임 스크립트가 쓰면 바로 드러나게 한다
Math.random = () => { throw new Error('Math.random은 PC마다 달라 동기화가 깨짐'); };
for (const name of ['GameContext', 'UI', 'localStorage', 'Network']) {
  Object.defineProperty(globalThis, name, { configurable: true, get() { throw new Error(`${name}은(는) PC마다 다름`); } });
}
const log = console.log;
const quiet = [];
console.log = (...a) => quiet.push(a.join(' '));
console.error = (...a) => quiet.push('ERROR ' + a.join(' '));
newMap(1, 'AGE_ANTIQUITY', 'AGE_EXPLORATION');
for (loading of ['mod', 'vanilla']) await import(pathToFileURL(path.join(work, loading, 'scripts/age-transition-post-load.js')));

const seeds = Number(process.argv[2] ?? 20);
// 다른 PC(다른 언어·시계)에서 같은 전환을 돌린 결과: 호출 순서, 최종 지도, 난수 상태
function runOnClient(name, clockOffset, seed, from, to) {
  const now = Date.now;
  client = name;
  Date.now = () => now() * 3 + clockOffset;
  newMap(seed, from, to);
  operations = [];
  handlers.mod.RequestAgeInitializationParameters({ numMajorPlayers: 0, incomingAge: hash(to) });
  handlers.mod.GenerateAgeTransition();
  Date.now = now;
  client = '';
  return JSON.stringify([operations, state.plots, state.random]);
}
for (const [from, to] of [['AGE_ANTIQUITY', 'AGE_EXPLORATION'], ['AGE_EXPLORATION', 'AGE_MODERN']]) {
  const sum = { vanilla: [0, 0], mod: [0, 0], ownedVanilla: 0, ownedMod: 0, restored: 0, synced: 0 };
  for (let seed = 1; seed <= seeds; seed++) {
    const results = {};
    for (const kind of ['vanilla', 'mod']) {
      newMap(seed, from, to);
      const before = state.plots.map((p) => p.resource);
      operations = [];
      quiet.length = 0;
      handlers[kind].RequestAgeInitializationParameters({ numMajorPlayers: 0, incomingAge: hash(to) });
      handlers[kind].GenerateAgeTransition();
      const failure = quiet.find((l) => l.startsWith('ERROR'));
      assert.ok(!failure, failure);
      if (kind === 'mod') {
        const host = JSON.stringify([operations, state.plots, state.random]);
        const hostState = state;
        assert.ok(runOnClient('en', 12345, seed, from, to) === host, `지도 ${seed}: 다른 PC와 결과가 다름`);
        state = hostState;
        sum.synced++;
      }
      const lost = state.plots.filter((p, i) => before[i] >= 0 && p.resource < 0);
      sum[kind][0] += lost.length; sum[kind][1] += before.filter((r) => r >= 0).length;
      results[kind] = state.plots.map((p) => p.resource);
      if (kind === 'vanilla') sum.ownedVanilla += lost.filter((p) => p.owned).length;
      else {
        sum.ownedMod += lost.filter((p) => p.owned).length;
        state.plots.forEach((p, i) => {
          if (p.resource < 0) return;
          const def = GameInfo.Resources[p.resource];
          assert.ok(ResourceBuilder.isResourceValidForAge(def.$hash, hash(to)), `${def.ResourceType} 시대 무효`);
          assert.ok(canHave(p, def), `${def.ResourceType} 지형 무효`);
          if (p.owned && p.resource !== before[i]) assert.strictEqual(p.improvedFor, p.resource, '시설이 새 자원과 안 맞음');
          if (results.vanilla[i] >= 0) assert.strictEqual(p.resource, results.vanilla[i], '기본 배치가 바뀜');
          else {
            assert.ok(before[i] >= 0, '원래 비어 있던 칸에 배치함');
            // 원래 자원을 되살리는 것은 이 칸에 맞는 다른 자원이 없을 때만 (대륙 고유 자원은 대륙이 달라 못 놓을 수 있음)
            if (before[i] === p.resource) {
              sum.restored++;
              assert.ok(!validIn(to).some((r) => r.$index !== p.resource && !r.LandmassUnique && canHave(p, r)), '다른 후보가 있는데 원래 자원을 되살림');
            }
          }
        });
      }
    }
  }
  log(`${from} -> ${to} (지도 ${seeds}개): 전환 후 빈 칸 기본 ${sum.vanilla[0]} (도시 영토 ${sum.ownedVanilla}) -> 모드 ${sum.mod[0]} (도시 영토 ${sum.ownedMod}), 원래 자원 유지 ${sum.restored}, PC 간 결과 일치 ${sum.synced}/${seeds} / 전환 전 자원 ${sum.mod[1]}`);
}
fs.rmSync(work, { recursive: true, force: true });
log('통과');
