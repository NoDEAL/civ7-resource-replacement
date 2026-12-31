// ===== [resource-replacement] begin =====
// Remembers where resources were before the age transition. After the base game has finished
// removing/placing resources, every plot that ended up empty gets another resource that is
// valid for the new age and allowed on that plot's terrain/biome/feature.
function rrSnapshotResources() {
  const iWidth = GameplayMap.getGridWidth();
  const iHeight = GameplayMap.getGridHeight();
  const snapshot = new Array(iWidth * iHeight);
  for (let y = 0; y < iHeight; y++) {
    for (let x = 0; x < iWidth; x++) {
      snapshot[y * iWidth + x] = GameplayMap.getResourceType(x, y);
    }
  }
  return snapshot;
}
function rrRegionGroup(x, y) {
  const regionId = GameplayMap.getLandmassRegionId(x, y);
  if (regionId == LandmassRegion.LANDMASS_REGION_NONE || regionId <= 0) return 0;
  return (regionId - 1) % NUM_LANDMASS_GROUPS + 1;
}
// Same rule the base game uses for the Earth map: never touch urban districts or city centers.
function rrIsReplaceablePlot(x, y) {
  const districtID = MapCities.getDistrict(x, y);
  if (districtID == null) return true;
  const typeHash = Districts.get(districtID)?.typeHash;
  return typeHash == DistrictTypes.RURAL || typeHash == DistrictTypes.WILDERNESS;
}
function rrFillEmptiedPlots(before) {
  const iWidth = GameplayMap.getGridWidth();
  const iHeight = GameplayMap.getGridHeight();
  const numResources = GameInfo.Resources.length;
  const countBefore = new Array(numResources).fill(0);
  const countAfter = new Array(numResources).fill(0);
  const groupsAfter = Array.from({ length: numResources }, () => new Set());
  const emptied = [];
  for (let y = 0; y < iHeight; y++) {
    for (let x = 0; x < iWidth; x++) {
      const old = before[y * iWidth + x];
      const now = GameplayMap.getResourceType(x, y);
      if (old !== ResourceTypes.NO_RESOURCE) countBefore[old]++;
      if (now !== ResourceTypes.NO_RESOURCE) {
        countAfter[now]++;
        groupsAfter[now].add(rrRegionGroup(x, y));
      } else if (old !== ResourceTypes.NO_RESOURCE) {
        emptied.push({ x, y, old });
      }
    }
  }
  // Candidates per tile class. tier 0: new this age, tier 1: already on the map and kept,
  // tier 2: valid this age but not picked for this map, tier 3: valid this age but just removed by
  // the base game to make room. Tier 4 (below) is the plot's own old resource, if nothing else fits.
  const candidatesByTile = new Map();
  for (const validBiome of GameInfo.Resource_ValidBiomes) {
    const def = GameInfo.Resources.find((r) => r.ResourceType === validBiome.ResourceType);
    if (!def || !def.Tradeable) continue;
    if (!ResourceBuilder.isResourceValidForAge(def.$hash, g_incomingAge)) continue;
    const idx = def.$index;
    const onMap = countAfter[idx] > 0;
    // Landmass-unique resources that are not on the map have no known landmass.
    if (!onMap && def.LandmassUnique) continue;
    const weight = validBiome.Weight ?? def.Weight;
    if (weight <= 0) continue;
    const tileId = tileClassIdFromValidBiome(validBiome);
    if (tileId === void 0) continue;
    if (!candidatesByTile.has(tileId)) candidatesByTile.set(tileId, []);
    candidatesByTile.get(tileId).push({
      idx,
      weight,
      landmassUnique: def.LandmassUnique,
      tier: onMap ? (countBefore[idx] === 0 ? 0 : 1) : countBefore[idx] === 0 ? 2 : 3
    });
  }
  const placed = new Array(numResources).fill(0);
  let filled = 0;
  let urban = 0;
  let noCandidate = 0;
  for (const { x, y, old } of emptied) {
    if (!rrIsReplaceablePlot(x, y)) {
      urban++;
      continue;
    }
    const group = rrRegionGroup(x, y);
    const allowed = (candidatesByTile.get(getTileId(x, y)) ?? []).filter(
      (c) => (!c.landmassUnique || groupsAfter[c.idx].has(group)) && ResourceBuilder.canHaveResource(x, y, c.idx, true)
    );
    if (allowed.length === 0) {
      noCandidate++;
      console.log(`[resource-replacement] (${x}, ${y}) no replacement for ${GameInfo.Resources[old]?.ResourceType}`);
      continue;
    }
    const tierOf = (c) => c.idx === old ? 4 : c.tier;
    const tier = Math.min(...allowed.map(tierOf));
    // The more often a resource was already picked here, the less likely it is to be picked again.
    const options = allowed.filter((c) => tierOf(c) === tier).map((c) => ({ idx: c.idx, weight: c.weight / (1 + placed[c.idx]) }));
    let chosen = options[options.length - 1].idx;
    if (options.length > 1) {
      const total = options.reduce((sum, o) => sum + o.weight, 0);
      let roll = RandomImpl.fRand("Resource Replacement Pick") * total;
      for (const option of options) {
        roll -= option.weight;
        if (roll <= 0) {
          chosen = option.idx;
          break;
        }
      }
    }
    // Re-claim the plot so that the improvement matches the new resource (as replaceIslandResources does).
    removeRuralDistrict(x, y);
    ResourceBuilder.setResourceType(x, y, chosen);
    placeRuralDistrict(x, y);
    placed[chosen]++;
    filled++;
    console.log(
      `[resource-replacement] (${x}, ${y}) ${GameInfo.Resources[old]?.ResourceType} -> ${GameInfo.Resources[chosen]?.ResourceType} (tier ${tier})`
    );
  }
  console.log(
    `[resource-replacement] Emptied=${emptied.length}, Filled=${filled}, Urban=${urban}, NoCandidate=${noCandidate}`
  );
}
// ===== [resource-replacement] end =====
