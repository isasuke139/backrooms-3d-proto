/**
 * Deterministic Backrooms level transition rules and Noclip state evaluator.
 *
 * Pure ES module with zero DOM or Three.js dependencies.
 * Designed to mirror a future Godot 4.3 server-authoritative TransitionAuthority.
 *
 * Source: The Backrooms Wiki (Fandom) — https://backrooms.fandom.com/wiki/Backrooms_Wiki
 * License: CC-BY-SA-3.0 — https://creativecommons.org/licenses/by-sa/3.0/
 */

import { LEVELS } from "./lore_data.js";

const CHUNK_WORLD_SIZE = 24.0;

export const TRIGGER_TYPES = Object.freeze({
  NOCLIP_WALL: "NOCLIP_WALL",
  DISTANCE_DRIFT: "DISTANCE_DRIFT",
  MANILA_ENTER: "MANILA_ENTER",
  MANILA_REST: "MANILA_REST",
  HUB_SEQUENCE: "HUB_SEQUENCE",
  HUB_DOOR: "HUB_DOOR",
  STAIRWELL: "STAIRWELL",
  FLOOR_STAIRS: "FLOOR_STAIRS",
  OUTLET_NOCLIP: "OUTLET_NOCLIP",
  EXIT_DOOR: "EXIT_DOOR",
});

