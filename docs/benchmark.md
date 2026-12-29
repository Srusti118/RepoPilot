# Triage & File Ranking Benchmark

`npm run benchmark` runs `heuristicTriage`, `extractKeywords`, and `rankPaths` offline against 40+ labelled synthetic examples in `benchmark/examples.json` and compares the scores to `benchmark/baseline.json`.

## Running

```sh
npm run benchmark
```

The command exits with code `1` if any score (`typeAccuracy`, `severityAccuracy`, `top1`, `top3`, `top5`) drops below `benchmark/baseline.json`.

## Adding an example

Append an entry to `benchmark/examples.json`:

```json
{
  "id": "unique-id",
  "title": "Issue title",
  "body": "Issue description",
  "expectedType": "bug",
  "expectedSeverity": "high",
  "paths": ["src/auth/login.ts", "src/utils/format.ts"],
  "expectedFiles": ["src/auth/login.ts"]
}
```

## Updating the baseline

When an intentional heuristic change improves or shifts scores, refresh `benchmark/baseline.json` with:

```sh
npx tsx benchmark/run.ts --update-baseline
```
