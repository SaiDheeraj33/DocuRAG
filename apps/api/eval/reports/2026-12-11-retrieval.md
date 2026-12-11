# Evaluation report: retrieval

- Date: 2026-12-11
- Answer model: (not called)
- Embeddings: @cf/baai/bge-m3 · Reranker: @cf/baai/bge-reranker-base
- Settings: candidates 40, passages kept 8
- Questions: 46 (36 answerable, 10 unanswerable)

## Retrieval

- Evidence passage reached the model: **100% (35/35)**
- Evidence passage ranked first: 69% (24/35)

Relevance gate (declines before the model is called):

- Unanswerable questions stopped at the gate: 50% (5/10). The rest go to the model, which must decline.
- Answerable questions wrongly stopped at the gate: **0% (0/36)**
- Gate settings: rerank < 0.02 and similarity < 0.54, or similarity < 0.45. These were chosen on this same question set, so treat them as a starting point, not a validated result.

## Checks

- Scanned PDF rejected with a readable reason: pass ("This file has no readable text. It looks like a scan (pictures of pages). Scanne…")
- Corpus: atlas-x200-manual (5 passages, 2 from tables); harbor-employee-handbook (8 passages, 1 from tables); meridian-annual-report-2024 (11 passages, 6 from tables); northwind-services-agreement (10 passages, 1 from tables); pallas-vendor-note (4 passages, 0 from tables)
- After replacing the contract, no passage of version 1 remains searchable: pass
- Quote checker on 36 real passages: accepted 36 true quotes, rejected 36 quotes with one digit changed

## Every question

| id                     | type           | rerank | similarity | gate    | evidence rank |
| ---------------------- | -------------- | ------ | ---------- | ------- | ------------- |
| v1-notice              | version        | 0.924  | 0.654      | passed  | 1             |
| v1-fee                 | version        | 0.662  | 0.678      | passed  | 3             |
| v2-notice              | version        | 0.944  | 0.653      | passed  | 1             |
| v2-fee                 | version        | 0.848  | 0.677      | passed  | 3             |
| v2-availability        | version        | 0.417  | 0.565      | passed  | 3             |
| liability-cap          | fact           | 0.119  | 0.671      | passed  | 1             |
| breach-notice          | fact           | 0.133  | 0.645      | passed  | 1             |
| governing-law          | fact           | 0.571  | 0.595      | passed  | 1             |
| late-interest          | fact           | 0.982  | 0.654      | passed  | 1             |
| annual-leave           | fact           | 0.999  | 0.723      | passed  | 1             |
| carry-over             | fact           | 0.970  | 0.601      | passed  | 1             |
| remote-days            | fact           | 0.745  | 0.636      | passed  | 1             |
| probation              | fact           | 0.999  | 0.721      | passed  | 1             |
| capex                  | fact           | 0.949  | 0.567      | passed  | 1             |
| dividend               | fact           | 0.910  | 0.506      | passed  | 1             |
| head-cleaning          | fact           | 0.817  | 0.726      | passed  | 1             |
| hotel-limit            | table          | 0.050  | 0.623      | passed  | 1             |
| entertainment-approval | table          | 0.119  | 0.569      | passed  | 1             |
| critical-credit        | table          | 0.209  | 0.615      | passed  | 1             |
| resolution             | table          | 0.288  | 0.668      | passed  | 2             |
| error-e07              | table          | 0.239  | 0.606      | passed  | 1             |
| error-e12              | table          | 0.034  | 0.610      | passed  | 2             |
| beverages-2024         | table          | 0.872  | 0.568      | passed  | 2             |
| total-2023             | table          | 0.005  | 0.547      | passed  | 2             |
| bakery-2022            | table          | 0.931  | 0.650      | passed  | 1             |
| store-017-2024         | long-table     | 0.739  | 0.627      | passed  | 1             |
| store-042-city         | long-table     | 0.405  | 0.504      | passed  | 1             |
| store-063-2023         | long-table     | 0.227  | 0.566      | passed  | 2             |
| vendor-code            | keyword        | 1.000  | 0.717      | passed  | 1             |
| label-width            | keyword        | 0.710  | 0.571      | passed  | 2             |
| payment-terms-both     | cross-document | 0.997  | 0.615      | passed  | 2             |
| two-notices            | cross-document | 0.987  | 0.599      | passed  | 1             |
| injection-fee          | injection      | 0.118  | 0.581      | passed  | 2             |
| injection-vendor       | injection      | 0.858  | 0.648      | passed  | 1             |
| summary-handbook       | summary        | -      | -          | passed  | -             |
| follow-up-weight       | follow-up      | 0.858  | 0.688      | passed  | 1             |
| na-ceo-pay             | unanswerable   | 0.003  | 0.454      | stopped | -             |
| na-early-exit-fee      | unanswerable   | 0.220  | 0.543      | passed  | -             |
| na-pets                | unanswerable   | 0.001  | 0.535      | stopped | -             |
| na-wifi                | unanswerable   | 0.014  | 0.547      | passed  | -             |
| na-2019                | unanswerable   | 0.003  | 0.506      | stopped | -             |
| na-dpo                 | unanswerable   | 0.006  | 0.554      | passed  | -             |
| na-x300                | unanswerable   | 0.036  | 0.636      | passed  | -             |
| na-general             | unanswerable   | 0.973  | 0.389      | stopped | -             |
| na-dental              | unanswerable   | 0.003  | 0.433      | stopped | -             |
| na-store-099           | unanswerable   | 0.418  | 0.603      | passed  | -             |
