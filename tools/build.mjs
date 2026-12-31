// 설치된 게임의 age-transition-post-load.js에 자원 대체 코드를 끼워 넣어 mod/ 를 만든다.
// 함께할 사람에게 줄 dist/resource-replacement-<버전>.zip도 만든다.
// 사용법: node tools/build.mjs [--install]      (게임 폴더가 다르면 환경 변수 CIV7_GAME_ROOT)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MOD_ID = 'resource-replacement';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const gameRoot = process.env.CIV7_GAME_ROOT ?? "C:/Program Files (x86)/Steam/steamapps/common/Sid Meier's Civilization VII";
const relative = 'scripts/age-transition-post-load.js';

let script = fs.readFileSync(path.join(gameRoot, 'Base/modules/base-standard', relative), 'utf8');
const fill = fs.readFileSync(path.join(root, 'src/fill-emptied-plots.js'), 'utf8').replaceAll('\r\n', '\n');

// 정확히 한 번 나오는 자리만 고친다. 패치로 원본이 바뀌었으면 잘못 만들지 말고 멈춘다.
function insert(anchor, replacement) {
  const count = script.split(anchor).length - 1;
  if (count !== 1) {
    throw new Error(`게임 스크립트가 바뀌었습니다. 기준 문구가 ${count}번 나옴: ${JSON.stringify(anchor)}`);
  }
  script = script.replace(anchor, () => replacement);
}

for (const name of ['tileClassIdFromValidBiome', 'getTileId', 'NUM_LANDMASS_GROUPS', 'removeRuralDistrict', 'placeRuralDistrict', 'RandomImpl']) {
  if (!new RegExp(`^import \\{[^}]*\\b${name}\\b`, 'm').test(script)) {
    throw new Error(`게임 스크립트가 더 이상 ${name}을(를) import하지 않습니다`);
  }
}

insert(
  '  const mapName = Configuration.getMapValue("Name");\n',
  '  const rrBefore = rrSnapshotResources();\n  const mapName = Configuration.getMapValue("Name");\n',
);
insert(
  '  generateDiscoveries(iWidth, iHeight, [], g_PolarWaterRows);\n',
  `  try {
    rrFillEmptiedPlots(rrBefore);
  } catch (error) {
    console.error("[resource-replacement] failed: " + error);
  }
  generateDiscoveries(iWidth, iHeight, [], g_PolarWaterRows);
`,
);
insert('function removeObsoleteResources(', `${fill}function removeObsoleteResources(`);
script = script.replace(/\n\/\/# sourceMappingURL=.*\s*$/, '\n');

// 멀티플레이는 모드 ID와 버전이 같은지만 검사한다. 내용이 다르면 버전도 달라지도록 스크립트 내용으로 버전을 정한다
// (내용이 다른데 버전이 같으면 시대 전환에서 동기화가 깨진다).
const version = parseInt(createHash('sha256').update(script).digest('hex').slice(0, 6), 16) + 1;
const modFolder = path.join(root, 'mod');
fs.rmSync(modFolder, { recursive: true, force: true });
fs.cpSync(path.join(root, 'src/mod'), modFolder, { recursive: true });
const modinfo = path.join(modFolder, 'resource-replacement.modinfo');
fs.writeFileSync(modinfo, fs.readFileSync(modinfo, 'utf8').replace('@VERSION@', String(version)));
fs.mkdirSync(path.join(modFolder, 'scripts'));
fs.writeFileSync(path.join(modFolder, relative), script);
console.log(`만듦: ${modFolder} (버전 ${version})`);

// 압축을 풀면 바로 모드 폴더가 되도록 resource-replacement/ 아래에 담는다
const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-zip-'));
fs.cpSync(modFolder, path.join(staging, MOD_ID), { recursive: true });
const zip = path.join(root, 'dist', `${MOD_ID}-${version}.zip`);
fs.mkdirSync(path.dirname(zip), { recursive: true });
execFileSync(path.join(process.env.SystemRoot, 'System32/tar.exe'), ['-a', '-cf', zip, '-C', staging, MOD_ID]);
fs.rmSync(staging, { recursive: true });
console.log(`만듦: ${zip}`);

if (process.argv.includes('--install')) {
  const target = path.join(process.env.LOCALAPPDATA, "Firaxis Games/Sid Meier's Civilization VII/Mods", MOD_ID);
  fs.cpSync(modFolder, target, { recursive: true });
  console.log(`설치함: ${target}`);
}