export const TRANSITION_GRAPH = Object.freeze([
  {
    id: "L0_NOCLIP",
    from: "level_0",
    to: ["level_1", "level_2"],
    trigger: TRIGGER_TYPES.NOCLIP_WALL,
    label: "壁面境界からのノークリップ（Level 1 / Level 2）",
    wikiCitation: "https://backrooms.fandom.com/wiki/Level_0#Exits",
  },
  {
    id: "L0_DRIFT_L1",
    from: "level_0",
    to: ["level_1"],
    trigger: TRIGGER_TYPES.DISTANCE_DRIFT,
    label: "長距離彷徨によるガレージ境界への自然移行（≥120m）",
    wikiCitation: "https://backrooms.fandom.com/wiki/Level_0#Exits",
  },
  {
    id: "L0_STAIRS_L1",
    from: "level_0",
    to: ["level_1"],
    trigger: TRIGGER_TYPES.STAIRWELL,
    label: "階段を上って Level 1 へ移動",
    wikiCitation: "https://backrooms.fandom.com/wiki/Level_1#Entrances",
  },
  {
    id: "L0_MANILA",
    from: "level_0",
    to: ["manila_room"],
    trigger: TRIGGER_TYPES.MANILA_ENTER,
    label: "空間異常 The Manila Room へ入室",
    wikiCitation: "https://backrooms.fandom.com/wiki/Level_0#The_Manila_Room",
  },
  {
    id: "MANILA_EXIT",
    from: "manila_room",
    to: ["level_1", "level_2"],
    trigger: TRIGGER_TYPES.MANILA_REST,
    label: "Manila Room 内での滞在・休息による脱出（Level 1 / Level 2）",
    wikiCitation: "https://backrooms.fandom.com/wiki/Level_0#The_Manila_Room",
  },
  {
    id: "MANILA_BACK_L0",
    from: "manila_room",
    to: ["level_0"],
    trigger: TRIGGER_TYPES.EXIT_DOOR,
    label: "Level 0 の黄色い廊下へ戻る",
    wikiCitation: "https://backrooms.fandom.com/wiki/Level_0#The_Manila_Room",
  },
  {
    id: "L1_STAIRS",
    from: "level_1",
    to: ["level_0", "level_2"],
    trigger: TRIGGER_TYPES.STAIRWELL,
    label: "階段による階層移動（Level 0 / Level 2）",
    wikiCitation: "https://backrooms.fandom.com/wiki/Level_1#Exits",
  },
  {
    id: "L1_FLOOR_CHANGE",
    from: "level_1",
    to: ["level_1"],
    trigger: TRIGGER_TYPES.FLOOR_STAIRS,
    label: "立体駐車場内の階段で別フロアへ昇降（1F〜2000F）",
    wikiCitation: "https://backrooms.fandom.com/wiki/Level_1#Description",
  },
  {
    id: "L1_HUB_SEQ",
    from: "level_1",
    to: ["the_hub"],
    trigger: TRIGGER_TYPES.HUB_SEQUENCE,
    label: "Door B → Door A 確定シーケンスによる The Hub 到達",
    wikiCitation: "https://backrooms.fandom.com/wiki/Level_1#Exits",
  },
  {
    id: "L1_OUTLET_NOCLIP",
    from: "level_1",
    to: ["level_2", "level_0"],
    trigger: TRIGGER_TYPES.OUTLET_NOCLIP,
    label: "コンセント付き壁面からのノークリップ（Wiki上 Level 188／試作版は隣接実装階層）",
    wikiCitation: "https://backrooms.fandom.com/wiki/Level_1#Exits",
  },
  {
    id: "HUB_KEY_DOOR",
    from: "the_hub",
    to: ["level_0", "level_1", "level_2", "level_3", "level_4", "level_11", "level_37", "level_178_eta", "level_188", "level_3999"],
    trigger: TRIGGER_TYPES.HUB_DOOR,
    label: "Object 2 (Level Key) による番号付き階層ドアの解錠遷移",
    wikiCitation: "https://backrooms.fandom.com/wiki/The_Hub#Exits",
  },
  {
    id: "L2_FIRE_EXIT",
    from: "level_2",
    to: ["level_1", "level_3"],
    trigger: TRIGGER_TYPES.EXIT_DOOR,
    label: "非常口 / 這い穴からの Level 1 帰還、または保守通路からの Level 3 進行",
    wikiCitation: "https://backrooms.fandom.com/wiki/Level_2#Exits",
  },
  {
    id: "L3_EXITS",
    from: "level_3",
    to: ["level_4", "level_11", "level_2"],
    trigger: TRIGGER_TYPES.EXIT_DOOR,
    label: "エレベーター / OFFICE SECTOR 扉 (Level 4)・マンホール梯子 (Level 11)・保守通路帰還 (Level 2)",
    wikiCitation: "https://backrooms.fandom.com/wiki/Level_3#Exits",
  },
  {
    id: "L4_EXITS",
    from: "level_4",
    to: ["level_3", "level_37", "level_11", "the_hub"],
    trigger: TRIGGER_TYPES.EXIT_DOOR,
    label: "オフィス階段・白タイル廊下・非常口経由 (Level 3 / Level 37 / Level 11 / The Hub)",
    wikiCitation: "https://backrooms.fandom.com/wiki/Level_4#Entrances_and_Exits",
  },
  {
    id: "L11_EXITS",
    from: "level_11",
    to: ["level_2", "level_37", "level_178_eta", "the_hub"],
    trigger: TRIGGER_TYPES.EXIT_DOOR,
    label: "マンホール (Level 2)・水路扉 (Level 37)・日本家屋 (Level 178 η)",
    wikiCitation: "https://backrooms.fandom.com/wiki/Level_11#Exits",
  },
  {
    id: "L37_EXITS",
    from: "level_37",
    to: ["level_4", "level_178_eta", "level_3999", "the_hub"],
    trigger: TRIGGER_TYPES.EXIT_DOOR,
    label: "無水廊下 (Level 4)・潜水温泉 (Level 178 η)・マゼンタタイル (Level 3999)・白タイル扉 (The Hub)",
    wikiCitation: "https://backrooms.fandom.com/wiki/Level_37#Entrances_and_Exits",
  },
  {
    id: "L178_ETA_EXITS",
    from: "level_178_eta",
    to: ["level_11", "level_37", "level_3999", "the_hub"],
    trigger: TRIGGER_TYPES.EXIT_DOOR,
    label: "入口玄関 (Level 11)・温泉潜水 (Level 37)・【秘湯】暖簾 (Level 3999)・管理事務所 (The Hub)",
    wikiCitation: "https://backrooms.fandom.com/ja/wiki/Level_178_%CE%B7",
  },
  {
    id: "L188_EXITS",
    from: "level_188",
    to: ["level_0", "level_11", "the_hub"],
    trigger: TRIGGER_TYPES.EXIT_DOOR,
    label: "開いた窓・非常階段・ホテル連絡扉による移動 (Level 0 / Level 11 / The Hub)",
    wikiCitation: "https://backrooms.fandom.com/wiki/Level_188#Exits",
  },
  {
    id: "L3999_EXITS",
    from: "level_3999",
    to: ["the_hub", "level_0", "level_4"],
    trigger: TRIGGER_TYPES.EXIT_DOOR,
    label: "ロビー回転扉による帰還遷移 (The Hub / Level 0 / Level 4)",
    wikiCitation: "https://backrooms.fandom.com/wiki/Level_399#Exits",
  },
]);

