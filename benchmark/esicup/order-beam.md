# Testing placement order with beam search

The [PackingSolver irregular optimizer](https://github.com/fontanf/packingsolver/blob/master/src/irregular/optimize.cpp) includes several tree searches. This independent experiment explores part order using NestCore. It does not run PackingSolver.

**Keep the genetic search as the default.** The beam used less strip length on 3 of 13 jobs, tied on 2 and used more on 8. The largest percentage gain was 21.04 mm (2.56%) on mao. The largest loss was 254.20 mm (7.62%) on trousers. Results compare each beam layout to the median genetic layout by length.

## Method

The deterministic beam starts with descending area. At each of four positions it tries bringing forward each of the next three distinct types, completes the order greedily, and retains the three best orders by NestCore fitness. It reuses unchanged orders. Each case took 21 complete evaluations. The genetic algorithm (population 10, mutation 10) and seeded shuffle each received the same number. Only the genetic algorithm evolves rotation genes. Time budgets, the app's parallel workers, compaction, sets, patterns and Sparrow are outside this comparison.

ESICUP outlines use a 1000 mm strip height and the source rotation lists. Both spacing and margin were set to **0.02 mm** in the experiment to absorb integer rounding. The independent checker uses the original polygons at zero clearance. All reported layouts passed that check. This does not certify 0.02 mm of clearance or establish results for unbuffered production jobs.

## Used strip length

| Dataset | Genetic median (mm) | Beam (mm) |
|---|---:|---:|
| albano | 2253.20 | 2216.38 |
| blaz1 | 2068.42 | 2082.77 |
| dagli | 1111.61 | 1142.68 |
| fu | 1000.02 | 1021.11 |
| jakobs1 | 325.10 | 325.10 |
| jakobs2 | 425.62 | 428.71 |
| mao | 820.49 | 799.45 |
| marques | 836.67 | 836.67 |
| shapes0 | 1850.44 | 1837.71 |
| shapes1 | 1762.88 | 1837.71 |
| shirts | 1701.48 | 1714.08 |
| swim | 1219.72 | 1254.79 |
| trousers | 3336.04 | 3590.24 |

## Reproduction

Run in PowerShell from the project root using Node.js with structuredClone support.

```powershell
foreach ($seed in 1001..1005) {
    node tools/order-beam.js all --seed=$seed
    if ($LASTEXITCODE -ne 0) { throw "Validation failed for seed $seed" }
}
```

For a quick comparison use `node tools/order-beam.js mao trousers`. The output includes a single area-sorted order and the seeded shuffle for context. The timing figures are diagnostic only. The comparison uses evaluation counts, and the same deterministic beam repeats across seeds.

## Geometry regression

During development, the app's symmetry-based angles exposed a folded no-fit boundary in jakobs2. One placement overlapped by 42.85 mm. The part-pair regression in `test/minkowski.test.js` deliberately exercises the triggering angles independently of the official rotation restrictions. The engine now checks suspected folds for actual collision before using the convex decomposition fallback or dropping a folded triangular pocket.
