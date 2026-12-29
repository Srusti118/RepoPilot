import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { rankPaths } from "../src/github/repo-context.js";
import { extractKeywords, heuristicTriage } from "../src/intelligence/triage.js";

interface BenchmarkExample {
  id: string;
  title: string;
  body: string;
  expectedType: string;
  expectedSeverity: string;
  paths: string[];
  expectedFiles: string[];
}

interface BaselineScores {
  typeAccuracy: number;
  severityAccuracy: number;
  top1: number;
  top3: number;
  top5: number;
}

const examplesPath = resolve("benchmark/examples.json");
const baselinePath = resolve("benchmark/baseline.json");
const examples: BenchmarkExample[] = JSON.parse(readFileSync(examplesPath, "utf8"));
const updateBaseline = process.argv.includes("--update-baseline");

let typeHits = 0;
let severityHits = 0;
let top1Hits = 0;
let top3Hits = 0;
let top5Hits = 0;
const wrongAnswers: string[] = [];

for (const ex of examples) {
  const triage = heuristicTriage({ number: 1, title: ex.title, body: ex.body, author: "bench", labels: [] });
  const text = `${ex.title}\n${ex.body}`;
  const keywords = extractKeywords(text);
  const ranked = rankPaths(ex.paths, text, keywords, 5);

  if (triage.type === ex.expectedType) {
    typeHits++;
  } else {
    wrongAnswers.push(`[${ex.id}] type: expected=${ex.expectedType} got=${triage.type}`);
  }

  if (triage.severity === ex.expectedSeverity) {
    severityHits++;
  } else {
    wrongAnswers.push(`[${ex.id}] severity: expected=${ex.expectedSeverity} got=${triage.severity}`);
  }

  const expectedSet = new Set(ex.expectedFiles);
  if (ranked.slice(0, 1).some((p) => expectedSet.has(p))) top1Hits++;
  if (ranked.slice(0, 3).some((p) => expectedSet.has(p))) top3Hits++;
  if (ranked.slice(0, 5).some((p) => expectedSet.has(p))) {
    top5Hits++;
  } else {
    wrongAnswers.push(`[${ex.id}] ranking: expected any of [${ex.expectedFiles.join(", ")}] in top 5, got [${ranked.join(", ")}]`);
  }
}

const total = examples.length;
const round4 = (n: number) => Math.round((n / total) * 10000) / 10000;

const scores: BaselineScores = {
  typeAccuracy: round4(typeHits),
  severityAccuracy: round4(severityHits),
  top1: round4(top1Hits),
  top3: round4(top3Hits),
  top5: round4(top5Hits),
};

console.log(`Benchmark (${total} examples):`);
console.log(`  Type accuracy:     ${(scores.typeAccuracy * 100).toFixed(1)}% (${typeHits}/${total})`);
console.log(`  Severity accuracy: ${(scores.severityAccuracy * 100).toFixed(1)}% (${severityHits}/${total})`);
console.log(`  File rank Top-1:   ${(scores.top1 * 100).toFixed(1)}% (${top1Hits}/${total})`);
console.log(`  File rank Top-3:   ${(scores.top3 * 100).toFixed(1)}% (${top3Hits}/${total})`);
console.log(`  File rank Top-5:   ${(scores.top5 * 100).toFixed(1)}% (${top5Hits}/${total})`);

if (wrongAnswers.length > 0) {
  console.log(`\nWrong answers (${wrongAnswers.length}):`);
  for (const w of wrongAnswers) {
    console.log(`  - ${w}`);
  }
}

if (updateBaseline) {
  writeFileSync(baselinePath, JSON.stringify(scores, null, 2) + "\n", "utf8");
  console.log(`\nUpdated baseline at ${baselinePath}`);
  process.exit(0);
}

const baseline: BaselineScores = JSON.parse(readFileSync(baselinePath, "utf8"));
const regressions: string[] = [];
for (const key of Object.keys(baseline) as Array<keyof BaselineScores>) {
  if (scores[key] < baseline[key]) {
    regressions.push(`${key}: ${scores[key]} < baseline ${baseline[key]}`);
  }
}

if (regressions.length > 0) {
  console.error("\nRegression below baseline:");
  for (const r of regressions) console.error(`  - ${r}`);
  process.exit(1);
}
