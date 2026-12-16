import {readFileSync} from "node:fs";
import {buildWordSyncedScenes, EPISODE_FPS} from "../studio/src/kurzgesagt/timeline.ts";

const {scenes, words, durationInFrames, sceneBounds} = JSON.parse(readFileSync(0, "utf8"));
const timeline = buildWordSyncedScenes(scenes, words, EPISODE_FPS, durationInFrames, sceneBounds ?? undefined);
console.log(JSON.stringify(timeline.map(({from, words: cues}) => ({
  seconds: from / EPISODE_FPS,
  startSeconds: cues[0].start,
  endSeconds: cues.at(-1).end,
  lastWordStartSeconds: cues.at(-1).start,
}))));