function deterministicRoll(worldSeed, tag, cx, cz) {
  let h = (Number(worldSeed) || 1999) >>> 0;
  const input = `${tag}:${cx}:${cz}`;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function defaultSpawnFor(targetLevelId) {
  if (!LEVELS[targetLevelId]) {
    return { x: 1.5, z: 1.5 };
  }
  if (targetLevelId === "level_3999") {
    return { x: 11.2, z: 9.2 };
  }
  if (targetLevelId === "level_37") {
    return { x: 10.6, z: 13.8 };
  }
  return { x: 1.5, z: 1.5 };
}

/**
 * Pure deterministic evaluator for level transitions & noclip triggers.
 */
export function evaluateTransition({
  currentLevelId,
  triggerType,
  worldSeed = 1999,
  playerPos = { x: 0, z: 0 },
  context = {},
}) {
  const px = Number(playerPos?.x ?? 0);
  const pz = Number(playerPos?.z ?? 0);
  const cx = Math.floor(px / CHUNK_WORLD_SIZE);
  const cz = Math.floor(pz / CHUNK_WORLD_SIZE);

  if (!LEVELS[currentLevelId]) {
    return {
      allowed: false,
      targetLevelId: null,
      ruleId: "INVALID_SOURCE_LEVEL",
      reason: `未知の現在階層: ${currentLevelId}`,
      wikiCitation: "https://backrooms.fandom.com/wiki/Backrooms_Wiki",
      spawnPos: { x: 1.5, z: 1.5 },
      requiresKey: false,
    };
  }

  // LEVEL 0 rules
  if (currentLevelId === "level_0") {
    if (triggerType === TRIGGER_TYPES.NOCLIP_WALL) {
      const roll = deterministicRoll(worldSeed, "l0_noclip", cx, cz);
      const target = roll < 0.7 ? "level_1" : "level_2";
      return {
        allowed: true,
        targetLevelId: target,
        ruleId: "L0_NOCLIP",
        reason: `壁面ノークリップ成功 → ${LEVELS[target].name} へ転移`,
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_0#Exits",
        spawnPos: defaultSpawnFor(target),
        requiresKey: false,
      };
    }
    if (triggerType === TRIGGER_TYPES.DISTANCE_DRIFT) {
      const dist = Math.hypot(px, pz);
      if (dist >= 120) {
        return {
          allowed: true,
          targetLevelId: "level_1",
          ruleId: "L0_DRIFT_L1",
          reason: `長距離彷徨 (${dist.toFixed(1)}m ≥ 120m) により空間が Level 1 の駐車場へ変質`,
          wikiCitation: "https://backrooms.fandom.com/wiki/Level_0#Exits",
          spawnPos: defaultSpawnFor("level_1"),
          requiresKey: false,
        };
      }
      return {
        allowed: false,
        targetLevelId: null,
        ruleId: "L0_DRIFT_TOO_CLOSE",
        reason: `長距離移行には 120m 以上の移動が必要です (現在 ${dist.toFixed(1)}m)`,
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_0#Exits",
        spawnPos: defaultSpawnFor("level_0"),
        requiresKey: false,
      };
    }
    if (triggerType === TRIGGER_TYPES.STAIRWELL || triggerType === TRIGGER_TYPES.EXIT_DOOR) {
      const target =
        context.targetLevelId && LEVELS[context.targetLevelId]
          ? context.targetLevelId
          : "level_1";
      return {
        allowed: true,
        targetLevelId: target,
        ruleId: "L0_STAIRS_L1",
        reason: `階段を経由して ${LEVELS[target].name} へ到達`,
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_1#Entrances",
        spawnPos: defaultSpawnFor(target),
        requiresKey: false,
      };
    }
    if (triggerType === TRIGGER_TYPES.MANILA_ENTER) {
      return {
        allowed: true,
        targetLevelId: "manila_room",
        ruleId: "L0_MANILA",
        reason: "マニラ模様の壁紙が漂う空間異常 The Manila Room へ入室",
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_0#The_Manila_Room",
        spawnPos: defaultSpawnFor("manila_room"),
        requiresKey: false,
      };
    }
  }

  // MANILA ROOM rules
  if (currentLevelId === "manila_room") {
    if (triggerType === TRIGGER_TYPES.MANILA_REST) {
      let target;
      if (["level_1", "level_2", "level_0"].includes(context.preferredTarget)) {
        target = context.preferredTarget;
      } else {
        const roll = deterministicRoll(worldSeed, "manila_exit", cx, cz);
        target = roll < 0.5 ? "level_1" : "level_2";
      }
      return {
        allowed: true,
        targetLevelId: target,
        ruleId: "MANILA_EXIT",
        reason: `Manila Room での滞在により ${LEVELS[target].name} へ安定脱出`,
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_0#The_Manila_Room",
        spawnPos: defaultSpawnFor(target),
        requiresKey: false,
      };
    }
    if (triggerType === TRIGGER_TYPES.EXIT_DOOR || triggerType === TRIGGER_TYPES.STAIRWELL) {
      return {
        allowed: true,
        targetLevelId: "level_0",
        ruleId: "MANILA_BACK_L0",
        reason: "Level 0 の黄色い廊下へ帰還",
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_0#The_Manila_Room",
        spawnPos: defaultSpawnFor("level_0"),
        requiresKey: false,
      };
    }
    if (triggerType === TRIGGER_TYPES.NOCLIP_WALL) {
      const roll = deterministicRoll(worldSeed, "manila_noclip", cx, cz);
      const target = roll < 0.5 ? "level_1" : "level_2";
      return {
        allowed: true,
        targetLevelId: target,
        ruleId: "MANILA_NOCLIP",
        reason: `Manila Room からのノークリップ → ${LEVELS[target].name}`,
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_0#The_Manila_Room",
        spawnPos: defaultSpawnFor(target),
        requiresKey: false,
      };
    }
  }

  // LEVEL 1 rules
  if (currentLevelId === "level_1") {
    if (triggerType === TRIGGER_TYPES.FLOOR_STAIRS) {
      const curFloor = Math.max(1, Math.min(2000, Math.trunc(Number(context.currentFloor ?? 2) || 2)));
      const delta = Math.trunc(Number(context.delta ?? 1) || 1);
      const nextFloor = ((curFloor - 1 + delta + 200000) % 2000) + 1;
      return {
        allowed: true,
        targetLevelId: "level_1",
        ruleId: "L1_FLOOR_CHANGE",
        targetFloor: nextFloor,
        reason: `階段で Level 1 の ${nextFloor}F へ移動しました (1F〜2000F)`,
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_1#Description",
        spawnPos: defaultSpawnFor("level_1"),
        requiresKey: false,
      };
    }
    if (triggerType === TRIGGER_TYPES.HUB_SEQUENCE) {
      if (context.sequenceStep === "door_a_after_b" || context.sequenceCompleted === true) {
        return {
          allowed: true,
          targetLevelId: "the_hub",
          ruleId: "L1_HUB_SEQ",
          reason: "Door B → Door A 確定シーケンス完了！ The Hub へ到達",
          wikiCitation: "https://backrooms.fandom.com/wiki/Level_1#Exits",
          spawnPos: defaultSpawnFor("the_hub"),
          requiresKey: false,
        };
      }
      return {
        allowed: false,
        targetLevelId: null,
        ruleId: "L1_HUB_SEQ_INCOMPLETE",
        reason: "Door B → Door A sequence required (先に Door B を通過してください)",
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_1#Exits",
        spawnPos: defaultSpawnFor("level_1"),
        requiresKey: false,
      };
    }
    if (triggerType === TRIGGER_TYPES.STAIRWELL || triggerType === TRIGGER_TYPES.EXIT_DOOR) {
      const target =
        context.targetLevelId === "level_0" || context.targetLevelId === "level_2"
          ? context.targetLevelId
          : "level_2";
      return {
        allowed: true,
        targetLevelId: target,
        ruleId: "L1_STAIRS",
        reason: `階段・無施錠扉を経由して ${LEVELS[target].name} へ移動`,
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_1#Exits",
        spawnPos: defaultSpawnFor(target),
        requiresKey: false,
      };
    }
    if (triggerType === TRIGGER_TYPES.OUTLET_NOCLIP || triggerType === TRIGGER_TYPES.NOCLIP_WALL) {
      const roll = deterministicRoll(worldSeed, "l1_noclip", cx, cz);
      const target = roll < 0.65 ? "level_2" : "level_0";
      return {
        allowed: true,
        targetLevelId: target,
        ruleId: "L1_OUTLET_NOCLIP",
        reason: `壁コンセント境界からのノークリップ（Wiki上 Level 188 行き／試作版は ${LEVELS[target].name} へ転送）`,
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_1#Exits",
        spawnPos: defaultSpawnFor(target),
        requiresKey: false,
      };
    }
  }

  // THE HUB rules
  if (currentLevelId === "the_hub") {
    if (triggerType === TRIGGER_TYPES.HUB_DOOR) {
      const target = context.targetLevelId;
      if (target === "manila_room") {
        return {
          allowed: false,
          targetLevelId: null,
          ruleId: "HUB_NO_MANILA_DOOR",
          reason: "Manila Room は Level 0 内部の空間異常のため The Hub に直通扉は存在しません",
          wikiCitation: "https://backrooms.fandom.com/wiki/The_Hub#Exits",
          spawnPos: defaultSpawnFor("the_hub"),
          requiresKey: false,
        };
      }
      if (!context.hasLevelKey) {
        return {
          allowed: false,
          targetLevelId: null,
          ruleId: "HUB_KEY_REQUIRED",
          reason: "Object 2 (Level Key) required — 周囲の台座から Level Key を取得してください",
          wikiCitation: "https://backrooms.fandom.com/wiki/Object_2",
          spawnPos: defaultSpawnFor("the_hub"),
          requiresKey: true,
        };
      }
      if (!target || !LEVELS[target] || target === "the_hub") {
        return {
          allowed: false,
          targetLevelId: null,
          ruleId: "HUB_INVALID_TARGET",
          reason: `無効な扉の遷移先: ${String(target)}`,
          wikiCitation: "https://backrooms.fandom.com/wiki/The_Hub#Exits",
          spawnPos: defaultSpawnFor("the_hub"),
          requiresKey: true,
        };
      }
      return {
        allowed: true,
        targetLevelId: target,
        ruleId: "HUB_KEY_DOOR",
        reason: `Level Key で解錠し ${LEVELS[target].name} へ転移`,
        wikiCitation: "https://backrooms.fandom.com/wiki/The_Hub#Exits",
        spawnPos: defaultSpawnFor(target),
        requiresKey: true,
      };
    }
    if (triggerType === TRIGGER_TYPES.NOCLIP_WALL || triggerType === TRIGGER_TYPES.EXIT_DOOR) {
      const target =
        context.targetLevelId &&
        LEVELS[context.targetLevelId] &&
        context.targetLevelId !== "the_hub" &&
        context.targetLevelId !== "manila_room"
          ? context.targetLevelId
          : "level_1";
      return {
        allowed: true,
        targetLevelId: target,
        ruleId: "HUB_FALLBACK_EXIT",
        reason: `トンネル境界から ${LEVELS[target].name} へ転移`,
        wikiCitation: "https://backrooms.fandom.com/wiki/The_Hub#Exits",
        spawnPos: defaultSpawnFor(target),
        requiresKey: false,
      };
    }
  }

  // LEVEL 2 rules
  if (currentLevelId === "level_2") {
    if (triggerType === TRIGGER_TYPES.STAIRWELL || triggerType === TRIGGER_TYPES.EXIT_DOOR) {
      if (context.targetLevelId && !["level_1", "level_3"].includes(context.targetLevelId)) {
        return {
          allowed: false,
          targetLevelId: null,
          ruleId: "L2_NON_CANON_EXIT",
          reason: `Level 2 からは非公式遷移先 (${context.targetLevelId}) へは直接戻れません（Fire Exit / 這い穴 → Level 1、保守通路 → Level 3）`,
          wikiCitation: "https://backrooms.fandom.com/wiki/Level_2#Exits",
          spawnPos: defaultSpawnFor("level_2"),
          requiresKey: false,
        };
      }
      const target = context.targetLevelId === "level_3" ? "level_3" : "level_1";
      return {
        allowed: true,
        targetLevelId: target,
        ruleId: target === "level_3" ? "L2_TO_L3" : "L2_FIRE_EXIT",
        reason:
          target === "level_3"
            ? `長い保守通路を経て ${LEVELS.level_3.name} へ進入`
            : `非常口 / 狭い這い穴から ${LEVELS.level_1.name} へ帰還`,
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_2#Exits",
        spawnPos: defaultSpawnFor(target),
        requiresKey: false,
      };
    }
    if (triggerType === TRIGGER_TYPES.NOCLIP_WALL) {
      return {
        allowed: true,
        targetLevelId: "level_1",
        ruleId: "L2_NOCLIP",
        reason: `保守管路壁面からのノークリップ → ${LEVELS.level_1.name}`,
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_2#Exits",
        spawnPos: defaultSpawnFor("level_1"),
        requiresKey: false,
      };
    }
  }

  // LEVEL 3 rules
  if (currentLevelId === "level_3") {
    if (triggerType === TRIGGER_TYPES.STAIRWELL || triggerType === TRIGGER_TYPES.EXIT_DOOR) {
      const allowedTargets = ["level_4", "level_11", "level_2"];
      const target = allowedTargets.includes(context.targetLevelId) ? context.targetLevelId : "level_4";
      return {
        allowed: true,
        targetLevelId: target,
        ruleId: `L3_TO_${target.toUpperCase()}`,
        reason: `${LEVELS[target].name} へ移動しました`,
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_3#Exits",
        spawnPos: defaultSpawnFor(target),
        requiresKey: false,
      };
    }
    if (triggerType === TRIGGER_TYPES.NOCLIP_WALL) {
      const roll = deterministicRoll(worldSeed, "l3_noclip", cx, cz);
      const target = roll < 0.65 ? "level_4" : "level_2";
      return {
        allowed: true,
        targetLevelId: target,
        ruleId: "L3_NOCLIP",
        reason: `高圧電気室境界からのノークリップ → ${LEVELS[target].name}`,
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_3#Exits",
        spawnPos: defaultSpawnFor(target),
        requiresKey: false,
      };
    }
  }

  // LEVEL 4 rules
  if (currentLevelId === "level_4") {
    if (triggerType === TRIGGER_TYPES.STAIRWELL || triggerType === TRIGGER_TYPES.EXIT_DOOR) {
      const allowedTargets = ["level_3", "level_37", "level_11", "the_hub"];
      const target = allowedTargets.includes(context.targetLevelId) ? context.targetLevelId : "level_3";
      return {
        allowed: true,
        targetLevelId: target,
        ruleId: `L4_TO_${target.toUpperCase()}`,
        reason: `オフィス出口から ${LEVELS[target].name} へ移動しました`,
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_4#Entrances_and_Exits",
        spawnPos: defaultSpawnFor(target),
        requiresKey: false,
      };
    }
    if (triggerType === TRIGGER_TYPES.NOCLIP_WALL) {
      const roll = deterministicRoll(worldSeed, "l4_noclip", cx, cz);
      const target = roll < 0.5 ? "level_3" : "level_37";
      return {
        allowed: true,
        targetLevelId: target,
        ruleId: "L4_NOCLIP",
        reason: `オフィス壁面からのノークリップ → ${LEVELS[target].name}`,
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_4#Entrances_and_Exits",
        spawnPos: defaultSpawnFor(target),
        requiresKey: false,
      };
    }
  }

  // LEVEL 11 rules
  if (currentLevelId === "level_11") {
    if (triggerType === TRIGGER_TYPES.STAIRWELL || triggerType === TRIGGER_TYPES.EXIT_DOOR) {
      const allowedTargets = ["level_2", "level_37", "level_178_eta", "the_hub"];
      const target = allowedTargets.includes(context.targetLevelId) ? context.targetLevelId : "level_2";
      return {
        allowed: true,
        targetLevelId: target,
        ruleId: `L11_TO_${target.toUpperCase()}`,
        reason: `都市区画から ${LEVELS[target].name} へ移動しました`,
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_11#Exits",
        spawnPos: defaultSpawnFor(target),
        requiresKey: false,
      };
    }
    if (triggerType === TRIGGER_TYPES.NOCLIP_WALL) {
      const roll = deterministicRoll(worldSeed, "l11_noclip", cx, cz);
      const target = roll < 0.5 ? "level_2" : "level_178_eta";
      return {
        allowed: true,
        targetLevelId: target,
        ruleId: "L11_NOCLIP",
        reason: `ビル壁面からのノークリップ → ${LEVELS[target].name}`,
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_11#Exits",
        spawnPos: defaultSpawnFor(target),
        requiresKey: false,
      };
    }
  }

  // LEVEL 37 (Sublimity / Poolrooms) rules
  if (currentLevelId === "level_37") {
    if (triggerType === TRIGGER_TYPES.STAIRWELL || triggerType === TRIGGER_TYPES.EXIT_DOOR) {
      const allowedTargets = ["level_4", "level_178_eta", "level_3999", "the_hub"];
      const target = allowedTargets.includes(context.targetLevelId) ? context.targetLevelId : "level_4";
      return {
        allowed: true,
        targetLevelId: target,
        ruleId: `L37_TO_${target.toUpperCase()}`,
        reason: `プールルームの経路から ${LEVELS[target].name} へ移動しました`,
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_37#Entrances_and_Exits",
        spawnPos: defaultSpawnFor(target),
        requiresKey: false,
      };
    }
    if (triggerType === TRIGGER_TYPES.NOCLIP_WALL) {
      const roll = deterministicRoll(worldSeed, "l37_noclip", cx, cz);
      const target = roll < 0.5 ? "level_4" : "level_3999";
      return {
        allowed: true,
        targetLevelId: target,
        ruleId: "L37_NOCLIP",
        reason: `白タイル壁面からのノークリップ → ${LEVELS[target].name}`,
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_37#Entrances_and_Exits",
        spawnPos: defaultSpawnFor(target),
        requiresKey: false,
      };
    }
  }

  // LEVEL 178 η (Kyoto Dreams) rules
  if (currentLevelId === "level_178_eta") {
    if (triggerType === TRIGGER_TYPES.STAIRWELL || triggerType === TRIGGER_TYPES.EXIT_DOOR) {
      const allowedTargets = ["level_11", "level_37", "level_3999", "the_hub"];
      const target = allowedTargets.includes(context.targetLevelId) ? context.targetLevelId : "level_11";
      return {
        allowed: true,
        targetLevelId: target,
        ruleId: `L178_ETA_TO_${target.toUpperCase()}`,
        reason: `古民家・温泉から ${LEVELS[target].name} へ移動しました`,
        wikiCitation: "https://backrooms.fandom.com/ja/wiki/Level_178_%CE%B7",
        spawnPos: defaultSpawnFor(target),
        requiresKey: false,
      };
    }
    if (triggerType === TRIGGER_TYPES.NOCLIP_WALL) {
      const roll = deterministicRoll(worldSeed, "l178_eta_noclip", cx, cz);
      const target = roll < 0.5 ? "level_11" : "level_37";
      return {
        allowed: true,
        targetLevelId: target,
        ruleId: "L178_ETA_NOCLIP",
        reason: `襖境界からのノークリップ → ${LEVELS[target].name}`,
        wikiCitation: "https://backrooms.fandom.com/ja/wiki/Level_178_%CE%B7",
        spawnPos: defaultSpawnFor(target),
        requiresKey: false,
      };
    }
  }

  // LEVEL 188 ("The Courtyard of Windows") rules
  if (currentLevelId === "level_188") {
    if (triggerType === TRIGGER_TYPES.STAIRWELL || triggerType === TRIGGER_TYPES.EXIT_DOOR) {
      const allowedTargets = ["level_0", "level_11", "the_hub"];
      const target = allowedTargets.includes(context.targetLevelId) ? context.targetLevelId : "level_0";
      return {
        allowed: true,
        targetLevelId: target,
        ruleId: `L188_TO_${target.toUpperCase()}`,
        reason: `ホテル中庭・連絡扉から ${LEVELS[target].name} へ移動しました`,
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_188#Exits",
        spawnPos: defaultSpawnFor(target),
        requiresKey: false,
      };
    }
    if (triggerType === TRIGGER_TYPES.NOCLIP_WALL) {
      const roll = deterministicRoll(worldSeed, "l188_noclip", cx, cz);
      const target = roll < 0.6 ? "level_0" : "level_11";
      return {
        allowed: true,
        targetLevelId: target,
        ruleId: "L188_NOCLIP",
        reason: `ホテル中庭外壁からのノークリップ → ${LEVELS[target].name}`,
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_188#Exits",
        spawnPos: defaultSpawnFor(target),
        requiresKey: false,
      };
    }
  }

  // LEVEL 3999 (Level 399) rules
  if (currentLevelId === "level_3999") {
    if (triggerType === TRIGGER_TYPES.STAIRWELL || triggerType === TRIGGER_TYPES.EXIT_DOOR) {
      const allowedTargets = ["the_hub", "level_0", "level_4"];
      const target = allowedTargets.includes(context.targetLevelId) ? context.targetLevelId : "the_hub";
      return {
        allowed: true,
        targetLevelId: target,
        ruleId: `L3999_TO_${target.toUpperCase()}`,
        reason: `ロビー回転扉を抜け ${LEVELS[target].name} へ移動しました`,
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_399#Exits",
        spawnPos: defaultSpawnFor(target),
        requiresKey: false,
      };
    }
    if (triggerType === TRIGGER_TYPES.NOCLIP_WALL) {
      const roll = deterministicRoll(worldSeed, "l3999_noclip", cx, cz);
      const target = roll < 0.6 ? "the_hub" : "level_4";
      return {
        allowed: true,
        targetLevelId: target,
        ruleId: "L3999_NOCLIP",
        reason: `ネオン境界壁からのノークリップ → ${LEVELS[target].name}`,
        wikiCitation: "https://backrooms.fandom.com/wiki/Level_399#Exits",
        spawnPos: defaultSpawnFor(target),
        requiresKey: false,
      };
    }
  }

  return {
    allowed: false,
    targetLevelId: null,
    ruleId: "UNSUPPORTED_TRIGGER",
    reason: `${currentLevelId} ではトリガー ${triggerType} は使用できません`,
    wikiCitation: LEVELS[currentLevelId].wikiUrl,
    spawnPos: defaultSpawnFor(currentLevelId),
    requiresKey: false,
  };
}

export function getAvailableExits(levelId) {
  return TRANSITION_GRAPH.filter((edge) => edge.from === levelId);
}
